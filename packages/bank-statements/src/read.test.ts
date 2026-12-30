import { ParseError } from '@robinmalfait/bank-statement-core'
import { parseError } from '@robinmalfait/bank-statement-core/testing'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv, read, readSheets } from '@robinmalfait/bank-statements'
import { writeXlsx, writeZip } from './testing.ts'

function sample(path: string) {
  return readFileSync(new URL(`../../${path}`, import.meta.url))
}

let kbc = 'bank-statements/src/presets/be/kbc/samples/export_BE57734001234535_20260115_0930.csv'
let keytrade = 'bank-statements/src/presets/be/keytrade/samples/export.csv'
let bnp = 'bank-statements/src/presets/be/bnp-paribas-fortis/samples/CSV_2026-01-15-09.30.csv'

describe('detects the format', () => {
  it.each([
    ['coda/src/samples/sample1.cod', 'coda', 'verified'],
    ['camt/src/samples/febelfin.xml', 'camt', 'verified'],
    ['mt940/src/samples/ing-mt942.sta', 'mt940', 'verified'],
    [kbc, 'csv', 'likely'],
  ] as const)('of %s', (path, format, confidence) => {
    let detection = read(sample(path))

    expect(detection).toMatchObject({ format, confidence, problems: [] })
    expect(detection.statements!.length).toBeGreaterThan(0)
  })
})

it('says which checks verified a file', () => {
  expect(read(sample('coda/src/samples/sample1.cod')).checks).toEqual(['balances'])
  // An MT942 report has no balances, but totals that count every entry
  expect(read(sample('mt940/src/samples/ing-mt942.sta')).checks).toEqual(['totals'])
})

it("doesn't verify a page of a CAMT statement, whose balances the parser didn't check", () => {
  let febelfin = sample('camt/src/samples/febelfin.xml').toString('utf-8')
  let page = febelfin.replace('<LastPgInd>true</LastPgInd>', '<LastPgInd>false</LastPgInd>')

  expect(read(page)).toMatchObject({ format: 'camt', confidence: 'likely', checks: [] })
})

it("doesn't verify a CAMT statement with an entry of a proprietary status", () => {
  let febelfin = sample('camt/src/samples/febelfin.xml').toString('utf-8')
  let entry = febelfin.slice(febelfin.indexOf('<Ntry>'), febelfin.indexOf('</Ntry>') + 7)
  // Left out of the transactions, so the balances still add up without it
  let unknown = febelfin
    .replace(/<TxsSummry>[\s\S]*<\/TxsSummry>/, '')
    .replace(entry, entry + entry.replace('<Sts>BOOK</Sts>', '<Sts><Prtry>UNKNOWN</Prtry></Sts>'))

  expect(read(unknown)).toMatchObject({ format: 'camt', confidence: 'likely', checks: [] })
  expect(read(febelfin.replace(/<TxsSummry>[\s\S]*<\/TxsSummry>/, ''))).toMatchObject({
    confidence: 'verified',
  })
})

it('reports an account in another currency than its balances', () => {
  let febelfin = sample('camt/src/samples/febelfin.xml').toString('utf-8')
  let usd = febelfin.replace('<Ccy>EUR</Ccy>', '<Ccy>USD</Ccy>')

  expect(read(usd)).toMatchObject({
    confidence: 'likely',
    problems: [{ type: 'currencies', statement: 0, currencies: ['USD', 'EUR'] }],
  })
})

it('reads a CSV export of only a header as no statements', () => {
  let [header] = sample(kbc).toString('utf-8').split('\n')

  expect(read(header)).toMatchObject({ preset: { id: 'be/kbc/csv' }, statements: [] })
})

it.each(['coda', 'mt940'] as const)('throws on an empty file read as %s', (format) => {
  expect(() => read('', { format })).toThrow(parseError('Expected a statement, got none'))
})

it('reads XML in UTF-16', () => {
  let text = sample('camt/src/samples/febelfin.xml').toString('utf-8').replace('UTF-8', 'UTF-16')
  let bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')])

  expect(read(bytes)).toMatchObject({ format: 'camt', confidence: 'verified' })
})

it('refuses broken UTF-16', () => {
  let text = sample('camt/src/samples/febelfin.xml').toString('utf-8').replace('UTF-8', 'UTF-16')
  let bytes = Buffer.from(text, 'utf16le')
  // A high surrogate without the low one after it
  let broken = new Uint8Array([
    0xff,
    0xfe,
    ...bytes.subarray(0, 100),
    0x00,
    0xd8,
    ...bytes.subarray(100),
  ])

  expect(() => read(broken)).toThrow(parseError('Expected UTF-16 after a UTF-16 byte order mark'))
})

it('lists the other presets with the same header', () => {
  // Fintro's export is BNP Paribas Fortis's, with the same file name
  let detection = read(sample(bnp), { name: 'CSV_2026-01-15-09.30.csv' })
  expect(detection.preset?.id).toBe('be/bnp-paribas-fortis/csv')
  expect(detection.format === 'csv' && detection.others.map(({ id }) => id)).toEqual([
    'be/fintro/csv',
  ])
})

it('picks an MT940 preset by the sender, not the receiver', () => {
  let ing = sample('mt940/src/samples/ing-mt942.sta').toString('utf-8')

  // bunq writes its sender on its first line, which can follow blank lines
  let bunq = [
    'BUNQNL2A',
    '940',
    'BUNQNL2A',
    ':20:3f2a9c1b7d4e5a60',
    ':25:NL86BUNQ2000000001 EUR',
    ':28:00002',
    ':60F:C250101EUR1000,00',
    ':61:2501030103C25,5NTRFNONREF',
    ':86:/IBAN/NL58ABNA0000000001/NAME/J. Peeters/REMI/3 roses',
    ':62F:C250331EUR1025,50',
    '-',
  ].join('\n')
  expect(read(`\n\n${bunq}`).preset?.id).toBe('intl/bunq/mt940')

  // An ING report sent to bunq is no bunq export
  let toBunq = ing.replace('{2:I942INGBNL2A', '{2:I942BUNQNL2A')
  expect(read(toBunq)).toMatchObject({ format: 'mt940', preset: null, confidence: 'verified' })

  // A message from SWIFT has its sender in block 2, after the input time and date. Wise's preset
  // only reads MT 940 statements, which shows it was picked.
  let fromWise = ing.replace(
    '{2:I942INGBNL2AXXXXN}',
    '{2:O9421200260101TRWIGB2LAXXX00000000002601011200N}'
  )
  expect(() => read(fromWise)).toThrow('Expected an MT 940 statement, got an MT 942 report')
})

it('needs the account of an export without an account column', () => {
  let detection = read(sample(keytrade))
  expect(detection).toMatchObject({
    format: 'csv',
    preset: { id: 'be/keytrade/csv' },
    statements: null,
    needs: ['account'],
  })

  let withAccount = read(sample(keytrade), { account: 'BE68539007547034' })
  expect(withAccount).toMatchObject({ statements: [{ account: { iban: 'BE68539007547034' } }] })
  expect(withAccount.format === 'csv' && withAccount.needs).toEqual([])
})

it('guesses the columns of a CSV export without a preset', () => {
  let detection = read('Wanneer;Bedrag;Wat\n13/01/2026;-3,50;Koffie\n14/01/2026;1.200,00;Loon\n', {
    account: 'BE68539007547034',
    currency: 'EUR',
  })

  expect(detection).toMatchObject({
    format: 'csv',
    preset: null,
    confidence: 'guess',
    guess: { options: { columns: { booking_date: 'Wanneer', amount: 'Bedrag' } } },
  })
  expect(detection.statements![0].transactions.map(({ amount }) => amount)).toEqual([
    -3500, 1200000,
  ])
})

it("throws a known bank's error with its location, instead of guessing the columns", () => {
  let broken = sample(kbc).toString('utf-8').replace(';-12,40;3.087,60;', ';BROKEN;3.087,60;')

  expect(() => read(broken)).toThrow(
    new ParseError(
      'be/kbc/csv matches the header, but: Expected an amount, got "BROKEN" in column "Bedrag" on line 2',
      { type: 'line', line: 2 }
    )
  )
})

it('throws a ParseError for a file that no format reads', () => {
  expect(() => read('Not a bank statement')).toThrow(ParseError)
})

it('reads a file with the preset it is given', () => {
  expect(read(sample(bnp), { preset: 'be/fintro/csv' }).preset?.id).toBe('be/fintro/csv')
  expect(() => read(sample(kbc), { preset: 'be/unknown/csv' })).toThrow(
    'Unknown preset "be/unknown/csv"'
  )
  expect(() => read(sample(kbc), { preset: 'be/kbc/csv', format: 'camt' })).toThrow(
    'Preset "be/kbc/csv" reads csv, not camt'
  )
})

describe('XLSX', () => {
  let header = [
    'Rekening',
    'Boekdatum',
    'Valutadatum',
    'Referentie',
    'Beschrijving',
    'Bedrag',
    'Munt',
  ]
  let workbook = (sheets: { name: string; rows: string[][] }[]) =>
    writeXlsx({
      sheets: sheets.map(({ name, rows }) => ({
        name,
        rows: rows.map((row) => row.map((value) => ({ t: 's' as const, value }))),
      })),
    })
  let argenta = [
    ...header,
    'Verrichtingsdatum',
    'Rekening tegenpartij',
    'Naam tegenpartij',
    'Mededeling',
  ]
  let row = (account: string, amount: string) => [
    account,
    '2026-12-24',
    '2026-12-24',
    'X',
    'Betaling',
    amount,
    'EUR',
  ]

  it('reads every sheet with the header of the preset, and leaves the other sheets out', () => {
    let detection = read(
      workbook([
        { name: 'Info', rows: [['Exported on 2026-12-29']] },
        { name: 'A', rows: [argenta, row('BE68539007547034', '-1.5')] },
        { name: 'B', rows: [argenta, row('BE71096123456769', '2')] },
      ])
    )
    expect(detection).toMatchObject({ format: 'xlsx', preset: { id: 'be/argenta/xlsx' } })
    expect(detection.format === 'xlsx' && detection.parsed.map(({ sheet }) => sheet)).toEqual([
      'A',
      'B',
    ])
    expect(
      detection.statements!.map(({ account, transactions }) => [
        account.iban,
        transactions.map(({ amount }) => amount),
      ])
    ).toEqual([
      ['BE68539007547034', [-1500]],
      ['BE71096123456769', [2000]],
    ])
  })

  it('throws on a workbook without the header of a preset, with its sheets', () => {
    expect(() => read(workbook([{ name: 'Transacties', rows: [header] }]))).toThrow(
      new ParseError(
        'Expected a sheet with the header of an XLSX preset, got none in "Transacties"',
        null
      )
    )
    expect(() =>
      read(workbook([{ name: 'Verrichtingen', rows: [argenta] }]), { preset: 'be/santander/xlsx' })
    ).toThrow('Expected a sheet with the header of be/santander/xlsx, got none in "Verrichtingen"')
  })

  it('gives the sheets of a workbook without a preset, for an app to map their columns', () => {
    // A line above the table, and a row that ends at its last value, without a description
    let file = workbook([
      {
        name: 'Transacties',
        rows: [
          ['Rekening BE68539007547034'],
          ['Datum', 'Bedrag', 'Omschrijving'],
          ['2026-12-24', '-1.5'],
          ['2026-12-25', '2', 'Loon'],
        ],
      },
    ])
    expect(() => read(file)).toThrow(ParseError)

    let [sheet] = readSheets(file)

    expect(sheet.rows).toEqual([
      { line: 1, cells: ['Rekening BE68539007547034', '', ''] },
      { line: 2, cells: ['Datum', 'Bedrag', 'Omschrijving'] },
      { line: 3, cells: ['2026-12-24', '-1.5', ''] },
      { line: 4, cells: ['2026-12-25', '2', 'Loon'] },
    ])
    let { options } = csv.guessRows(sheet.rows)
    expect(options).toMatchObject({
      header: 2,
      columns: { booking_date: 'Datum', amount: 'Bedrag', description: 'Omschrijving' },
    })
    let { transactions } = csv.parseRows(sheet.rows, options)
    expect(transactions.map(({ amount, description }) => [amount, description])).toEqual([
      [-1500, null],
      [2000, 'Loon'],
    ])
  })

  it('writes a number with 3 decimals so it is not read as a thousand', () => {
    // A number has no thousands separator, unlike the balance written as text next to it
    let file = writeXlsx({
      sheets: [
        {
          name: 'Transacties',
          rows: [
            ['Datum', 'Bedrag', 'Saldo'].map((value) => ({ t: 's' as const, value })),
            [{ t: 's', value: '2026-01-13' }, { value: '1.234' }, { t: 's', value: '1.234,56' }],
          ],
        },
      ],
    })

    let [sheet] = readSheets(file)

    expect(sheet.rows[1].cells[1]).toBe('1.2340')
    // The mark of the text and of the number disagree, so the guess throws instead of reading 1234
    expect(() => csv.guessRows(sheet.rows)).toThrow(ParseError)
  })

  it('throws on a sheet whose rows would fill more cells than it has characters', () => {
    // One value in the last column, after many rows of one value
    let rows = Array.from({ length: 500 }, () => [{ t: 's' as const, value: 'x' }])
    let wide = [...Array.from({ length: 16383 }, () => null), { t: 's' as const, value: 'y' }]
    let file = writeXlsx({ sheets: [{ name: 'Blad1', rows: [...rows, wide] }] })

    expect(() => readSheets(file)).toThrow(
      new ParseError(
        'Expected the cells of sheet "Blad1" to fit in its size, got rows of 16384 columns',
        null
      )
    )
  })

  it('throws on other bytes than an XLSX file as its sheets', () => {
    expect(() => readSheets(new TextEncoder().encode('a;b'))).toThrow(
      new ParseError('Expected an XLSX file, which is a ZIP file', null)
    )
  })

  it('throws on a ZIP file that is no XLSX file, or on another file read as one', () => {
    expect(() => read(writeZip([['statement.cod', new Uint8Array(128)]]))).toThrow(
      new ParseError('Expected an XLSX file, got a ZIP file without a workbook', null)
    )
    expect(() => read(new TextEncoder().encode('a;b'), { format: 'xlsx' })).toThrow(
      new ParseError('Expected an XLSX file, which is a ZIP file', null)
    )
    expect(() => read('a;b', { format: 'xlsx' })).toThrow(
      'Expected the bytes of an XLSX file, got text'
    )
  })
})
