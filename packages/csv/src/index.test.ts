import { describe, expect, it } from 'vitest'
import { growth, parseError } from '@robinmalfait/bank-statement-core/testing'
import {
  decode,
  guess,
  guessLayout,
  guessRows,
  guessRowsLayout,
  parse,
  ParseError,
  parseRows,
  readRows,
  toStatements,
  type Indicator,
  type Options,
} from '.'

let options: Options = {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: 'Bedrag' },
}

describe('readRows', () => {
  it('reads Windows-1252 bytes as parse does, and only the first rows it is asked for', () => {
    // `Café` in Windows-1252, which isn't valid UTF-8
    let bytes = new Uint8Array(
      [...'Naam;Bedrag\nCaf']
        .map((c) => c.charCodeAt(0))
        .concat([0xe9, 0x3b, 0x31, 0x0a, 0x78, 0x0a])
    )

    expect(readRows(bytes, ';', 2)).toEqual([
      { line: 1, cells: ['Naam', 'Bedrag'] },
      { line: 2, cells: ['Café', '1'] },
    ])
    expect(readRows(bytes, ';')).toHaveLength(3)
  })
})

describe('parse', () => {
  it('reads every mapped column', () => {
    let csv = [
      'Rekening;Datum;Valuta;Bedrag;Munt;Saldo;Naam;IBAN;BIC;Straat;Gemeente;Info;Bericht;Ref;Nr;Uittreksel;OGM',
      'BE68539007547034;3/01/2026;02/01/2026;-1.234,5;EUR;10,00;Fluvius;BE71 0961 2345 6769;GKCCBEBB;Kerkstraat 1;1000 Brussel;DOMICILIERING;Factuur 12;R1;7;2026/1;+++090/9337/55493+++',
    ].join('\n')

    let { header, preamble, transactions } = parse(csv, {
      ...options,
      columns: {
        account: 'Rekening',
        booking_date: 'Datum',
        value_date: 'Valuta',
        amount: 'Bedrag',
        currency: 'Munt',
        balance: 'Saldo',
        counterparty_name: 'Naam',
        counterparty_account: 'IBAN',
        counterparty_bic: 'BIC',
        counterparty_address: ['Straat', 'Gemeente'],
        description: 'Info',
        communication: 'Bericht',
        bank_reference: 'Ref',
        statement: 'Uittreksel',
        structured_communication: 'OGM',
      },
    })

    expect(preamble).toEqual([])
    expect(header).toHaveLength(17)
    expect(transactions).toEqual([
      {
        line: 2,
        account: 'BE68539007547034',
        statement: '2026/1',
        bank_reference: 'R1',
        booking_date: '2026-01-03',
        value_date: '2026-01-02',
        amount: -1234500,
        currency: 'EUR',
        balance: 10000,
        counterparty: {
          name: 'Fluvius',
          account: 'BE71 0961 2345 6769',
          bic: 'GKCCBEBB',
          address: ['Kerkstraat 1', '1000 Brussel'],
        },
        description: 'DOMICILIERING',
        communication: 'Factuur 12',
        structured_communication: '+++090/9337/55493+++',
        cells: csv.split('\n')[1].split(';'),
      },
    ])
  })

  it('reads quoted fields with delimiters, quotes and line breaks', () => {
    let csv =
      'Datum,Bedrag,Info\r\n"01/02/2026","1,50","Say ""hi"",\r\nthen leave"\r\n02/02/2026,2,\r\n'

    let { transactions } = parse(csv, { ...options, delimiter: ',' })

    expect(transactions.map(({ line, cells }) => ({ line, cells }))).toEqual([
      { line: 2, cells: ['01/02/2026', '1,50', 'Say "hi",\r\nthen leave'] },
      { line: 4, cells: ['02/02/2026', '2', ''] },
    ])
  })

  it('reads lines that end with a carriage return alone', () => {
    let csv = 'Datum;Bedrag;Info\r01/02/2026;1,50;"Say\rhi"\r02/02/2026;2;\r'

    let { transactions } = parse(csv, options)

    expect(transactions.map(({ line, cells }) => ({ line, cells }))).toEqual([
      { line: 2, cells: ['01/02/2026', '1,50', 'Say\rhi'] },
      { line: 4, cells: ['02/02/2026', '2', ''] },
    ])
  })

  it('counts a carriage return inside quotes on the first line as a line only in a file of them', () => {
    let csv = '"Datum\rx";Bedrag\n01/02/2026;1,50\n02/02/2026;BROKEN\n'

    let read = (csv: string) => () =>
      parse(csv, { ...options, columns: { booking_date: 'Datum\rx', amount: 'Bedrag' } })

    expect(read(csv)).toThrow(
      parseError('Expected an amount, got "BROKEN" in column "Bedrag" on line 3')
    )
    expect(read(csv.replaceAll('\n', '\r'))).toThrow(
      parseError('Expected an amount, got "BROKEN" in column "Bedrag" on line 4')
    )
  })

  it('finds the header below the lines a bank writes above it', () => {
    let csv = 'Laatste saldo;1.234,56 EUR\n;\nDatum;Bedrag\n01/02/2026;1\n'

    let { preamble, transactions } = parse(csv, options)

    expect(preamble).toEqual([
      ['Laatste saldo', '1.234,56 EUR'],
      ['', ''],
    ])
    expect(transactions[0].line).toBe(4)
  })

  it('skips rows without any value', () => {
    let csv = 'Datum;Bedrag\n\n;\n01/02/2026;1\n ; \n'

    expect(parse(csv, options).transactions.map((row) => row.line)).toEqual([4])
  })

  it('treats credit as money in and debit as money out, with or without a minus', () => {
    let csv = 'Datum;credit;debet\n01/02/2026;5,00;\n01/02/2026;;-8,45\n01/02/2026;;8,45\n'

    let { transactions } = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: { credit: 'credit', debit: 'debet' } },
    })

    expect(transactions.map((row) => row.amount)).toEqual([5000, -8450, -8450])
  })

  it('reads a zero debit as 0, not -0', () => {
    let { transactions } = parse('Datum;credit;debet\n01/02/2026;;0,00\n', {
      ...options,
      columns: { booking_date: 'Datum', amount: { credit: 'credit', debit: 'debet' } },
    })

    expect(Object.is(transactions[0].amount, 0)).toBe(true)
  })

  it('leaves out an optional column given as undefined', () => {
    let { transactions } = parse('Datum;Bedrag\n01/02/2026;1\n', {
      ...options,
      columns: { booking_date: 'Datum', amount: 'Bedrag', currency: undefined },
    })

    expect(transactions[0]).toMatchObject({ amount: 1000, currency: null })
  })

  it('reads UTF-8, with or without a byte order mark, and Windows-1252', () => {
    let utf8 = new TextEncoder().encode('Datum;Bedrag;Naam\n01/02/2026;1;Café €\n')
    let bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])
    // `Café €` in Windows-1252
    let windows1252 = new Uint8Array([
      ...new TextEncoder().encode('Datum;Bedrag;Naam\n01/02/2026;1;Caf'),
      0xe9,
      0x20,
      0x80,
      0x0a,
    ])

    for (let bytes of [utf8, bom, windows1252]) {
      let { header, transactions } = parse(bytes, options)
      expect(header[0]).toBe('Datum')
      expect(transactions[0].cells[2]).toBe('Café €')
    }
    expect(decode(new Uint8Array([0x93, 0x41, 0x94]))).toBe('“A”')
    // The WHATWG Encoding Standard's index-windows-1252: the 5 unassigned bytes stay the C1 control
    // characters of the same value
    expect(decode(new Uint8Array([0x81, 0x8a, 0x8d, 0x8f, 0x90, 0x9d, 0x9f, 0xff]))).toBe(
      '\u0081\u0160\u008d\u008f\u0090\u009d\u0178\u00ff'
    )
  })

  it('decodes 20 MB of Windows-1252 in well under a second', () => {
    // `Café` and a line break, over and over: one character per byte took 2.6 s
    let bytes = new Uint8Array(20_000_000)
    for (let i = 0; i < bytes.length; i += 5) bytes.set([0x43, 0x61, 0x66, 0xe9, 0x0a], i)

    let start = performance.now()
    let text = decode(bytes)
    let elapsed = performance.now() - start

    expect(text.slice(0, 5)).toBe('Café\n')
    expect(text).toHaveLength(bytes.length)
    expect(elapsed).toBeLessThan(1000)
  })

  it.each([
    [
      'Datum;Bedrag\n01/02/2026;1,234,5\n',
      'Expected an amount, got "1,234,5" in column "Bedrag" on line 2',
    ],
    [
      'Datum;Bedrag\n30/02/2026;1\n',
      'Expected a date like DD/MM/YYYY, got "30/02/2026" in column "Datum" on line 2',
    ],
    ['Datum;Bedrag\n;1\n', 'Expected a value in column "Datum" on line 2'],
    ['Datum;Bedrag\n01/02/2026;1;\n', 'Expected 2 fields, got 3 on line 2'],
    [
      'Datum;Bedrag\n01/02/2026;"1\n',
      'Expected a closing quote for the field that starts on line 2',
    ],
    // A line that breaks as CSV comes before a value that doesn't read, wherever it is
    [
      'Datum;Bedrag;Datum\n30/02/2026;1\n01/02/2026;"1\n',
      'Expected a closing quote for the field that starts on line 3',
    ],
    [
      'Datum;Bedrag\n30/02/2026;1\n01/02/2026;"1\n',
      'Expected a closing quote for the field that starts on line 3',
    ],
    ['Datum;Bedrag\n01/02/2026;1"\n', 'Expected no quotes in a field without quotes on line 2'],
    [
      'Datum;Bedrag\n01/02/2026;"1"2\n',
      'Expected a delimiter or the end of the line after a quoted field, got "2" on line 2',
    ],
    [
      'Datum;Bedrag\n01/02/2026;1\r02/02/2026;1\n',
      'Expected a line feed after a carriage return on line 2',
    ],
    [
      'Datum;Bedrag\r01/02/2026;1\r\n',
      'Expected a carriage return without a line feed to end line 2, like the lines before it',
    ],
    ['Date;Bedrag\n01/02/2026;1\n', 'Expected a header with the columns "Datum", "Bedrag"'],
    ['Datum;Bedrag;Datum\n', 'Expected one column "Datum", got several on line 1'],
  ])('throws on %j', (csv, message) => {
    expect(() => parse(csv, options)).toThrow(parseError(message))
  })

  it('throws on a currency that is not 3 uppercase letters', () => {
    let columns = { booking_date: 'Datum', amount: 'Bedrag', currency: 'Munt' }

    for (let currency of ['EUR', 'eur', 'EU', 'EURO', '€']) {
      let read = () =>
        parse(`Datum;Bedrag;Munt\n01/02/2026;1;${currency}\n`, { ...options, columns })
      if (currency === 'EUR') expect(read().transactions[0].currency).toBe('EUR')
      else
        expect(read).toThrow(
          `Expected an ISO 4217 currency code, got "${currency}" in column "Munt" on line 2`
        )
    }

    // The error quotes at most 40 characters of what's in the file
    expect(() =>
      parse(`Datum;Bedrag;Munt\n01/02/2026;1;${'Jan Peeters '.repeat(10)}\n`, {
        ...options,
        columns,
      })
    ).toThrow(
      parseError(
        `Expected an ISO 4217 currency code, got "${'Jan Peeters '.repeat(4).slice(0, 40)}…" in column "Munt" on line 2`
      )
    )
  })

  it('throws when a row has both a credit and a debit, or neither', () => {
    let columns = { booking_date: 'Datum', amount: { credit: 'In', debit: 'Out' } }

    expect(() => parse('Datum;In;Out\n01/02/2026;1;1\n', { ...options, columns })).toThrow(
      'Expected an amount in either column "In" or "Out", got both on line 2'
    )
    expect(() => parse('Datum;In;Out;X\n01/02/2026;;;x\n', { ...options, columns })).toThrow(
      'Expected an amount in either column "In" or "Out", got neither on line 2'
    )
    expect(() => parse('Datum;In;Out\n01/02/2026;-1;\n', { ...options, columns })).toThrow(
      'Expected a positive amount in column "In" on line 2'
    )
  })
})

describe('parse with columns by position', () => {
  it('reads a column whose name another column has, or that has none', () => {
    let csv = 'Datum;Omschrijving;Omschrijving;;Bedrag\n3/01/2026;Kaart;Bakkerij Peeters;BE;-2,50\n'

    let [transaction] = parse(csv, {
      ...options,
      columns: {
        booking_date: 'Datum',
        amount: 'Bedrag',
        description: 1,
        counterparty_name: 2,
        communication: 3,
      },
    }).transactions

    expect(transaction).toMatchObject({
      description: 'Kaart',
      counterparty: { name: 'Bakkerij Peeters' },
      communication: 'BE',
      amount: -2500,
    })
  })

  it('counts a position in the header, below the lines above it', () => {
    let csv = 'Rekening;BE68539007547034\nDatum;Info;Bedrag\n3/01/2026;Koffie;-2,50\n'

    let { preamble, transactions } = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: 2, description: 1 },
    })

    expect(preamble).toEqual([['Rekening', 'BE68539007547034']])
    expect(transactions[0]).toMatchObject({ line: 3, amount: -2500, description: 'Koffie' })
  })

  it('takes the first row as the header when every column is a position', () => {
    let { header, transactions } = parse('A;B\n3/01/2026;-2,50\n', {
      ...options,
      columns: { booking_date: 0, amount: 1 },
    })

    expect(header).toEqual(['A', 'B'])
    expect(transactions.map(({ line, amount }) => ({ line, amount }))).toEqual([
      { line: 2, amount: -2500 },
    ])
  })

  it('reads a credit and a debit by position', () => {
    let csv = 'Datum;Bedrag;Bedrag\n3/01/2026;;2,50\n4/01/2026;1,00;\n'

    let { transactions } = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: { credit: 1, debit: 2 } },
    })

    expect(transactions.map((row) => row.amount)).toEqual([-2500, 1000])
  })

  it.each([
    [
      'Datum;Bedrag\n3/01/2026;BROKEN\n',
      { booking_date: 0, amount: 1 },
      'Expected an amount, got "BROKEN" in column 2 on line 2',
    ],
    [
      'Datum;Bedrag\n;1\n',
      { booking_date: 0, amount: 1 },
      'Expected a value in column 1 on line 2',
    ],
    [
      'Datum;In;Out\n01/02/2026;1;1\n',
      { booking_date: 'Datum', amount: { credit: 1, debit: 2 } },
      'Expected an amount in either column 2 or 3, got both on line 2',
    ],
    [
      'X\nDatum;Bedrag\n3/01/2026;1\n',
      { booking_date: 'Datum', amount: 'Bedrag', description: 2 },
      'Expected a column 3 in the header on line 2, which has 2 columns',
    ],
  ])('names the column by its position in an error, on %j', (csv, columns, message) => {
    expect(() => parse(csv, { ...options, columns })).toThrow(parseError(message))
  })

  it('throws on an empty file, that it has no header on line 1', () => {
    expect(() => parse('', { ...options, columns: { booking_date: 0, amount: 1 } })).toThrow(
      parseError('Expected a row that starts on line 1 as the header')
    )
  })

  it.each([-1, 1.5, Number.NaN])('throws a plain error on a position of %d', (position) => {
    let read = () =>
      parse('Datum;Bedrag\n', { ...options, columns: { booking_date: 0, amount: position } })

    expect(read).toThrow(
      `Expected a column's position to be a whole number from 0, got ${position}`
    )
    expect(read).not.toThrow(ParseError)
  })
})

describe('parse with the direction of the amount in another column', () => {
  let columns = {
    booking_date: 'Datum',
    amount: { value: 'Bedrag', indicator: { column: 'Af/Bij', credit: 'Bij', debit: 'Af' } },
  }

  it('reads a debit as negative, with or without a minus, and a credit as itself', () => {
    let csv =
      'Datum;Bedrag;Af/Bij\n3/01/2026;12,50;Af\n4/01/2026;-3,00;Af\n5/01/2026;2,00; Bij \n6/01/2026;0,00;Af\n'

    let { transactions } = parse(csv, { ...options, columns })

    // `toEqual` tells `-0` and `0` apart
    expect(transactions.map((row) => row.amount)).toEqual([-12500, -3000, 2000, 0])
  })

  it('reads them by position', () => {
    let { transactions } = parse('3/01/2026;12,50;D\n', {
      ...options,
      header: null,
      columns: {
        booking_date: 0,
        amount: { value: 1, indicator: { column: 2, credit: 'C', debit: 'D' } },
      },
    })

    expect(transactions[0].amount).toBe(-12500)
  })

  it.each([
    ['3/01/2026;12,50;af', 'Expected "Bij" or "Af", got "af" in column "Af/Bij" on line 2'],
    ['3/01/2026;12,50;', 'Expected a value in column "Af/Bij" on line 2'],
    ['3/01/2026;;Af', 'Expected a value in column "Bedrag" on line 2'],
    [
      '3/01/2026;-12,50;Bij',
      'Expected a positive amount in column "Bedrag" for a credit on line 2',
    ],
  ])('throws on %j', (row, message) => {
    expect(() => parse(`Datum;Bedrag;Af/Bij\n${row}\n`, { ...options, columns })).toThrow(
      parseError(message)
    )
  })

  it('reads a file of only debits with only the value of a debit', () => {
    let only = {
      ...columns,
      amount: { value: 'Bedrag', indicator: { column: 'Af/Bij', debit: 'Af' } },
    }
    let csv = 'Datum;Bedrag;Af/Bij\n3/01/2026;12,50;Af\n4/01/2026;0,00;Af\n'

    expect(parse(csv, { ...options, columns: only }).transactions.map((row) => row.amount)).toEqual(
      [-12500, 0]
    )
    // Any other value is no debit, and there's no value of a credit to read it as
    expect(() => parse(`${csv}5/01/2026;2,00;Bij\n`, { ...options, columns: only })).toThrow(
      parseError('Expected "Af", got "Bij" in column "Af/Bij" on line 4')
    )
  })

  it.each([
    ['Af', 'Af'],
    [' Af', 'Af '],
    ['', 'Af'],
    ['Bij', ''],
    [undefined, undefined],
  ])('throws a plain error on a credit %j and a debit %j', (credit, debit) => {
    let read = () =>
      parse('Datum;Bedrag;Af/Bij\n', {
        ...options,
        columns: {
          ...columns,
          // As an app without types could give them
          amount: {
            ...columns.amount,
            indicator: { column: 'Af/Bij', credit, debit } as Indicator,
          },
        },
      })

    expect(read).toThrow('Expected a value for a credit, a debit or both, and two different ones')
    expect(read).not.toThrow(ParseError)
  })
})

describe('parse with lines to skip', () => {
  let csv = 'Datum;Bedrag\n3/01/2026;-2,50\nTotaal;-2,50\n4/01/2026;1,00\n'

  it('leaves out the rows that start on those lines, and reads the others', () => {
    expect(() => parse(csv, options)).toThrow(
      parseError('Expected a date like DD/MM/YYYY, got "Totaal" in column "Datum" on line 3')
    )

    let { transactions } = parse(csv, { ...options, skip: [3] })

    expect(transactions.map(({ line, amount }) => ({ line, amount }))).toEqual([
      { line: 2, amount: -2500 },
      { line: 4, amount: 1000 },
    ])
  })

  it('still throws on a row it was not told about', () => {
    expect(() => parse(`${csv}Totaal;-1,50\n`, { ...options, skip: [3] })).toThrow(
      parseError('Expected a date like DD/MM/YYYY, got "Totaal" in column "Datum" on line 5')
    )
  })

  it('leaves out a row of a file without a header before it counts its fields', () => {
    let { transactions } = parse('Van 1/01 tot 31/01\n3/01/2026;-2,50\n', {
      ...options,
      header: null,
      skip: [1],
      columns: { booking_date: 0, amount: 1 },
    })

    expect(transactions.map((row) => row.line)).toEqual([2])
  })

  it.each([
    ['the header', 1, 'Datum;Bedrag\n3/01/2026;1\n', {}],
    ['past the end', 4, 'Datum;Bedrag\n3/01/2026;1\n', {}],
    ['above the header', 1, 'Van;tot\nDatum;Bedrag\n3/01/2026;1\n', {}],
    [
      'inside a quoted field',
      3,
      'Datum;Bedrag;Info\n3/01/2026;1;"Koffie\nmet melk"\n4/01/2026;1;Thee\n',
      {},
    ],
    ['of a header given', 2, 'Van;tot\nDatum;Bedrag\n3/01/2026;1\n', { header: 2 }],
  ])('throws on a line %s, which starts no row below it', (_, line, file, given) => {
    expect(() => parse(file, { ...options, ...given, skip: [line] })).toThrow(
      parseError(`Expected a row below the header that starts on line ${line} to skip`)
    )
  })

  it('throws on a line past the end of a file without a header', () => {
    let read = () =>
      parse('3/01/2026;1\n', {
        ...options,
        header: null,
        columns: { booking_date: 0, amount: 1 },
        skip: [5],
      })

    expect(read).toThrow(parseError('Expected a row that starts on line 5 to skip'))
  })

  it.each([0, -1, 1.5])('throws a plain error on a line %d', (line) => {
    let read = () => parse('Datum;Bedrag\n', { ...options, skip: [line] })

    expect(read).toThrow(`Expected a line to skip to be a whole number from 1, got ${line}`)
    expect(read).not.toThrow(ParseError)
  })
})

describe('parse with the line of the header', () => {
  it('reads the header on the line given, with every row above it in the preamble', () => {
    // The first line has every name too, which is how the header is found without the option
    let csv = 'Datum;Bedrag\nVan;tot\nDatum;Bedrag\n3/01/2026;-2,50\n'

    let { preamble, header, transactions } = parse(csv, { ...options, header: 3 })

    expect(preamble).toEqual([
      ['Datum', 'Bedrag'],
      ['Van', 'tot'],
    ])
    expect(header).toEqual(['Datum', 'Bedrag'])
    expect(transactions.map(({ line, amount }) => ({ line, amount }))).toEqual([
      { line: 4, amount: -2500 },
    ])
  })

  it('reads a file without a header from its first line, by position', () => {
    let csv = '\n3/01/2026;-2,50;Koffie\n4/01/2026;1,00;Terug\n'

    let { preamble, header, transactions } = parse(csv, {
      ...options,
      header: null,
      columns: { booking_date: 0, amount: 1, description: 2 },
    })

    expect(preamble).toEqual([])
    expect(header).toEqual([])
    expect(
      transactions.map(({ line, amount, description }) => ({ line, amount, description }))
    ).toEqual([
      { line: 2, amount: -2500, description: 'Koffie' },
      { line: 3, amount: 1000, description: 'Terug' },
    ])
  })

  it.each([
    [
      'Datum;Bedrag\n3/01/2026;1\n',
      { header: 3 },
      'Expected a row that starts on line 3 as the header',
    ],
    // Line 2 is inside the quoted field of the row on line 1
    [
      '"Da\ntum";Bedrag\n3/01/2026;1\n',
      { header: 2 },
      'Expected a row that starts on line 2 as the header',
    ],
    ['Info\nDatum;Bedrag\n', { header: 1 }, 'Expected a column "Datum" in the header on line 1'],
    [
      '3/01/2026;1\n4/01/2026;1;x\n',
      { header: null, columns: { booking_date: 0, amount: 1 } },
      'Expected 2 fields, got 3 on line 2',
    ],
    [
      '3/01/2026;1\n',
      { header: null, columns: { booking_date: 0, amount: 2 } },
      'Expected a column 3 on line 1, which has 2 columns',
    ],
  ] as const)('throws on %j with %j', (csv, given, message) => {
    expect(() => parse(csv, { ...options, ...given })).toThrow(parseError(message))
  })

  it.each([
    [
      { header: null },
      'Expected every column to be a position in a file without a header, got "Datum"',
    ],
    [{ header: 0 }, "Expected the header's line to be a whole number from 1, got 0"],
    [{ header: 1.5 }, "Expected the header's line to be a whole number from 1, got 1.5"],
  ] as const)('throws a plain error on %j', (given, message) => {
    let read = () => parse('Datum;Bedrag\n', { ...options, ...given })

    expect(read).toThrow(message)
    expect(read).not.toThrow(ParseError)
  })
})

describe('guess', () => {
  it('reads a file without a header by position, from its first line', () => {
    let csv = '13/01/2026;-12,50;Bakkerij Peeters;EUR\n14/01/2026;2.000,00;Loon januari;EUR\n'

    let { options } = guess(csv)

    expect(options).toMatchObject({
      header: null,
      decimal: ',',
      columns: { booking_date: 0, amount: 1, description: 2, currency: 3 },
    })
    expect(parse(csv, options).transactions.map(({ line, amount }) => ({ line, amount }))).toEqual([
      { line: 1, amount: -12500 },
      { line: 2, amount: 2000000 },
    ])
  })

  it('reads the columns of an export it has no preset for', () => {
    let csv = [
      'Rekening;Boekingsdatum;Valutadatum;Bedrag;Saldo;Munt;Tegenpartij;Naam van de tegenpartij;Straat en nummer;Postcode en gemeente;Mededeling',
      'BE68539007547034;13/01/2026;12/01/2026;-45,30;100,00;EUR;BE71096123456769;Supermarkt;Markt 1;9000 Gent;Boodschappen',
      'BE68539007547034;14/01/2026;14/01/2026;1.200,00;1.300,00;EUR;BE62510007547061;Werkgever NV;;;Loon',
    ].join('\r\n')

    expect(guess(csv)).toEqual({
      options: {
        delimiter: ';',
        decimal: ',',
        date: { order: 'DMY', separator: '/' },
        columns: {
          account: 'Rekening',
          booking_date: 'Boekingsdatum',
          value_date: 'Valutadatum',
          amount: 'Bedrag',
          balance: 'Saldo',
          currency: 'Munt',
          counterparty_name: 'Naam van de tegenpartij',
          counterparty_account: 'Tegenpartij',
          counterparty_address: ['Straat en nummer', 'Postcode en gemeente'],
          communication: 'Mededeling',
        },
      },
      assumed: [],
    })
  })

  it('reads the columns from their values when the names are unknown', () => {
    let csv = [
      'When,What,Nr,Received,Spent,Left',
      '2026-01-13,Coffee shop,000123456789012,,-3.50,96.50',
      '2026-01-14,Salary,000123456789013,"1,200.00",,"1,296.50"',
    ].join('\n')

    expect(guess(csv)).toEqual({
      options: {
        delimiter: ',',
        decimal: '.',
        date: { order: 'YMD', separator: '-' },
        columns: {
          booking_date: 'When',
          amount: { credit: 'Received', debit: 'Spent' },
          description: 'What',
        },
      },
      assumed: [],
    })
  })

  it('reads a date column that writes some years with 2 digits', () => {
    let csv = ['Boekingsdatum;Bedrag', '28/01/2026;-8,40', '05/01/26;-1.120,00'].join('\r\n')
    let { options } = guess(csv)

    expect(guess(csv)).toMatchObject({ options: { date: { order: 'DMY' } }, assumed: [] })
    expect(parse(csv, options).transactions.map((row) => row.booking_date)).toEqual([
      '2026-01-28',
      '2026-01-05',
    ])
  })

  it('assumes the order of a date column where no year has 4 digits', () => {
    // `26-12-27` can also be the 27th of December 2026, with the year first
    let csv = ['Datum;Bedrag', '26-12-27;-8,40', '26-12-28;-1,00'].join('\r\n')

    expect(guess(csv)).toMatchObject({
      options: { date: { order: 'DMY', separator: '-' } },
      assumed: ['date'],
    })
  })

  it('finds the header below more lines than the table has', () => {
    let csv = [
      'Boekingsdatum vanaf;01/01/2026',
      'Boekingsdatum tot en met;31/01/2026',
      'Laatste saldo;1.234,56 EUR',
      ';',
      'Rekening;Boekingsdatum;Bedrag;Devies',
      'BE68539007547034;28/01/2026;-8,40;EUR',
      'BE68539007547034;27/01/2026;-1.120,00;EUR',
    ].join('\r\n')

    expect(guess(csv).options.columns).toEqual({
      account: 'Rekening',
      booking_date: 'Boekingsdatum',
      amount: 'Bedrag',
      currency: 'Devies',
    })
  })

  it('reads a name as what it says only when its values fit', () => {
    let csv = [
      'Datum;Bedrag in EUR;Tegenpartij;Saldo',
      '13/01/2026;-12,40;BE12AB;1.234.567',
      '14/01/2026;2.650,00;BE34CD;1.237.217',
    ].join('\n')

    expect(guess(csv).options.columns).toEqual({
      booking_date: 'Datum',
      amount: 'Bedrag in EUR',
      counterparty_name: 'Tegenpartij',
      balance: 'Saldo',
    })
  })

  it('reads several thousands separators as such', () => {
    let csv = 'Datum;Bedrag\n13/01/2026;-12\n14/01/2026;1.234.567\n'

    expect(guess(csv)).toMatchObject({ options: { decimal: ',' }, assumed: [] })
  })

  it('reads the decimal mark from the columns that hold money only', () => {
    // `1.500` could be either, which a reference or a date with points doesn't settle
    for (let reference of ['ABC', '12.34', '01.02.26']) {
      let csv = `Datum;Bedrag;Referentie\n24/12/2026;1.500;${reference}\n`
      let { options, assumed } = guess(csv)

      expect(options).toMatchObject({ decimal: ',', columns: { amount: 'Bedrag' } })
      expect(assumed).toEqual(['decimal'])
      expect(parse(csv, options).transactions[0].amount).toBe(1_500_000)
    }

    // A column it doesn't know the name of can hold money, but `01.02.26` isn't an amount
    let csv = 'Datum;Bedrag;Kenmerk\n13/02/2026;12.50;01.02.26\n14/02/2026;-3.10;03.04.26\n'
    let { options } = guess(csv)
    expect(options).toMatchObject({ decimal: '.', columns: { amount: 'Bedrag' } })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([12_500, -3_100])
  })

  it('leaves out the columns whose name another one has, as the name says what but not which', () => {
    let csv = 'Datum;Bedrag;Omschrijving;Omschrijving\n24/12/2026;1,00;Koffie;Thee\n'
    let { options } = guess(csv)

    expect(options.columns).toEqual({ booking_date: 'Datum', amount: 'Bedrag' })
    expect(parse(csv, options).transactions[0].amount).toBe(1000)
  })

  it('reads a column without a name by its values, and by its position', () => {
    let csv = 'Datum;Bedrag;\n24/12/2026;1,00;Koffie met melk\n'
    let { options } = guess(csv)

    expect(options).toMatchObject({
      header: 1,
      columns: { booking_date: 'Datum', amount: 'Bedrag', description: 2 },
    })
    expect(parse(csv, options).transactions[0].description).toBe('Koffie met melk')
  })

  it('never reads an amount from a column whose name another one has, such as one of two balances', () => {
    let csv = 'Date;Balance;Balance;X\n13/01/2026;-300,00;200,00;1,00\n'

    expect(guess(csv).options.columns.amount).toBe('X')
  })

  it('reads the amount from a named column, also next to a column without a name', () => {
    let csv = 'Date;X;\n13/01/2026;1,00;12,99\n14/01/2026;2,00;-54,00\n'

    expect(guess(csv).options.columns.amount).toBe('X')
  })

  it('never lets a column without a name settle the decimal mark in a file with a header', () => {
    let { options, assumed } = guess('Date;Amount;\n13/01/2026;1.500;12.34\n')

    expect(options.decimal).toBe(',')
    expect(assumed).toContain('decimal')
  })

  it.each([
    ['Date;;Description\n13/01/2026;-12.50;Coffee\n14/01/2026;2,000.00;Salary\n', 1, 3],
    ['Account BE68539007547034\n;;\n13/01/2026;-12.50;Coffee\n14/01/2026;20.00;Salary\n', 2, 3],
    ['Date;;Description\n13/01/2026;-12,50;Coffee\n14/01/2026;2.000,00;Salary\n', 1, 3],
    ['Date;;Balance\n13/01/2026;-12.50;1000\n14/01/2026;20.00;1020\n', 1, 3],
    // Columns named after nothing it knows, next to columns without a name with amounts
    ['Date;X;;\n13/01/2026;Coffee;12.34;-5.00\n14/01/2026;Tea;1.50;-2.00\n', 1, 4],
  ])(
    'never reads the amount from a column without a name in a file with a header, in %j',
    (csv, line, columns) => {
      // It could as well be a balance or a fee, so the user maps it by its position
      expect(() => guess(csv)).toThrow(
        parseError(
          `Expected a column with amounts in the header on line ${line}, which has ${columns} columns`
        )
      )
    }
  )

  it('finds the header below lines padded to its width', () => {
    let csv = [
      'Boekingsdatum vanaf;01/01/2026;;;',
      'Bedrag vanaf;100;;;',
      'Laatste saldo;1.234,56 EUR;;;',
      'Datum/uur van het laatste saldo;31/01/2026 10:00;;;',
      ';;;;',
      'Rekening;Boekingsdatum;Bedrag;Devies;Omschrijving',
      'BE68539007547034;28/01/2026;-8,40;EUR;Koffie',
      'BE68539007547034;27/01/2026;-1.120,00;EUR;Huur',
    ].join('\r\n')

    let { options } = guess(csv)

    expect(options.header).toBe(6)
    expect(options.columns).toEqual({
      account: 'Rekening',
      booking_date: 'Boekingsdatum',
      amount: 'Bedrag',
      currency: 'Devies',
      description: 'Omschrijving',
    })
  })

  it.each([
    'Datum;Bedrag;;;\n13/01/2026;-1,50;Koffie;EUR;BE68539007547034\n14/01/2026;2,00;Thee;EUR;BE68539007547034\n',
    'Datum;Bedrag;;;\n;;;;\n13/01/2026;-1,50;Koffie;EUR;BE68539007547034\n',
  ])('reads a header that names fewer than half of its columns as one, in %j', (csv) => {
    expect(guessLayout(csv).header).toBe(1)
    expect(guess(csv).options.columns).toMatchObject({ booking_date: 'Datum', amount: 'Bedrag' })
  })

  it.each([
    [
      'Date;Amount;\nPending;N/A;Coffee\n2026-01-17;2.00;Tea\n',
      'Expected amounts with the decimal mark of the others in column 2, which is named as the amount, on line 2',
    ],
    [
      'Datum;Bedrag;;;\nPending;N/A;Coffee;EUR;BE68539007547034\n13/01/2026;-1,50;Tea;EUR;BE68539007547034\n',
      'Expected amounts with the decimal mark of the others in column 2, which is named as the amount, on line 2',
    ],
    [
      ';15.00;\nPending;N/A;Coffee\n2026-01-17;2.00;Tea\n',
      'Expected a column with dates in the header on line 1, which has 3 columns',
    ],
    [
      ';;\nPending;N/A;Coffee\n2026-01-17;2.00;Tea\n',
      'Expected a column with dates in the header on line 1, which has 3 columns',
    ],
    [
      'Pending;;\nPending;N/A;Coffee\n2026-01-17;2.00;Tea\n',
      'Expected a column with dates in the header on line 1, which has 3 columns',
    ],
    [
      'When;Amount;;;\n2026-01-13;1.00;;;\nDate;Amount;;;\n2026-01-14;2.00;;;\n',
      'Expected amounts with the decimal mark of the others in column 2, which is named as the amount, on line 3',
    ],
    [
      'When;Amount;;;;;\nPending;N/A;Coffee;;;;\nDate;Amount;;;;;\n2026-01-14;2.00;Tea;;;;\n',
      'Expected amounts with the decimal mark of the others in column 2, which is named as the amount, on line 2',
    ],
  ])(
    'never takes a row without the names of a date and an amount for the header below padding, on %j',
    (csv, message) => {
      expect(() => guess(csv)).toThrow(parseError(message))
    }
  )

  it.each(['2026-01-13;1.00;;;\n2026-01-14;2.00;Datum;Bedrag;\n2026-01-15;3.00;;;\n'])(
    'reads a file without a header whose transactions name a date and an amount, in %j',
    (csv) => {
      let { options } = guess(csv)

      expect(options.header).toBeNull()
      expect(parse(csv, options).transactions.map((row) => row.line)).toEqual(
        csv
          .trim()
          .split('\n')
          .map((_, i) => i + 1)
      )
    }
  )

  it('reads the header above a transaction that names a date and an amount in its text', () => {
    let csv = 'When;Value;;;\n2026-01-13;1.00;Software update;Credit;\n2026-01-14;2.00;;;\n'

    expect(guessLayout(csv).header).toBe(1)
    expect(parse(csv, guess(csv).options).transactions.map((row) => row.line)).toEqual([2, 3])
  })

  it('gives the line of a header after blank lines', () => {
    expect(guess('\nDatum;Bedrag\n13/01/2026;-12,50\n').options.header).toBe(2)
  })

  it.each([
    // The first transaction has no date, which makes its row look like column names
    [';1,00\n14/01/2026;2,00\n', 1],
    ['Van 1/01 tot 31/01\n;1,00\n14/01/2026;2,00\n', 2],
    // The only debit, in a file of credits and debits
    [';10,00;\n14/01/2026;;2,00\n15/01/2026;;3,00\n', 1],
    // An amount with the other decimal mark
    [';1.25\n14/01/2026;2,00\n', 1],
    // A date that doesn't exist, so the row reads as names, and the only debit
    ['31/02/2026;10,00;\n14/01/2026;;2,00\n15/01/2026;;3,00\n', 1],
  ])('throws on a header whose amount column holds an amount, on %j', (csv, line) => {
    expect(() => guess(csv)).toThrow(
      parseError(`Expected a header with column names on line ${line}`)
    )
  })

  it.each([
    'Date\nDate;Bedrag;\n13/01/2026;1,00;Koffie\n',
    'Datum;Bedrag\nDatum;Bedrag;Omschrijving\n13/01/2026;-12,50;Koffie\n',
  ])('gives the line of the header when a column is a position, for %j', (csv) => {
    let { options } = guess(csv)

    expect(options.header).toBe(2)
    expect(parse(csv, options).transactions[0]).toMatchObject({ line: 3, description: 'Koffie' })
  })

  it('reads a file without a header after blank lines', () => {
    let csv = '\n\n13/01/2026;-12,50;Koffie\n14/01/2026;5,00;Thee\n'

    let { options } = guess(csv)

    expect(options.header).toBeNull()
    expect(parse(csv, options).transactions.map((row) => row.line)).toEqual([3, 4])
  })

  it('reads the dates and the amount from columns that fill every row, which parse requires', () => {
    // Both columns named `Datum` are left out, and so are the columns that miss a date or an amount
    let csv =
      'Datum;Datum;Valuta;Wanneer;X;Y\n13/01/2026;13/01/2026;;13/01/2026;-1,50;-2,50\n14/01/2026;14/01/2026;14/01/2026;14/01/2026;;-3,50\n'
    let { options } = guess(csv)

    expect(options.columns).toMatchObject({ booking_date: 'Wanneer', amount: 'Y' })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-2500, -3500])
  })

  it('reads the dates and the amount only from columns that fill every row', () => {
    // An empty due date or original amount on one row, and two columns that both go out
    let cases = [
      [
        'Vervaldatum;Datum;Bedrag\n;15/01/2026;-10,00\n16/01/2026;16/01/2026;20,00\n',
        'Datum',
        'Bedrag',
      ],
      [
        'Datum;Oorspronkelijk bedrag;Bedrag\n15/01/2026;;-10,00\n16/01/2026;;20,00\n',
        'Datum',
        'Bedrag',
      ],
    ] as const
    for (let [csv, booking_date, amount] of cases) {
      let { options } = guess(csv)
      expect(options.columns).toMatchObject({ booking_date, amount })
      expect(parse(csv, options).transactions).toHaveLength(2)
    }

    expect(() => guess('Datum;A;B\n15/01/2026;-10,00;\n16/01/2026;;-20,00\n')).toThrow(
      parseError('Expected a column with amounts in the header on line 1, which has 3 columns')
    )
  })

  it("throws on a column named as the amount that doesn't hold amounts, instead of taking another", () => {
    // `1234.567` can't have a point between thousands, unlike the fee's comma
    let csv = 'Datum;Bedrag;Kosten\n13/12/2025;1234.567;2,50\n'

    expect(() => guess(csv)).toThrow(
      parseError(
        'Expected amounts with the decimal mark of the others in column 2, which is named as the amount, on line 2'
      )
    )
  })

  it('reads 1234.567 with a decimal point, which has no point between thousands', () => {
    let csv = 'Datum;Bedrag\n13/12/2025;1234.567\n'
    let { options } = guess(csv)

    expect(options.decimal).toBe('.')
    expect(parse(csv, options).transactions[0].amount).toBe(1234567)
  })

  it.each([
    [
      'a blank',
      '100,00',
      '',
      'Expected an amount in column 3, which is named as the amount, on line 3',
    ],
    [
      'no amount',
      'BROKEN',
      '1,00',
      'Expected amounts with the decimal mark of the others in column 3, which is named as the amount, on line 2',
    ],
  ])(
    'throws on %s in the column named as the amount next to an amount currency',
    (_, first, second, message) => {
      let csv = `Date;Amount Currency;Amount;Fee\n13/12/2025;EUR;${first};2,00\n14/12/2025;EUR;${second};3,00\n`

      expect(() => guess(csv)).toThrow(parseError(message))
    }
  )

  it.each([
    ['before', 'Date;Amount;Fee Amount\n13/12/2025;100,00;2,00\n14/12/2025;;3,00\n', 2],
    ['after', 'Date;Fee Amount;Amount\n13/12/2025;2,00;100,00\n14/12/2025;3,00;\n', 3],
  ])('throws on a blank in a column named only Amount %s a longer name', (_, csv, column) => {
    expect(() => guess(csv)).toThrow(
      parseError(`Expected an amount in column ${column}, which is named as the amount, on line 3`)
    )
  })

  it('throws on a column named as the amount without any', () => {
    expect(() => guess('Datum;Bedrag;Kosten\n13/12/2025;;2,50\n14/12/2025;;3,00\n')).toThrow(
      parseError('Expected an amount in column 2, which is named as the amount, on line 2')
    )
  })

  it('throws on a blank in the column named as the amount, instead of taking a fee', () => {
    let csv = 'Datum;Bedrag;Kosten\n13/12/2025;100,00;2,00\n14/12/2025;;3,00\n'

    expect(() => guess(csv)).toThrow(
      parseError('Expected an amount in column 2, which is named as the amount, on line 3')
    )
  })

  it.each([
    ['Debet', 'Credit'],
    ['DR', 'CR'],
    ['Af', 'Bij'],
  ])(
    'reads the direction of an amount without a minus from a column of %s and %s',
    (debit, credit) => {
      let csv = `Datum;Bedrag;Debet/Credit\n13/12/2025;100,00;${debit}\n14/12/2025;5,00;${credit}\n`

      let { options } = guess(csv)

      expect(options.columns.amount).toEqual({
        value: 'Bedrag',
        indicator: { column: 'Debet/Credit', credit, debit },
      })
      expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-100000, 5000])
    }
  )

  it.each([
    // `parse` compares the value as it's written, so `Debet` and `DEBET` aren't the same direction
    [
      'a debit written two ways',
      'Datum;Bedrag;Debet/Credit\n13/12/2025;100,00;Debet\n14/12/2025;5,00;DEBET\n15/12/2025;7,00;Credit\n',
      2,
    ],
    // A zero has to have a direction too, as `parse` reads one on every row
    [
      'no direction on a zero',
      'Datum;Bedrag;Af/Bij\n13/01/2026;100,00;Af\n14/01/2026;50,00;Bij\n15/01/2026;0,00;\n',
      2,
    ],
    [
      'a zero with a debit written another way',
      'Datum;Bedrag;Af/Bij\n13/01/2026;100,00;Af\n14/01/2026;50,00;Bij\n15/01/2026;0,00;AF\n',
      2,
    ],
    // A reference is no direction, and a plus says the amount is a credit
    [
      'a plus and a reference of D and C',
      'Date;Amount;Reference\n13/01/2026;+1,00;D\n14/01/2026;+2,00;C\n',
      2,
    ],
    [
      'a second reference of D and C',
      'Date;Amount;Reference;Customer Reference\n13/01/2026;1,00;ABC;D\n14/01/2026;2,00;DEF;C\n',
      2,
      4,
    ],
    [
      'two references of D and C',
      'Date;Amount;Reference;Reference\n13/01/2026;1,00;D;D\n14/01/2026;2,00;C;C\n',
      2,
    ],
    ['a reference named Ref', 'Date;Amount;Ref\n13/01/2026;1,00;D\n14/01/2026;2,00;C\n', 2],
    ['a reference named Ref.', 'Date;Amount;Ref.\n13/01/2026;1,00;C\n14/01/2026;2,00;D\n', 3],
    // A name two columns have doesn't say which to read, also when it's named after both directions
    [
      'two columns named after both directions',
      'Date;Amount;Debit/Credit;Debit/Credit\n13/01/2026;1,00;D;D\n14/01/2026;2,00;C;C\n',
      2,
    ],
    ['a minus on a zero', 'Date;Amount;D/C\n13/01/2026;1,00;D\n14/01/2026;-0,00;C\n', 2],
  ] as [string, string, number, number?][])(
    'throws instead of reading the direction from another column, on %s',
    (_, csv, line, column = 3) => {
      expect(() => guess(csv)).toThrow(
        parseError(
          `Expected the sign of the amount to agree with column ${column}, which says whether it goes in or out, on line ${line}`
        )
      )
    }
  )

  it('reads the direction of a zero credit, and takes it from a column named as the description', () => {
    let csv =
      'Date,Amount,Type,Merchant\n2026-01-13,100.00,Debit,Coffee shop\n2026-01-14,0.00,Credit,Employer Ltd\n'

    let { options } = guess(csv)

    expect(options.columns).toMatchObject({
      amount: { value: 'Amount', indicator: { column: 'Type', credit: 'Credit', debit: 'Debit' } },
      description: 'Merchant',
    })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-100000, 0])
  })

  it.each([
    ['a debit without a minus after one with', '-100,00;Debet', '5,00;Debet', 3],
    ['a credit with a minus', '-100,00;Debet', '-5,00;Credit', 3],
  ])('throws on an amount with %s', (_, first, second, line) => {
    let csv = `Datum;Bedrag;Debet/Credit\n13/12/2025;${first}\n14/12/2025;${second}\n`

    expect(() => guess(csv)).toThrow(
      parseError(
        `Expected the sign of the amount to agree with column 3, which says whether it goes in or out, on line ${line}`
      )
    )
  })

  it.each([
    ['Amount Currency', 'Date;Amount Currency;Amount\n13/12/2025;EUR;10,00\n', 'Amount'],
    [
      'Amount Currency next to debits and credits',
      'Date;Debit;Credit;Amount Currency\n13/12/2025;10,00;;EUR\n14/12/2025;;20,00;EUR\n',
      { credit: 'Credit', debit: 'Debit' },
    ],
    [
      'an original amount with its currency',
      'Date;Original amount;Amount\n13/12/2025;10,00 USD;9,20\n',
      'Amount',
    ],
  ])('takes the amount next to a column named after it, such as %s', (_, csv, amount) => {
    expect(guess(csv).options.columns.amount).toEqual(amount)
  })

  it('pairs later columns of money in and out when the first two both have minuses', () => {
    let csv = [
      'Datum;X;Y;P;Q',
      '15/01/2026;-1,00;;5,00;',
      '16/01/2026;-2,00;;;-6,00',
      '17/01/2026;;-3,00;;-7,00',
    ].join('\n')

    expect(guess(csv).options.columns.amount).toEqual({ debit: 'Q', credit: 'P' })
  })

  it.each([
    [
      'after',
      'Date;Amount;Reference;Debit/Credit\n13/12/2025;10,00;Credit;Debit\n14/12/2025;2,00;Credit;Credit\n',
      3,
    ],
    [
      'before',
      'Date;Amount;Debit/Credit;Reference\n13/12/2025;10,00;Debit;Credit\n14/12/2025;2,00;Credit;Credit\n',
      4,
    ],
    // The amount takes its direction from the column named after both, so the reference disagrees
  ])('checks a column of directions %s a reference with those words', (_, csv, column) => {
    expect(() => guess(csv)).toThrow(
      parseError(
        `Expected the sign of the amount to agree with column ${column}, which says whether it goes in or out, on line 2`
      )
    )
  })

  it.each([
    ['inferred', 'Date;X;Y;Debit/Credit\n13/12/2025;100,00;;Credit\n14/12/2025;;5,00;Debit\n'],
    ['named', 'Date;Debit;Credit;Type\n13/12/2025;100,00;;Credit\n14/12/2025;;5,00;Debit\n'],
  ])('throws on %s columns of money in and out that disagree with the directions', (_, csv) => {
    expect(() => guess(csv)).toThrow(
      parseError(
        'Expected the sign of the amount to agree with column 4, which says whether it goes in or out, on line 2'
      )
    )
  })

  it.each([
    ['comes first', 'Date;Fee Amount;Amount\n13/12/2025;2,00;100,00\n14/12/2025;3,00;200,00\n'],
    ['comes last', 'Date;Amount;Fee Amount\n13/12/2025;100,00;2,00\n14/12/2025;200,00;3,00\n'],
  ])('takes the column named only Amount when one with a longer name %s', (_, csv) => {
    expect(guess(csv).options.columns.amount).toBe('Amount')
  })

  it.each(['Amount;Amount', 'Amount;AMOUNT'])(
    'throws on two columns named only Amount, %s',
    (names) => {
      expect(() => guess(`Date;${names};Fee\n13/12/2025;1,00;2,00;3,00\n`)).toThrow(
        parseError('Expected one column named as the amount, got several in the header on line 1')
      )
    }
  )

  it.each([
    ['Deposits;Withdrawals', '1000.00;', ';500.00'],
    ['Withdrawals;Deposits', ';1000.00', '500.00;'],
  ])('reads %s as money in and out', (names, first, second) => {
    let csv = `Date;Description;${names};Balance\n13/12/2025;Salary;${first};1200.00\n14/12/2025;Rent;${second};700.00\n`
    let { options } = guess(csv)

    expect(options.columns.amount).toEqual({ credit: 'Deposits', debit: 'Withdrawals' })
    expect(parse(csv, options).transactions.map(({ amount }) => amount)).toEqual([1000000, -500000])
  })

  it('checks the pair of money in and out it took, not a lone column named Credit', () => {
    let csv = 'Date;Credit;X;Y;Type\n13/12/2025;100,00;100,00;;Credit\n14/12/2025;;;5,00;Debit\n'
    expect(() => guess(csv)).toThrow(
      parseError(
        'Expected the sign of the amount to agree with column 5, which says whether it goes in or out, on line 2'
      )
    )
  })

  it('throws on a value that is no direction in a column named after both', () => {
    let csv = 'Date;Amount;Debit/Credit\n13/12/2025;-100,00;Debit\n14/12/2025;5,00;Other\n'
    expect(() => guess(csv)).toThrow(
      parseError(
        'Expected debit or credit in column 3, which says whether an amount goes in or out, on line 3'
      )
    )
    // Only D and C, which elsewhere could be a code of something else
    let letters = 'Date;Amount;D/C\n13/12/2025;100,00;D\n14/12/2025;5,00;D\n'
    expect(() => guess(letters)).toThrow(
      parseError(
        'Expected the sign of the amount to agree with column 3, which says whether it goes in or out, on line 2'
      )
    )
  })

  it('reads columns of money in and out that agree with the directions', () => {
    let csv = 'Date;Debit;Credit;Type\n13/12/2025;100,00;;Debit\n14/12/2025;;5,00;Credit\n'
    expect(guess(csv).options.columns.amount).toEqual({ credit: 'Credit', debit: 'Debit' })
  })

  it('reads amounts whose signs agree with the column that says which way they went', () => {
    let csv = 'Datum;Bedrag;Debet/Credit\n13/12/2025;-100,00;Debet\n14/12/2025;5,00;Credit\n'
    expect(guess(csv).options.columns.amount).toBe('Bedrag')
    // Only money in, so the column only says the same again
    expect(guess(csv.replace('-100,00;Debet', '100,00;Credit')).options.columns.amount).toBe(
      'Bedrag'
    )
    // A reference of only C or only D isn't a direction
    let reference = 'Datum;Bedrag;Ref\n13/12/2025;100,00;D\n14/12/2025;5,00;D\n'
    expect(guess(reference).options.columns.amount).toBe('Bedrag')
  })

  it('returns a guess of its own each time', () => {
    let csv = 'Datum;Bedrag\n01/02/2026;1,00\n'
    guess(csv).options.date.order = 'MDY'

    expect(guess(csv).options.date).toEqual({ order: 'DMY', separator: '/' })
  })

  it('reads a file with thousands of columns in linear time', () => {
    // A file of 2 rows, 40,000 columns of text, took 6.5 s
    let wide = (columns: number) => {
      let text = (value: (i: number) => string) =>
        Array.from({ length: columns }, (_, i) => value(i)).join(';')
      return `Datum;Bedrag;${text((i) => `c${i}`)}\n24/12/2026;1,00;${text(() => 'x')}\n`
    }

    expect(guess(wide(10_000)).options.columns).toMatchObject({
      booking_date: 'Datum',
      amount: 'Bedrag',
    })
    expect(growth(wide, guess, 2_500)).toBeLessThan(10)
  })

  it('parses a file with many columns of one role in linear time', () => {
    // 130,000 address columns ran out of stack, and 8,000 took 855 ms
    let wide = (columns: number) => {
      let names = Array.from({ length: columns }, (_, i) => `Adres${i}`)
      return `Datum;Bedrag;${names.join(';')}\n24/12/2026;1,00;${names.map(() => 'x').join(';')}\n`
    }
    let read = (text: string) => parse(text, guess(text).options)

    expect(read(wide(130_000)).transactions).toHaveLength(1)
    expect(growth(wide, read, 2_000)).toBeLessThan(10)
  })

  it('finds the credit and debit columns among thousands of amounts in linear time', () => {
    // 6,000 columns of amounts took 5.2 s, comparing every pair of them
    let wide = (columns: number) => {
      let names = Array.from({ length: columns }, (_, i) => `c${i}`)
      let amounts = Array.from({ length: columns }, (_, i) => `${i},50`)
      return `Datum;${names.join(';')};X;Y\n24/12/2026;${amounts.join(';')};1,00;\n25/12/2026;${amounts.join(';')};;2,00\n`
    }

    expect(guess(wide(6_000)).options.columns.amount).toEqual({ credit: 'Y', debit: 'X' })
    expect(growth(wide, guess, 1_500)).toBeLessThan(10)
  })

  it('passes over thousands of columns of money out without money in, in linear time', () => {
    // Every column had one that fills the other rows, but with minuses as well, and each one
    // searched all of those again: 8,000 columns took 3 s
    let wide = (columns: number) => {
      let names = Array.from({ length: columns }, (_, i) => `c${i}`)
      // Even columns fill the first two rows, odd columns the third
      let row = (n: number) =>
        Array.from({ length: columns }, (_, i) => ((i % 2 === 0) === n < 2 ? '-1,00' : '')).join(
          ';'
        )
      return `Datum;${names.join(';')};X;Y\n24/12/2026;${row(0)};1,00;\n25/12/2026;${row(1)};;2,00\n26/12/2026;${row(2)};;3,00\n`
    }

    expect(guess(wide(6_000)).options.columns.amount).toEqual({ credit: 'Y', debit: 'X' })
    expect(growth(wide, guess, 1_500)).toBeLessThan(10)
  })

  it('says which settings no value settled', () => {
    let csv = 'Datum;Bedrag\n01/02/2026;-12\n03/04/2026;1.500\n'

    expect(guess(csv)).toMatchObject({
      options: { decimal: ',', date: { order: 'DMY', separator: '/' } },
      assumed: ['date', 'decimal'],
    })
  })

  it.each([
    [
      'Datum;Bedrag\n01/02/2026;1\n'.replaceAll(';', ''),
      'Expected a CSV file with at least two columns',
    ],
    // Rows without a header can only be read from the first line
    [
      'Van 01/01/2026 tot 31/01/2026\n01/02/2026;1,00\n02/02/2026;2,00\n',
      'Expected a header with column names on line 2',
    ],
    [
      'Wanneer;Wat\nmorgen;koffie\n',
      'Expected a column with dates in the header on line 1, which has 2 columns',
    ],
    [
      'Datum;Wat\n01/02/2026;koffie\n',
      'Expected a column with amounts in the header on line 1, which has 2 columns',
    ],
    [
      'Datum van de verrichting zoals de bank ze boekte;Valutadatum;Bedrag\n13/01/2026;2026-01-14;1\n',
      'Expected the columns "Datum van de verrichting zoals de bank z…" and "Valutadatum" to have dates in the same format',
    ],
    // The header is a guess, so a row of payments without one isn't quoted
    [
      '20261224;12,50;Jan Peeters\n20261225;-3,00;Piet Janssens\n',
      'Expected a column with dates in the header on line 1, which has 3 columns',
    ],
  ])('throws on %j', (csv, message) => {
    expect(() => guess(csv)).toThrow(parseError(message))
  })
})

describe('guess with what the app knows', () => {
  it('leaves out the lines to skip, such as a total without a direction', () => {
    let csv = [
      'Datum;Van;Naar;Bedrag;Af/Bij;Omschrijving',
      '13/01/2026;BE1;BE2;12,50;Af;Koffie',
      '14/01/2026;BE1;BE2;100,00;Bij;Loon',
      '15/01/2026;BE1;BE2;1.024,95;Af;Huur',
      '16/01/2026;BE1;BE2;0,00;Bij;Nul',
      '17/01/2026;BE1;BE2;5,00;Af;Thee',
      'Totaal;;;1.137,45;;',
    ].join('\n')
    // The total has no direction, so the column of directions doesn't fill every row
    expect(() => guess(csv)).toThrow(ParseError)

    let { options } = guess(csv, { skip: [7] })

    expect(options).toMatchObject({
      skip: [7],
      columns: {
        booking_date: 'Datum',
        amount: { value: 'Bedrag', indicator: { column: 'Af/Bij', credit: 'Bij', debit: 'Af' } },
      },
    })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([
      -12500, 100000, -1024950, 0, -5000,
    ])
  })

  it('reads as many rows after a line it skips as without it', () => {
    let rows = [...Array(198).fill('13/01/2026;1,00;C'), '14/01/2026;2,00;D']
    let csv = ['Date;Amount;D/C', 'Total;0;', ...rows].join('\n')
    // The 200th row after the header is the only debit, which a guess of only credits misses
    let without = ['Date;Amount;D/C', ...rows].join('\n')

    let { options } = guess(csv, { skip: [2] })

    expect(parse(csv, options).transactions.at(-1)?.amount).toBe(-2000)
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual(
      parse(without, guess(without).options).transactions.map((row) => row.amount)
    )
  })

  it.each([
    // The 200th row it reads, with the header, starts on line 200 and ends on line 201
    ['in the last row it reads', '\n13/01/2026;2,00;"Eerste regel\nTweede regel"'],
    ['past the end, after as many rows as it reads', '\n13/01/2026;2,00;Thee'],
  ])('throws on a line to skip %s', (_, end) => {
    let csv = ['Datum;Bedrag;Omschrijving', ...Array(198).fill('13/01/2026;1,00;Koffie')].join('\n')
    expect(() => guess(`${csv}${end}`, { skip: [201] })).toThrow(
      parseError('Expected a row below the header that starts on line 201 to skip')
    )
  })

  it('splits the file by the header it is given, not by the lines above it', () => {
    let csv =
      'Account,Period,Name,Address,City,Country,Bank\nDate;Amount\n13/01/2026;-1,50\n14/01/2026;2,00\n'

    let { options } = guess(csv, { header: 2 })

    expect(options).toMatchObject({ delimiter: ';', header: 2 })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-1500, 2000])
  })

  it.each([
    ['above the header', 'Rekening\nDatum;Bedrag\n13/01/2026;-1,00\n', 1],
    ['of the header', 'Rekening\nDatum;Bedrag\n13/01/2026;-1,00\n', 2],
    ['in a quoted field', 'Rekening\nDatum;Bedrag;Info\n13/01/2026;-1,00;"Koffie\nmet melk"\n', 4],
    ['past the end', 'Rekening\nDatum;Bedrag\n13/01/2026;-1,00\n', 9],
  ])('throws on a line to skip %s, as parse does', (_, csv, line) => {
    let message = `Expected a row below the header that starts on line ${line} to skip`
    // With the header named, the mistake is the lines, not the guess
    expect(() =>
      parse(csv, {
        ...options,
        header: 2,
        skip: [line],
        columns: { booking_date: 'Datum', amount: 'Bedrag' },
      })
    ).toThrow(parseError(message))
    expect(() => guess(csv, { header: 2, skip: [line] })).toThrow(parseError(message))
  })

  it('splits the file by the delimiter it is given', () => {
    // More semicolons than commas, in the note, so the semicolon splits the most fields
    let csv = 'Date,Amount,Note\n13/01/2026,-1.50,a;b;c;d;e\n14/01/2026,2.00,f;g;h;i;j\n'
    expect(() => guess(csv)).toThrow(ParseError)

    let { options } = guess(csv, { delimiter: ',' })

    expect(options).toMatchObject({
      delimiter: ',',
      columns: { booking_date: 'Date', amount: 'Amount' },
    })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-1500, 2000])
  })

  it('throws on a file the delimiter it is given does not split', () => {
    expect(() => guess('Datum;Bedrag\n13/01/2026;-1\n', { delimiter: ',' })).toThrow(
      parseError('Expected a CSV file with at least two columns')
    )
  })

  it('reads the header on the line it is given', () => {
    // A line above the table with as many fields, which would be the header otherwise
    let csv = 'Rekening;BE68539007547034\nDatum;Bedrag\n13/01/2026;-1,00\n14/01/2026;2,50\n'
    expect(() => guess(csv)).toThrow(ParseError)

    let { options } = guess(csv, { header: 2 })

    expect(options).toMatchObject({
      header: 2,
      columns: { booking_date: 'Datum', amount: 'Bedrag' },
    })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-1000, 2500])
  })

  it('takes the header it is given as the header, even with a name written like a date', () => {
    let csv = '01/01/2026;Bedrag\n13/01/2026;-1,00\n'

    let { options } = guess(csv, { header: 1 })

    expect(options).toMatchObject({
      header: 1,
      columns: { booking_date: '01/01/2026', amount: 'Bedrag' },
    })
    expect(parse(csv, options).transactions[0]).toMatchObject({ line: 2, amount: -1000 })
  })

  it('throws on a header line it is given that starts no row', () => {
    expect(() => guess('Datum;Bedrag\n13/01/2026;-1,00\n', { header: 5 })).toThrow(
      parseError('Expected a row that starts on line 5 as the header')
    )
  })

  it.each([
    [{ header: 0 }, "Expected the header's line to be a whole number from 1, got 0"],
    [{ skip: [1.5] }, 'Expected a line to skip to be a whole number from 1, got 1.5'],
  ])('throws a plain Error on %j, as that is the caller’s mistake', (given, message) => {
    let csv = 'Datum;Bedrag\n13/01/2026;-1,00\n'
    expect(() => guess(csv, given)).toThrow(message)
    expect(() => guess(csv, given)).not.toThrow(ParseError)
  })
})

describe('guessRows', () => {
  // As a sheet gives them: a line of its own above the table, and no row for an empty one
  let rows = [
    { line: 1, cells: ['Rekening BE68539007547034', ''] },
    { line: 3, cells: ['Datum', 'Omschrijving', 'Bedrag'] },
    { line: 4, cells: ['2026-01-13', 'Koffie', '-1.5'] },
    { line: 6, cells: ['2026-01-14', 'Loon', '2000'] },
  ]

  it('guesses the columns of rows that are already split, which parseRows reads', () => {
    let { options } = guessRows(rows)

    expect(options).toEqual({
      header: 3,
      decimal: '.',
      date: { order: 'YMD', separator: '-' },
      columns: { booking_date: 'Datum', amount: 'Bedrag', description: 'Omschrijving' },
    })
    expect(parseRows(rows, options).transactions.map(({ line, amount }) => [line, amount])).toEqual(
      [
        [4, -1500],
        [6, 2000000],
      ]
    )
  })

  it('gives the header of rows whose columns it cannot guess', () => {
    let unnamed = rows.map((row) => (row.line === 3 ? { ...row, cells: ['Datum', '', ''] } : row))
    expect(() => guessRows(unnamed)).toThrow(ParseError)

    expect(guessRowsLayout(unnamed)).toEqual({ header: 3 })
  })

  it('throws on a line to skip without a row, as a sheet has no row for an empty line', () => {
    expect(() => guessRows(rows, { skip: [5] })).toThrow(
      parseError('Expected a row below the header that starts on line 5 to skip')
    )
  })

  it('finds the header of two columns below a title, as a sheet writes one above its table', () => {
    let titled = [
      { line: 1, cells: ['Account BE68539007547034', ''] },
      { line: 2, cells: ['Date', 'Amount'] },
      { line: 3, cells: ['2026-01-13', '-1.5'] },
    ]

    expect(guessRowsLayout(titled)).toEqual({ header: 2 })
    expect(parseRows(titled, guessRows(titled).options).transactions[0].amount).toBe(-1500)
  })

  it('throws on rows with fewer than two columns', () => {
    expect(() => guessRows([{ line: 1, cells: ['Datum'] }])).toThrow(
      parseError('Expected rows with at least two columns')
    )
  })
})

describe('guessLayout', () => {
  it('splits a file whose columns guess cannot find', () => {
    // The amount has no name, so the user maps it by its position
    let csv = 'Datum,,Omschrijving\n13/01/2026,-1.50,Koffie\n14/01/2026,2.00,Thee\n'
    expect(() => guess(csv)).toThrow(
      parseError('Expected a column with amounts in the header on line 1, which has 3 columns')
    )

    let layout = guessLayout(csv)

    expect(layout).toEqual({ delimiter: ',', header: 1 })
    expect(readRows(csv, layout.delimiter)[1].cells).toEqual(['13/01/2026', '-1.50', 'Koffie'])
    let { transactions } = parse(csv, {
      ...layout,
      decimal: '.',
      date: { order: 'DMY', separator: '/' },
      columns: { booking_date: 'Datum', amount: 1, description: 'Omschrijving' },
    })
    expect(transactions.map((row) => row.amount)).toEqual([-1500, 2000])
  })

  it.each([
    [
      'a header below the lines above the table',
      'Rekening BE68539007547034\n\nDatum;Bedrag\n13/01/2026;-1,00\n',
      { delimiter: ';', header: 3 },
    ],
    ['no header', '13/01/2026\t-1.00\n14/01/2026\t2.00\n', { delimiter: '\t', header: null }],
  ])('gives the delimiter and the header of a file with %s', (_, csv, layout) => {
    expect(guessLayout(csv)).toEqual(layout)
  })

  it('takes what it is given', () => {
    // More semicolons than commas, in the note, so the semicolon splits the most fields
    let csv = 'Date,Amount,Note\n13/01/2026,-1.50,a;b;c;d;e\n14/01/2026,2.00,f;g;h;i;j\n'

    expect(guessLayout(csv).delimiter).toBe(';')
    expect(guessLayout(csv, { delimiter: ',' })).toEqual({ delimiter: ',', header: 1 })
    expect(guessLayout(csv, { delimiter: ',', header: null })).toEqual({
      delimiter: ',',
      header: null,
    })
  })
})

describe('toStatements', () => {
  let columns = {
    account: 'Rekening',
    booking_date: 'Datum',
    value_date: 'Valuta',
    amount: 'Bedrag',
    currency: 'Munt',
    counterparty_name: 'Naam',
    counterparty_account: 'Tegenrekening',
    counterparty_bic: 'BIC',
    counterparty_address: ['Straat', 'Gemeente'],
    communication: 'Bericht',
    structured_communication: 'OGM',
    bank_reference: 'Ref',
  }
  let header =
    'Rekening;Datum;Valuta;Bedrag;Munt;Naam;Tegenrekening;BIC;Straat;Gemeente;Bericht;OGM;Ref'

  it('maps each row to a transaction of its account', () => {
    let table = parse(
      [
        header,
        'BE68 5390 0754 7034;03/01/2026;02/01/2026;-1.120,00;EUR;Fluvius;BE71 0961 2345 6769;GKCCBEBB;Kerkstraat 1;1000 Brussel;;+++090/9337/55493+++;R1',
        'BE68 5390 0754 7034;04/01/2026;;12,50;EUR;;;;;;Factuur 12;;',
        '378-1568321-22;05/01/2026;;-3,00;EUR;Winkel;378-0000000-00;;;;+++090/9337/55493+++;;',
      ].join('\n'),
      { ...options, columns }
    )

    let statements = toStatements(table)

    expect(
      statements.map(({ account, transactions }) => ({ account, count: transactions.length }))
    ).toEqual([
      {
        account: {
          number: 'BE68 5390 0754 7034',
          iban: 'BE68539007547034',
          bic: null,
          currency: 'EUR',
        },
        count: 2,
      },
      { account: { number: '378-1568321-22', iban: null, bic: null, currency: 'EUR' }, count: 1 },
    ])
    expect(statements[0]).toMatchObject({
      sequence: null,
      created_at: null,
      opening_balance: null,
      closing_balance: null,
      source: table,
    })
    expect(statements[0].transactions[0]).toEqual({
      amount: -1120000,
      currency: 'EUR',
      status: 'booked',
      booking_date: '2026-01-03',
      value_date: '2026-01-02',
      bank_reference: 'R1',
      end_to_end_id: null,
      mandate_id: null,
      creditor_id: null,
      code: { iso: null, proprietary: null },
      purpose: null,
      category_purpose: null,
      return: null,
      instructed_amount: null,
      counterparty: {
        name: 'Fluvius',
        account: {
          number: 'BE71 0961 2345 6769',
          iban: 'BE71096123456769',
          bic: 'GKCCBEBB',
          currency: null,
        },
        address: { lines: ['Kerkstraat 1', '1000 Brussel'], country: null },
        ultimate: null,
      },
      communication: { type: 'structured', scheme: 'BE', reference: '090933755493' },
      additional_information: null,
      details: [],
      source: table.transactions[0],
    })
    expect(statements[0].transactions[1]).toMatchObject({
      counterparty: { name: null, account: null, address: null },
      communication: { type: 'unstructured', value: 'Factuur 12' },
    })
    // A structured communication in the column of the free one, as Belfius writes it
    expect(statements[1].transactions[0].communication).toEqual({
      type: 'structured',
      scheme: 'BE',
      reference: '090933755493',
    })
  })

  // KBC writes a card payment's terminal in `Omschrijving`, and no communication
  it("keeps the bank's description apart from the communication", () => {
    let table = parse(
      'Datum;Bedrag;Omschrijving;Vrije mededeling\n14/01/2026;-8,45;BETALING VIA BANCONTACT 14-01 BAKKERIJ;\n15/01/2026;-2,00;;Koffie\n',
      {
        ...options,
        columns: {
          booking_date: 'Datum',
          amount: 'Bedrag',
          description: 'Omschrijving',
          communication: 'Vrije mededeling',
        },
      }
    )

    expect(
      toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })[0].transactions.map(
        ({ communication, additional_information }) => ({ communication, additional_information })
      )
    ).toEqual([
      { communication: null, additional_information: 'BETALING VIA BANCONTACT 14-01 BAKKERIJ' },
      { communication: { type: 'unstructured', value: 'Koffie' }, additional_information: null },
    ])
  })

  it('reads a creditor reference, and a row without a communication', () => {
    let table = parse(
      'Datum;Bedrag;Bericht\n01/02/2026;1;RF18 5390 0754 7034\n02/02/2026;2;\n03/02/2026;3;RF19 5390 0754 7034\n',
      { ...options, columns: { booking_date: 'Datum', amount: 'Bedrag', communication: 'Bericht' } }
    )

    expect(
      toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })[0].transactions.map(
        (transaction) => transaction.communication
      )
    ).toEqual([
      { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
      null,
      // The check digits are wrong, so it's no creditor reference
      { type: 'unstructured', value: 'RF19 5390 0754 7034' },
    ])
  })

  it('reads a structured communication only where it can not be a free one by chance', () => {
    let table = parse(
      [
        'Datum;Bedrag;OGM;Bericht',
        // 12 digits that pass modulo 97 in the column for structured communications
        '01/02/2026;1;090933755493;',
        // No scheme reads it, so it's unknown, as CAMT and CODA map it
        '02/02/2026;2;+++090/9337/55494+++;',
        // In the free column, only written as a structured communication
        '03/02/2026;3;;090933755493',
        '04/02/2026;4;;***090/9337/55493***',
      ].join('\n'),
      {
        ...options,
        columns: {
          booking_date: 'Datum',
          amount: 'Bedrag',
          structured_communication: 'OGM',
          communication: 'Bericht',
        },
      }
    )

    expect(
      toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })[0].transactions.map(
        (transaction) => transaction.communication
      )
    ).toEqual([
      { type: 'structured', scheme: 'BE', reference: '090933755493' },
      { type: 'unknown', value: '+++090/9337/55494+++' },
      { type: 'unstructured', value: '090933755493' },
      { type: 'structured', scheme: 'BE', reference: '090933755493' },
    ])
  })

  it('makes one statement of an IBAN written with and without spaces', () => {
    let table = parse(
      'Rekening;Datum;Bedrag\nBE68 5390 0754 7034;01/02/2026;1\nBE68539007547034;02/02/2026;2\nKONTO-7;03/02/2026;3\n',
      { ...options, columns: { account: 'Rekening', booking_date: 'Datum', amount: 'Bedrag' } }
    )

    let statements = toStatements(table, { currency: 'EUR' })

    expect(
      statements.map((statement) => [
        statement.account,
        statement.transactions.map((transaction) => transaction.amount),
      ])
    ).toEqual([
      [
        { number: 'BE68 5390 0754 7034', iban: 'BE68539007547034', bic: null, currency: 'EUR' },
        [1000, 2000],
      ],
      [{ number: 'KONTO-7', iban: null, bic: null, currency: 'EUR' }, [3000]],
    ])
  })

  it('gives an account in several currencies no currency', () => {
    let table = parse(
      `${header}\nBE68539007547034;01/02/2026;;1;EUR;;;;;;;;\nBE68539007547034;01/02/2026;;1;USD;;;;;;;;\n`,
      {
        ...options,
        columns,
      }
    )

    let [statement] = toStatements(table)

    expect(statement.account.currency).toBeNull()
    expect(statement.transactions.map((transaction) => transaction.currency)).toEqual([
      'EUR',
      'USD',
    ])
  })

  it('takes the account and the currency from the options only when a row has none', () => {
    let table = parse(
      `${header}\nBE68539007547034;01/02/2026;;1;USD;;;;;;;;\n;01/02/2026;;1;;;;;;;;;\n`,
      {
        ...options,
        columns,
      }
    )

    let statements = toStatements(table, { account: 'BE71096123456769', currency: 'EUR' })

    expect(
      statements.map((statement) => [statement.account.number, statement.account.currency])
    ).toEqual([
      ['BE68539007547034', 'USD'],
      ['BE71096123456769', 'EUR'],
    ])
  })

  it.each([
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { currency: 'EUR' },
      'Expected an account number on line 2, in an account column or the account option',
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: 'BE68539007547034' },
      'Expected a currency on line 2, in a currency column or the currency option',
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: ' ', currency: 'EUR' },
      new Error('Expected an account number in the account option, got an empty one'),
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: 'BE68539007547034', currency: 'euro' },
      new Error('Expected an ISO 4217 currency code, got "euro" in the currency option'),
    ],
  ])('throws on %j with %j', (csv, statementOptions, error) => {
    let table = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: 'Bedrag', structured_communication: 'OGM' },
    })
    // A wrong option is the caller's mistake, not the file's
    expect(() => toStatements(table, statementOptions)).toThrow(
      typeof error === 'string' ? parseError(error) : error
    )
  })
})
