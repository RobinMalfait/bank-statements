import {
  parseDate,
  parseDecimalAmount,
  type DateFormat,
  ParseError,
  quote,
} from '@robinmalfait/bank-statement-core'
import { checkLines, parseCurrency, RowReader, toText, type Row } from './read.ts'

export {
  guess,
  guessLayout,
  guessRows,
  guessRowsLayout,
  type Given,
  type Guess,
  type Layout,
  type RowGiven,
  type RowGuess,
  type RowLayout,
} from './guess.ts'
export { decode, readRows, type Row } from './read.ts'
export { toStatements, type StatementOptions } from './statements.ts'
// So an app can tell a broken file from a bug with `instanceof`, without depending on core itself
export { ParseError, type Location } from '@robinmalfait/bank-statement-core'

export type Delimiter = ';' | ',' | '\t' | '|'
export type DecimalMark = ',' | '.'
export type { DateFormat }

// A column by its name in the header, or by its position, counted from 0, for a header without a
// name for it or with the same name twice
export type Column = string | number

// The columns that hold each field. Columns that aren't given here are still in each transaction's
// `cells`.
export type Columns = {
  booking_date: Column
  // One signed amount, two columns of which each row fills one, as in `credit;debet`, or an amount
  // whose direction is in another column, as the values it has for each, as in `12,50;Af`
  amount: Column | { credit: Column; debit: Column } | { value: Column; indicator: Indicator }
  value_date?: Column
  currency?: Column
  // The account's balance as the bank writes it on each row
  balance?: Column
  account?: Column
  statement?: Column
  bank_reference?: Column
  counterparty_name?: Column
  counterparty_account?: Column
  counterparty_bic?: Column
  // One column per line, as in `Straat en nummer;Postcode en gemeente`
  counterparty_address?: Column[]
  description?: Column
  communication?: Column
  structured_communication?: Column
}

// The column that says which way an amount went, as the values it has for a credit and a debit.
// A file of only debits, or only credits, can give just that one: any other value throws.
export type Indicator =
  | { column: Column; credit: string; debit?: string }
  | { column: Column; credit?: string; debit: string }

export type Options = {
  delimiter: Delimiter
  decimal: DecimalMark
  date: DateFormat
  columns: Columns
  // The line the header starts on, counted from 1, or `null` for a file without one, which needs
  // every column by its position. Without it, the header is the first row with every name in
  // `columns`.
  header?: number | null
  // The lines of the rows to leave out, the line each starts on, such as a total that's no
  // transaction. Every one has to start a row below the header.
  skip?: number[]
}

export type Table = {
  // The lines above the header, such as the filters and the balance that Belfius writes there
  preamble: string[][]
  // Empty for a file without a header
  header: string[]
  transactions: Transaction[]
}

export type Transaction = {
  line: number
  account: string | null
  statement: string | null
  bank_reference: string | null
  booking_date: string
  value_date: string | null
  /** Whole number in thousandths, negative amounts are debits */
  amount: number
  currency: string | null
  balance: number | null
  counterparty: {
    name: string | null
    account: string | null
    bic: string | null
    address: string[] | null
  }
  description: string | null
  communication: string | null
  structured_communication: string | null
  // Every field of the row as it's written, in the order of `header`
  cells: string[]
}

// The options for rows that are already split, as a spreadsheet's are
export type RowOptions = Omit<Options, 'delimiter'>

export function parse(input: string | Uint8Array, options: Options): Table {
  return readTable(new RowReader(toText(input), options.delimiter), options)
}

// Reads rows that are already split, such as the rows of a sheet, as `parse` reads those of a CSV
// file. Each row's `line` is the line its errors name and `header` and `skip` refer to.
export function parseRows(rows: Row[], options: RowOptions): Table {
  let i = 0
  return readTable({ next: () => rows[i++] ?? null }, options)
}

type Rows = { next(): Row | null }

function readTable(reader: Rows, options: RowOptions): Table {
  let { columns } = options

  // Without the `header` option, the names find the header: the first row with all of them
  let names: string[] = []
  let add = (column: Column) => {
    if (typeof column === 'string') names.push(column)
    else if (!Number.isInteger(column) || column < 0) {
      throw new Error(`Expected a column's position to be a whole number from 0, got ${column}`)
    }
  }
  for (let value of Object.values(columns)) {
    // An optional column can be given as `undefined`, which `strict` allows
    if (value === undefined) continue
    if (typeof value === 'string' || typeof value === 'number') add(value)
    // Without spreading, which runs out of stack for a very wide file
    else if (Array.isArray(value)) for (let column of value) add(column)
    else if ('indicator' in value) {
      let { credit, debit, column } = value.indicator
      if (credit?.trim() === '' || debit?.trim() === '' || credit?.trim() === debit?.trim()) {
        throw new Error(
          `Expected a value for a credit, a debit or both, and two different ones, got ${JSON.stringify(credit)} and ${JSON.stringify(debit)}`
        )
      }
      add(value.value)
      add(column)
    } else {
      add(value.credit)
      add(value.debit)
    }
  }
  if (options.header === null && names.length > 0) {
    throw new Error(
      `Expected every column to be a position in a file without a header, got "${names[0]}"`
    )
  }
  checkLines(options)
  let skip = new Set(options.skip)

  let preamble: string[][] = []
  let headerRow =
    options.header === null
      ? null
      : // Without a name to find it by, the header is the first row
        findHeader(reader, names, options.header ?? (names.length === 0 ? 1 : undefined), preamble)
  let header = headerRow?.cells.map((cell) => cell.trim()) ?? []

  // A value that doesn't read only throws once every row is read, so a file that breaks as CSV
  // further down throws that error instead, as it did when every row was read first
  let failure: { error: unknown } | null = null
  // Every row has as many fields as the header, or without one, as the first row with a value
  let layout: { column: ColumnIndexes; width: number } | null = null
  if (headerRow !== null) {
    try {
      layout = {
        column: indexColumns(
          columns,
          header,
          header.length,
          `in the header on line ${headerRow.line}`,
          headerRow.line
        ),
        width: header.length,
      }
    } catch (error) {
      failure = { error }
    }
  }

  // A year of exports has a few hundred days on thousands of rows, so each day is parsed once
  let dates = new Map<string, string>()
  let transactions: Transaction[] = []
  let skipped = new Set<number>()
  for (let row = reader.next(); row !== null; row = reader.next()) {
    if (failure !== null) continue
    if (skip.has(row.line)) {
      skipped.add(row.line)
      continue
    }
    try {
      if (layout === null) {
        if (isBlank(row.cells)) continue
        let width = row.cells.length
        layout = {
          column: indexColumns(columns, header, width, `on line ${row.line}`, row.line),
          width,
        }
      }
      let transaction = readTransaction(row, layout.column, layout.width, options, dates)
      if (transaction !== null) transactions.push(transaction)
    } catch (error) {
      failure = { error }
    }
  }
  if (failure !== null) throw failure.error

  // A line that starts no row below the header was meant for another file, or another header
  for (let line of [...skip].sort((a, z) => a - z)) {
    if (!skipped.has(line)) {
      throw new ParseError(
        `Expected a row${headerRow === null ? '' : ' below the header'} that starts on line ${line} to skip`,
        { type: 'line', line }
      )
    }
  }

  return { preamble, header, transactions }
}

// The row on the line given, or the first row with every name, with the rows above it in `preamble`
function findHeader(
  reader: Rows,
  names: string[],
  line: number | undefined,
  preamble: string[][]
): Row {
  for (let row = reader.next(); row !== null; row = reader.next()) {
    if (line === undefined) {
      // A set, so a wide header isn't searched once for every column name
      let cells = new Set(row.cells.map((cell) => cell.trim()))
      if (names.every((name) => cells.has(name))) return row
    } else if (row.line === line) {
      return row
    } else if (row.line > line) {
      break
    }
    preamble.push(row.cells)
  }

  if (line !== undefined) {
    throw new ParseError(`Expected a row that starts on line ${line} as the header`, {
      type: 'line',
      line,
    })
  }
  throw new ParseError(
    `Expected a header with the columns ${names.map((name) => `"${name}"`).join(', ')}`,
    null
  )
}

function isBlank(cells: string[]) {
  return cells.every((cell) => cell.trim() === '')
}

// `label` is how an error names the column: its name in quotes, or its position counted from 1
type Indexed = { label: string; index: number }
type ColumnIndexes = ReturnType<typeof indexColumns>
type IndexedAmount =
  | Indexed
  | { credit: Indexed; debit: Indexed }
  | { value: Indexed; indicator: Indexed; credit: string | null; debit: string | null }

// `where` says where the columns are, `in the header on line 3` or, without a header, `on line 1`
function indexColumns(
  columns: Columns,
  header: string[],
  width: number,
  where: string,
  line: number
) {
  // Each name's first column, and whether another column has it too, read once for every column
  let first = new Map<string, number>()
  let repeated = new Set<string>()
  for (let [index, name] of header.entries()) {
    if (first.has(name)) repeated.add(name)
    else first.set(name, index)
  }

  function indexOf(column: Column): Indexed {
    if (typeof column === 'number') {
      if (column >= width) {
        throw new ParseError(
          `Expected a column ${column + 1} ${where}, which has ${width} columns`,
          { type: 'line', line }
        )
      }
      return { label: `${column + 1}`, index: column }
    }
    if (repeated.has(column)) {
      throw new ParseError(`Expected one column "${column}", got several on line ${line}`, {
        type: 'line',
        line,
      })
    }
    let index = first.get(column)
    // Only a header on the line given can miss a name
    if (index === undefined) {
      throw new ParseError(`Expected a column "${column}" ${where}`, { type: 'line', line })
    }
    return { label: `"${column}"`, index }
  }

  function optional(column: Column | undefined): Indexed | null {
    return column === undefined ? null : indexOf(column)
  }

  // Before the amount, so a header without either names the date first
  let bookingDate = indexOf(columns.booking_date)
  let amount: IndexedAmount =
    typeof columns.amount !== 'object'
      ? indexOf(columns.amount)
      : 'indicator' in columns.amount
        ? {
            value: indexOf(columns.amount.value),
            indicator: indexOf(columns.amount.indicator.column),
            credit: columns.amount.indicator.credit?.trim() ?? null,
            debit: columns.amount.indicator.debit?.trim() ?? null,
          }
        : { credit: indexOf(columns.amount.credit), debit: indexOf(columns.amount.debit) }

  return {
    account: optional(columns.account),
    statement: optional(columns.statement),
    bank_reference: optional(columns.bank_reference),
    booking_date: bookingDate,
    value_date: optional(columns.value_date),
    amount,
    currency: optional(columns.currency),
    balance: optional(columns.balance),
    counterparty_name: optional(columns.counterparty_name),
    counterparty_account: optional(columns.counterparty_account),
    counterparty_bic: optional(columns.counterparty_bic),
    counterparty_address: columns.counterparty_address?.map(indexOf) ?? null,
    description: optional(columns.description),
    communication: optional(columns.communication),
    structured_communication: optional(columns.structured_communication),
  }
}

// `null` for a line without any value
function readTransaction(
  { line, cells }: Row,
  column: ColumnIndexes,
  width: number,
  options: RowOptions,
  dates: Map<string, string>
): Transaction | null {
  // Exports end with, or separate their sections by, lines without any value
  if (isBlank(cells)) return null

  if (cells.length !== width) {
    throw new ParseError(`Expected ${width} fields, got ${cells.length} on line ${line}`, {
      type: 'line',
      line,
    })
  }

  function read<T>(column: Indexed | null, parse: (value: string) => T): T | null {
    if (column === null) return null
    let value = cells[column.index].trim()
    if (value === '') return null
    try {
      return parse(value)
    } catch (error) {
      if (!(error instanceof ParseError)) throw error
      throw new ParseError(
        `${error.message} in column ${column.label} on line ${line}`,
        { type: 'line', line },
        {
          cause: error,
        }
      )
    }
  }

  function required<T>(column: Indexed, parse: (value: string) => T) {
    let value = read(column, parse)
    if (value === null)
      throw new ParseError(`Expected a value in column ${column.label} on line ${line}`, {
        type: 'line',
        line,
      })
    return value
  }

  let amount = (value: string) => parseDecimalAmount(value, { decimal: options.decimal })
  let date = (value: string) => {
    let date = dates.get(value)
    if (date === undefined) {
      date = parseDate(value, options.date)
      dates.set(value, date)
    }
    return date
  }
  let text = (value: string) => value

  let signed: number
  if ('index' in column.amount) {
    signed = required(column.amount, amount)
  } else if ('indicator' in column.amount) {
    let { value, indicator, credit, debit } = column.amount
    let found = required(value, amount)
    let direction = required(indicator, text)
    if (direction !== credit && direction !== debit) {
      let expected = [credit, debit].filter((value) => value !== null).map((value) => `"${value}"`)
      throw new ParseError(
        `Expected ${expected.join(' or ')}, got ${quote(direction)} in column ${indicator.label} on line ${line}`,
        { type: 'line', line }
      )
    }
    if (direction === credit && found < 0) {
      throw new ParseError(
        `Expected a positive amount in column ${value.label} for a credit on line ${line}`,
        { type: 'line', line }
      )
    }
    // As with a debit column, the money went out with or without a minus
    signed = direction === credit ? found : 0 - Math.abs(found)
  } else {
    let { credit, debit } = column.amount
    let inflow = read(credit, amount)
    let outflow = read(debit, amount)
    if ((inflow === null) === (outflow === null)) {
      throw new ParseError(
        `Expected an amount in either column ${credit.label} or ${debit.label}, got ${inflow === null ? 'neither' : 'both'} on line ${line}`,
        { type: 'line', line }
      )
    }
    if (inflow !== null && inflow < 0) {
      throw new ParseError(`Expected a positive amount in column ${credit.label} on line ${line}`, {
        type: 'line',
        line,
      })
    }
    // Banks write what goes out as a positive number in some exports and with a minus in others,
    // such as KBC's `debet`. It's money that went out either way. Not `-Math.abs(…)`, because that
    // results in `-0` when the debit is zero.
    signed = inflow ?? 0 - Math.abs(outflow!)
  }

  let address: string[] = []
  for (let line of column.counterparty_address ?? []) {
    let value = read(line, text)
    if (value !== null) address.push(value)
  }

  return {
    line,
    account: read(column.account, text),
    statement: read(column.statement, text),
    bank_reference: read(column.bank_reference, text),
    booking_date: required(column.booking_date, date),
    value_date: read(column.value_date, date),
    amount: signed,
    currency: read(column.currency, parseCurrency),
    balance: read(column.balance, amount),
    counterparty: {
      name: read(column.counterparty_name, text),
      account: read(column.counterparty_account, text),
      bic: read(column.counterparty_bic, text),
      address: address.length > 0 ? address : null,
    },
    description: read(column.description, text),
    communication: read(column.communication, text),
    structured_communication: read(column.structured_communication, text),
    cells,
  }
}
