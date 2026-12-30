import { ParseError, type Statement } from '@robinmalfait/bank-statement-core'
import type { Table, Transaction } from '@robinmalfait/csv-parser'
import { matchesFilename } from '../../filename.ts'
import type { Balances, Preset } from '../../types.ts'

// The account's Belgian number, then the day and the time of the export
const FILENAME = '############_##_##_####_##_##.csv'

export const csv: Preset = {
  id: 'be/medirect/csv',
  bank: { name: 'MeDirect', country: 'BE', bic: ['MBWMBEBB'] },
  format: 'csv',
  match: {
    headers: [['Date', 'Value Date', 'From / To', 'Description', 'Amount', 'Balance']],
    filename: FILENAME,
  },
  options: {
    delimiter: ',',
    decimal: '.',
    date: { order: 'DMY', separator: '/' },
    columns: {
      booking_date: 'Date',
      value_date: 'Value Date',
      counterparty_name: 'From / To',
      description: 'Description',
      amount: 'Amount',
      balance: 'Balance',
    },
  },
  account,
  balances,
}

// The export has no account column, only its file name has the account, as a Belgian account number
// of 12 digits. An IBAN, because the shared accounts carry the electronic form.
function account(name: string) {
  if (!matchesFilename(FILENAME, name)) return null
  let number = name.slice(0, 12)

  // A Belgian account number ends in the remainder of its first 10 digits divided by 97, or 97 when
  // that remainder is 0
  let remainder = Number(number.slice(0, 10)) % 97
  if ((remainder === 0 ? 97 : remainder) !== Number(number.slice(10))) return null

  // ISO 13616: the check digits are 98 minus the remainder, divided by 97, of the account number
  // followed by the country code as digits (B = 11, E = 14) and `00`. In two steps, because 18 digits
  // don't fit in a `number`.
  let check = 98 - (((Number(number) % 97) * 1_000_000 + 111400) % 97)
  return `BE${`${check}`.padStart(2, '0')}${number}`
}

function balances(_: Table, statements: Statement<Table, Transaction>[]): Balances[] {
  return statements.map(statementBalances)
}

// Every row has the account's balance after it, and the newest row comes first, so each row's
// balance is the balance of the row below it plus its own amount. The opening balance is the one
// before the oldest row, the closing balance the one after the newest. The oldest row's amount is
// what gives the opening balance, so nothing checks it, and `read` doesn't verify the export.
function statementBalances({ account, transactions }: Statement<Table, Transaction>) {
  // The rows of an account in several currencies can't add up
  let currency = account.currency
  if (currency === null) throw new ParseError('Expected the rows in one currency', null)

  let after: number[] = []
  for (let { source } of transactions) {
    if (source.balance === null) {
      throw new ParseError(`Expected a balance on line ${source.line}`, {
        type: 'line',
        line: source.line,
      })
    }
    after.push(source.balance)
  }

  for (let i = 0; i < transactions.length - 1; i++) {
    let newer = transactions[i].source
    let older = transactions[i + 1].source
    // ISO dates compare as strings
    if (older.booking_date > newer.booking_date) {
      throw new ParseError(
        `Expected the date of line ${newer.line} or earlier, on line ${older.line}`,
        {
          type: 'line',
          line: older.line,
        }
      )
    }
    if (after[i + 1] + newer.amount !== after[i]) {
      throw new ParseError(
        `Expected the balance of line ${older.line} plus the amount, on line ${newer.line}`,
        { type: 'line', line: newer.line }
      )
    }
  }

  let newest = transactions[0].source
  let oldest = transactions[transactions.length - 1].source
  let opening = after[after.length - 1] - oldest.amount
  if (!Number.isSafeInteger(opening)) {
    throw new ParseError(`Expected a smaller balance before the amount, on line ${oldest.line}`, {
      type: 'line',
      line: oldest.line,
    })
  }
  return {
    opening: { amount: opening, currency, date: oldest.booking_date },
    closing: { amount: after[0], currency, date: newest.booking_date },
  }
}
