import { expect, it } from 'vitest'
import { read } from '../../../read.ts'
import { writeXlsx, type Cell } from '../../../testing.ts'

let text = (value: string): Cell => ({ t: 's', value })
// Styles 1 and 2 of the export: `#,##0.00` for the amounts and `dd-mm-yyyy` for the dates
let amount = (value: string): Cell => ({ value, s: 1 })
let day = (serial: number): Cell => ({ value: `${serial}`, s: 2 })

let header = [
  'Rekening',
  'Boekdatum',
  'Valutadatum',
  'Referentie',
  'Beschrijving',
  'Bedrag',
  'Munt',
  'Verrichtingsdatum',
  'Rekening tegenpartij',
  'Naam tegenpartij',
  'Mededeling',
].map(text)

// Made up, in the layout of a real export: one sheet, the header on the first row, the dates and
// amounts as numbers with a format, and no cell for a counterparty without an account. Excel stores
// some amounts as the nearest double, such as -12.34 as -12.340000000000003.
let account = text('BE62 5100 0754 7061')
let export_ = writeXlsx({
  sheets: [
    {
      name: 'Verrichtingen',
      rows: [
        header,
        [
          account,
          day(46385),
          day(46385),
          text('R1Q01ZZ00A0000AA'),
          text('Betaling Bancontact'),
          amount('-48.17'),
          text('EUR'),
          day(46385),
          null,
          text('BAKKERIJ JANSSENS      GENT'),
          text('BAKKERIJ JANSSENS GENT 28-12-2026'),
        ],
        [
          account,
          day(46384),
          day(46384),
          text('R1Q02ZZ00B0000BB'),
          text('SEPA-domiciliëring'),
          amount('-12.340000000000003'),
          text('EUR'),
          day(46384),
          text('BE71 0961 2345 6769'),
          text('Nutsbedrijf NV'),
          text('+++123/4567/89002+++'),
        ],
        [
          account,
          day(46380),
          day(46381),
          text('R1Q03ZZ00C0000CC'),
          text('Inkomende overschrijving'),
          amount('1250'),
          text('EUR'),
          day(46380),
          text('BE68 5390 0754 7034'),
          text('Jan Peeters'),
          text(''),
        ],
        [
          account,
          day(46380),
          day(46380),
          text('R1Q04ZZ00D0000DD'),
          text('Mastercard Debit betaling'),
          amount('-4.5'),
          text('EUR'),
          day(46379),
          text('NL91ABNA0417164300'),
          text('Winkel De Hoek'),
          text('Winkel De Hoek|.|23-12-2026|.|14:05|.| BE|.|'),
        ],
      ],
    },
  ],
  formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
  styles: [0, 4, 164],
})

it('reads an export of the current or the savings account', () => {
  let detection = read(export_, { name: 'Argenta_zicht.xlsx' })
  expect(detection).toMatchObject({ format: 'xlsx', confidence: 'likely', needs: [] })
  if (detection.format !== 'xlsx') throw new Error('Expected an XLSX file')
  expect(detection.preset?.id).toBe('be/argenta/xlsx')

  let [statement, ...others] = detection.statements!
  expect(others).toEqual([])
  expect(statement.account).toEqual({
    number: 'BE62 5100 0754 7061',
    iban: 'BE62510007547061',
    bic: null,
    currency: 'EUR',
  })
  expect(
    statement.transactions.map((transaction) => ({
      amount: transaction.amount,
      booking_date: transaction.booking_date,
      value_date: transaction.value_date,
      bank_reference: transaction.bank_reference,
      counterparty: [transaction.counterparty.name, transaction.counterparty.account?.iban ?? null],
      communication: transaction.communication,
      additional_information: transaction.additional_information,
    }))
  ).toEqual([
    {
      amount: -48170,
      booking_date: '2026-12-29',
      value_date: '2026-12-29',
      bank_reference: 'R1Q01ZZ00A0000AA',
      counterparty: ['BAKKERIJ JANSSENS      GENT', null],
      communication: { type: 'unstructured', value: 'BAKKERIJ JANSSENS GENT 28-12-2026' },
      additional_information: 'Betaling Bancontact',
    },
    {
      amount: -12340,
      booking_date: '2026-12-28',
      value_date: '2026-12-28',
      bank_reference: 'R1Q02ZZ00B0000BB',
      counterparty: ['Nutsbedrijf NV', 'BE71096123456769'],
      communication: { type: 'structured', scheme: 'BE', reference: '123456789002' },
      additional_information: 'SEPA-domiciliëring',
    },
    {
      amount: 1250000,
      booking_date: '2026-12-24',
      value_date: '2026-12-25',
      bank_reference: 'R1Q03ZZ00C0000CC',
      counterparty: ['Jan Peeters', 'BE68539007547034'],
      communication: null,
      additional_information: 'Inkomende overschrijving',
    },
    {
      amount: -4500,
      booking_date: '2026-12-24',
      value_date: '2026-12-24',
      bank_reference: 'R1Q04ZZ00D0000DD',
      counterparty: ['Winkel De Hoek', 'NL91ABNA0417164300'],
      communication: {
        type: 'unstructured',
        value: 'Winkel De Hoek|.|23-12-2026|.|14:05|.| BE|.|',
      },
      additional_information: 'Mastercard Debit betaling',
    },
  ])

  // The date of the operation has no field of its own
  expect(statement.transactions[3].source.cells[7]).toBe('2026-12-23')
})

it('reads an export of a period without transactions as no statements', () => {
  let empty = writeXlsx({
    sheets: [{ name: 'Verrichtingen', rows: [header] }],
    formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
    styles: [0, 4, 164],
  })
  expect(read(empty).statements).toEqual([])
})

it('throws on an amount that isn’t a number, with its row and sheet', () => {
  let broken = writeXlsx({
    sheets: [
      {
        name: 'Verrichtingen',
        rows: [header, [account, day(46385), day(46385), text('X'), text('Y'), text('12,5 EUR')]],
      },
    ],
    formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
    styles: [0, 4, 164],
  })
  expect(() => read(broken)).toThrow(
    'Expected an amount, got "12,5 EUR" in column "Bedrag" on line 2 in sheet "Verrichtingen"'
  )
})
