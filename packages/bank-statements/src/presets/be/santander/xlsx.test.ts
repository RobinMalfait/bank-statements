import { expect, it } from 'vitest'
import { read } from '../../../read.ts'
import { writeXlsx, type Cell } from '../../../testing.ts'

let text = (value: string): Cell => ({ t: 's', value })
// Style 1 of the export, the built-in date format 14
let day = (serial: number): Cell => ({ value: `${serial}`, s: 1 })
let amount = (value: string): Cell => ({ value })

// Made up, in the layout of a real export: one sheet named after the account, the header on the
// first row, the dates as numbers with a date format, the amounts as plain numbers, and a space for
// a counterparty without a name
let account = text('BE43 0689 9999 9501')
let export_ = writeXlsx({
  sheets: [
    {
      name: 'BE43068999999501',
      rows: [
        [
          'SPAARREKENING',
          'BOEKHOUDKUNDIGE DATUM',
          'VALUTADATUM',
          'BESCHRIJVING',
          'BEDRAG',
          'TEGENPARTIJ',
          'REKENINGNUMMER',
          'COMMUNICATIE',
          'REFERENTIE',
        ].map(text),
        [
          account,
          day(46300),
          day(46301),
          text('Inkomende overschrijving'),
          amount('2500'),
          text(' '),
          text('BE68 5390 0754 7034'),
          text(''),
          text('A1B23C4567D8901'),
        ],
        [
          account,
          day(46270),
          day(46270),
          text('Uitgaande overschrijving'),
          amount('-399.99'),
          text('Jan Peeters'),
          text('BE71 0961 2345 6769'),
          text('Vakantie'),
          text('A1B23C4567D8902'),
        ],
      ],
    },
  ],
  styles: [0, 14],
})

it('reads an export of a savings account, in euro', () => {
  let detection = read(export_, { name: 'santander_spaar.xlsx' })
  expect(detection).toMatchObject({ format: 'xlsx', confidence: 'likely', needs: [] })
  expect(detection.preset?.id).toBe('be/santander/xlsx')

  let [statement, ...others] = detection.statements!
  expect(others).toEqual([])
  expect(statement.account).toEqual({
    number: 'BE43 0689 9999 9501',
    iban: 'BE43068999999501',
    bic: null,
    currency: 'EUR',
  })
  expect(
    statement.transactions.map((transaction) => ({
      amount: transaction.amount,
      currency: transaction.currency,
      booking_date: transaction.booking_date,
      value_date: transaction.value_date,
      bank_reference: transaction.bank_reference,
      counterparty: [transaction.counterparty.name, transaction.counterparty.account?.iban ?? null],
      communication: transaction.communication,
      additional_information: transaction.additional_information,
    }))
  ).toEqual([
    {
      amount: 2500000,
      currency: 'EUR',
      booking_date: '2026-10-05',
      value_date: '2026-10-06',
      bank_reference: 'A1B23C4567D8901',
      counterparty: [null, 'BE68539007547034'],
      communication: null,
      additional_information: 'Inkomende overschrijving',
    },
    {
      amount: -399990,
      currency: 'EUR',
      booking_date: '2026-09-05',
      value_date: '2026-09-05',
      bank_reference: 'A1B23C4567D8902',
      counterparty: ['Jan Peeters', 'BE71096123456769'],
      communication: { type: 'unstructured', value: 'Vakantie' },
      additional_information: 'Uitgaande overschrijving',
    },
  ])
})

it('takes the currency option over euro', () => {
  let detection = read(export_, { currency: 'USD' })
  expect(detection.statements![0].account.currency).toBe('USD')
})
