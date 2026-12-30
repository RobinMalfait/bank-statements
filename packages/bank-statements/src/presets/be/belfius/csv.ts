import {
  parseDate,
  parseDecimalAmount,
  ParseError,
  quote,
  type Balance,
  type Statement,
} from '@robinmalfait/bank-statement-core'
import type { Table, Transaction } from '@robinmalfait/csv-parser'
import { isCurrency, isDigit } from '../../read.ts'
import type { Balances, Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/belfius/csv',
  bank: { name: 'Belfius', country: 'BE', bic: ['GKCCBEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Rekening',
        'Boekingsdatum',
        'Rekeninguittrekselnummer',
        'Transactienummer',
        'Rekening tegenpartij',
        'Naam tegenpartij bevat',
        'Straat en nummer',
        'Postcode en gemeente',
        'Transactie',
        'Valutadatum',
        'Bedrag',
        'Devies',
        'BIC',
        'Landcode',
        'Mededelingen',
      ],
    ],
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '/' },
    columns: {
      account: 'Rekening',
      booking_date: 'Boekingsdatum',
      statement: 'Rekeninguittrekselnummer',
      bank_reference: 'Transactienummer',
      counterparty_account: 'Rekening tegenpartij',
      counterparty_name: 'Naam tegenpartij bevat',
      counterparty_address: ['Straat en nummer', 'Postcode en gemeente'],
      description: 'Transactie',
      value_date: 'Valutadatum',
      amount: 'Bedrag',
      currency: 'Devies',
      counterparty_bic: 'BIC',
      communication: 'Mededelingen',
    },
  },
  balances,
}

const AMOUNT = 'Laatste saldo'
const DATE = 'Datum/uur van het laatste saldo'

// The balance at the time of the export, in the filters above the header:
//
// Laatste saldo;1.234,56 EUR
// Datum/uur van het laatste saldo;31/01/2026 10:00
//
// Its time stays in `preamble`, as a balance has only a date.
function closingBalance(table: Table): Balance | null {
  let amount = valueOf(table, AMOUNT)
  let date = valueOf(table, DATE)
  if (amount === '' && date === '') return null
  return { ...readAmount(amount), date: readDate(date) }
}

function valueOf({ preamble }: Table, name: string) {
  let line = preamble.find((cells) => cells[0]?.trim() === name)
  return line?.[1]?.trim() ?? ''
}

// `1.234,56 EUR`
function readAmount(value: string) {
  let space = value.lastIndexOf(' ')
  let currency = value.slice(space + 1)
  if (space === -1 || !isCurrency(currency)) fail(AMOUNT, 'an amount and a currency', value)
  try {
    return { amount: parseDecimalAmount(value.slice(0, space), { decimal: ',' }), currency }
  } catch (error) {
    if (!(error instanceof ParseError)) throw error
    fail(AMOUNT, 'an amount and a currency', value)
  }
}

// `31/01/2026 10:00`
function readDate(value: string) {
  let space = value.indexOf(' ')
  if (space === -1 || !isTime(value.slice(space + 1))) fail(DATE, 'a date and a time', value)
  try {
    return parseDate(value.slice(0, space), csv.options.date)
  } catch (error) {
    if (!(error instanceof ParseError)) throw error
    fail(DATE, 'a date and a time', value)
  }
}

const COLON = 0x3a

// `10:00`, without seconds
function isTime(value: string) {
  if (value.length !== 5) return false
  for (let i = 0; i < value.length; i++) {
    let char = value.charCodeAt(i)
    if (i === 2 ? char !== COLON : !isDigit(char)) return false
  }
  return Number(value.slice(0, 2)) <= 23 && Number(value.slice(3)) <= 59
}

// Nothing in the table says which line the filters are on, so the error names the line instead
function fail(name: string, expected: string, value: string): never {
  throw new ParseError(
    `Expected ${expected} after "${name}" above the header, got ${quote(value)}`,
    null
  )
}

// The file doesn't say which account the balance above the header belongs to. It's read even
// without rows, so a broken one throws in an export of only a header too.
function balances(table: Table, statements: Statement<Table, Transaction>[]): Balances[] {
  let closing = closingBalance(table)
  if (closing === null || statements.length === 0) {
    return statements.map(() => ({ opening: null, closing: null }))
  }
  if (statements.length > 1) {
    throw new ParseError(
      `Expected one account with the balance above the header, got ${statements.length}`,
      null
    )
  }
  if (statements[0].account.currency !== closing.currency) {
    throw new ParseError(
      `Expected the balance above the header in the currency of the rows, got ${closing.currency}`,
      null
    )
  }
  return [{ opening: null, closing }]
}
