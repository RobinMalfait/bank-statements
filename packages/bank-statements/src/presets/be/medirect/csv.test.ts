import { ParseError } from '@robinmalfait/bank-statement-core'
import { parseError } from '@robinmalfait/bank-statement-core/testing'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { read } from '../../../read.ts'

let name = '876123456782_15_01_2026_09_30.csv'
let file = readFileSync(new URL(`./samples/${name}`, import.meta.url))

it('reads an export, with the account from its file name and the balances from its rows', () => {
  let detection = read(file, { name, currency: 'EUR' })

  expect(detection).toMatchObject({
    format: 'csv',
    preset: { id: 'be/medirect/csv' },
    // The oldest row's amount gives the opening balance, so nothing checks it
    confidence: 'likely',
  })
  let [statement] = detection.statements!
  expect(statement.account).toEqual({
    number: 'BE25876123456782',
    iban: 'BE25876123456782',
    bic: null,
    currency: 'EUR',
  })
  expect(statement.opening_balance).toEqual({ amount: 250000, currency: 'EUR', date: '2026-01-05' })
  expect(statement.closing_balance).toEqual({ amount: 0, currency: 'EUR', date: '2026-01-14' })
  expect(
    statement.transactions.map(
      ({ booking_date, value_date, amount, counterparty, additional_information }) => ({
        booking_date,
        value_date,
        amount,
        counterparty: counterparty.name,
        description: additional_information,
      })
    )
  ).toEqual([
    {
      booking_date: '2026-01-14',
      value_date: '2026-01-14',
      amount: -535490,
      counterparty: null,
      description: 'BUY/GS_EXAMPLE EURO BOND UCITS ETF DIST',
    },
    {
      booking_date: '2026-01-12',
      value_date: '2026-01-12',
      amount: 20050,
      counterparty: 'PEETERS BART',
      description: 'PEETERS BART /',
    },
    {
      booking_date: '2026-01-07',
      value_date: '2026-01-08',
      amount: -1234560,
      counterparty: null,
      description: 'BUY/GS_EXAMPLE GLOBAL EQUITY UCITS ETF ACC',
    },
    {
      booking_date: '2026-01-05',
      value_date: '2026-01-05',
      amount: 1500000,
      counterparty: 'JANSSENS AN',
      description: 'JANSSENS AN /',
    },
  ])
})

it('needs the account when the file name has none', () => {
  // 876123456783 fails the check of a Belgian account number
  for (let other of [undefined, 'export.csv', '876123456783_15_01_2026_09_30.csv']) {
    expect(read(file, { name: other, currency: 'EUR' })).toMatchObject({
      preset: { id: 'be/medirect/csv' },
      statements: null,
      needs: ['account'],
    })
  }
})

it('throws on an amount that is not the difference between its balance and the one below it', () => {
  let broken = file.toString('utf-8').replace(',20.05,535.49', ',20.06,535.49')

  expect(() => read(broken, { name, currency: 'EUR' })).toThrow(
    new ParseError('Expected the balance of line 4 plus the amount, on line 3', {
      type: 'line',
      line: 3,
    })
  )
})

it('throws on a row dated after the row above it', () => {
  let broken = file.toString('utf-8').replace('07/01/2026,08/01/2026', '13/01/2026,13/01/2026')

  expect(() => read(broken, { name, currency: 'EUR' })).toThrow(
    new ParseError('Expected the date of line 3 or earlier, on line 4', { type: 'line', line: 4 })
  )
})

it('throws on a balance before the oldest row that is too large to be exact', () => {
  let text = [
    'Date,Value Date,From / To,Description,Amount,Balance',
    '05/01/2026,05/01/2026,,BUY/GS_EXAMPLE FUND,-9000000000000.00,9000000000000.00',
  ].join('\n')

  expect(() => read(text, { name, currency: 'EUR' })).toThrow(
    new ParseError('Expected a smaller balance before the amount, on line 2', {
      type: 'line',
      line: 2,
    })
  )
})

it('takes the account option over the file name', () => {
  let detection = read(file, { name, account: 'BE68539007547034', currency: 'EUR' })

  expect(detection.statements![0].account.iban).toBe('BE68539007547034')
})

it('needs the currency, which the export has no column for', () => {
  expect(read(file, { name })).toMatchObject({ statements: null, needs: ['currency'] })
})

it('throws on a row without a balance', () => {
  let broken = file.toString('utf-8').replace(',20.05,535.49', ',20.05,')

  expect(() => read(broken, { name, currency: 'EUR' })).toThrow(
    parseError('Expected a balance on line 3')
  )
})
