import type { Balance, Statement } from '@robinmalfait/bank-statement-core'
import type { Options, RowOptions, Table, Transaction } from '@robinmalfait/csv-parser'
import type { Message } from '@robinmalfait/mt940-parser'

// How one bank uses a format, as data, so detection can score every preset against a file
export type Preset = {
  id: string
  bank: { name: string; country: string; bic: string[] }
  format: 'csv'
  match: {
    // The header row, once per language the bank exports in
    headers: string[][]
    // `#` is any digit, see `matchesFilename`
    filename?: string
  }
  options: Options
  // For a bank that writes the account only in the file name, as MeDirect does. `null` when the name
  // isn't one of its exports.
  account?(name: string): string | null
  // For a bank that writes the account's balance: above the header, as Belfius does, or on every
  // row, as MeDirect does. The balances of each statement, in their order, `null` when the file
  // doesn't have them. Throws when they don't fit the rows.
  balances?(table: Table, statements: Statement<Table, Transaction>[]): Balances[]
}

export type Balances = { opening: Balance | null; closing: Balance | null }

// How one bank lays out the sheet of its spreadsheet export, as data, the way a CSV preset does: the
// rows of each sheet with one of its headers are read with `parseRows` of `@robinmalfait/csv-parser`
export type XlsxPreset = {
  id: string
  bank: { name: string; country: string; bic: string[] }
  format: 'xlsx'
  match: {
    // The header row, once per language the bank exports in
    headers: string[][]
    // `#` is any digit, see `matchesFilename`
    filename?: string
  }
  options: RowOptions
  // For an export without a currency column of a bank whose accounts all have one currency
  currency?: string
}

// How one bank differs from the MT940 specification, as code: its `parse` and `toStatements` wrap
// those of `@robinmalfait/mt940-parser`. Detection picks it by the sender's BIC in front of the
// first message.
export type MT940Preset<Parsed extends Message[] = Message[]> = {
  id: string
  bank: { name: string; bic: string[] }
  format: 'mt940'
  parse(text: string): Parsed
  toStatements(parsed: Parsed): Statement<Parsed[number], Parsed[number]['transactions'][number]>[]
}
