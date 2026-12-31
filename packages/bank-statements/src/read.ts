import { ParseError, quote, type Statement } from '@robinmalfait/bank-statement-core'
import * as camt from '@robinmalfait/camt-parser'
import * as coda from '@robinmalfait/coda-parser'
import * as csv from '@robinmalfait/csv-parser'
import * as mt940 from '@robinmalfait/mt940-parser'
import { matchesFilename } from './presets/filename.ts'
import { be, intl } from './presets/index.ts'
import type { MT940Preset, Preset, XlsxPreset } from './presets/types.ts'
import { readXlsx, type Sheet } from './xlsx.ts'
import { isZip, readZip } from './zip.ts'

// Every runtime has `TextDecoder`, with UTF-16 as the WHATWG Encoding Standard maps it
declare class TextDecoder {
  constructor(label: 'utf-16le' | 'utf-16be', options: { fatal: boolean })
  decode(input: Uint8Array): string
}

export type Format = 'coda' | 'camt' | 'mt940' | 'csv' | 'xlsx'

export type ReadOptions = {
  // The name of the file. A preset whose file name matches it comes first, when several presets
  // match the header.
  name?: string
  // Read the file as this format only
  format?: Format
  // Read the file with this preset only, by its id, such as `be/kbc/csv`
  preset?: string
  // For CSV and XLSX exports without an account or a currency column, such as Keytrade's and
  // Triodos's
  account?: string
  currency?: string
}

// How sure `read` is of what it read:
//
// - `verified`: every statement's transactions add up from its opening to its closing balance in one
//   currency, the account's as well, or an MT942 report's totals count every entry in it
// - `likely`: a format or a preset matched, without balances to check, or with balances that don't
//   prove every entry is there, as on a page of a CAMT statement
// - `guess`: no preset matched a CSV export, so `guess` inferred its columns
export type Confidence = 'verified' | 'likely' | 'guess'

// What made it `verified`
export type Check = 'balances' | 'totals'

// Why a file with balances isn't `verified`. `statement` counts from 0.
export type Problem =
  | { type: 'currencies'; statement: number; currencies: string[] }
  | { type: 'unbalanced'; statement: number; expected: number; closing: number }

type Common = { confidence: Confidence; checks: Check[]; problems: Problem[] }

export type Detection = Common &
  (
    | {
        format: 'coda'
        preset: null
        parsed: coda.Statement[]
        statements: Statement<coda.Statement, coda.Movement>[]
      }
    | {
        format: 'camt'
        preset: null
        parsed: camt.Message
        statements: Statement<camt.Statement, camt.Entry | camt.TransactionDetails>[]
      }
    | {
        format: 'mt940'
        preset: MT940Preset | null
        parsed: mt940.Message[]
        // A preset's statements have more fields in `source`
        statements: Statement<mt940.Message, mt940.Transaction>[]
      }
    | {
        format: 'csv'
        preset: Preset | null
        // Other presets whose header matched as well, such as Fintro's for BNP Paribas Fortis's
        others: Preset[]
        // What `guess` inferred when no preset matched
        guess: csv.Guess | null
        parsed: csv.Table
        // `null` when the export has no account or currency column and the options don't give
        // them, which `needs` lists
        statements: Statement<csv.Table, csv.Transaction>[] | null
        needs: ('account' | 'currency')[]
      }
    | {
        format: 'xlsx'
        preset: XlsxPreset
        // Each sheet with the preset's header, in the order of the tabs, as the CSV parser read its
        // rows
        parsed: { sheet: string; table: csv.Table }[]
        // `null` as for a CSV export
        statements: Statement<csv.Table, csv.Transaction>[] | null
        needs: ('account' | 'currency')[]
      }
  )

const CSV_PRESETS: Preset[] = Object.values(be).flatMap((bank) => ('csv' in bank ? [bank.csv] : []))
const XLSX_PRESETS: XlsxPreset[] = Object.values(be).flatMap((bank) =>
  'xlsx' in bank ? [bank.xlsx] : []
)
const MT940_PRESETS: MT940Preset[] = Object.values(intl).map((bank) => bank.mt940)

// How far down a CSV preset's header can be. Belfius writes 12 lines of filters above it.
const HEADER_LINES = 50

// Detects the format and the bank of an export, and reads it with the best match. Throws a
// `ParseError` when no format reads it, or when the file is of a known bank or format but broken.
export function read(input: string | Uint8Array, options: ReadOptions = {}): Detection {
  let preset: Preset | MT940Preset | XlsxPreset | null = null
  if (options.preset !== undefined) {
    preset =
      [...MT940_PRESETS, ...CSV_PRESETS, ...XLSX_PRESETS].find(({ id }) => id === options.preset) ??
      null
    if (preset === null) {
      let ids = [...CSV_PRESETS, ...XLSX_PRESETS, ...MT940_PRESETS].map(({ id }) => id)
      throw new Error(`Unknown preset "${options.preset}", expected one of: ${ids.join(', ')}`)
    }
    if (options.format !== undefined && options.format !== preset.format) {
      throw new Error(`Preset "${preset.id}" reads ${preset.format}, not ${options.format}`)
    }
  }

  // An XLSX file is a ZIP file, which only its bytes hold
  let format = preset?.format ?? options.format
  if (format === 'xlsx' || (format === undefined && typeof input !== 'string' && isZip(input))) {
    if (typeof input === 'string') throw new Error('Expected the bytes of an XLSX file, got text')
    if (!isZip(input)) throw new ParseError('Expected an XLSX file, which is a ZIP file', null)
    return readXlsxFile(input, options, preset as XlsxPreset | null)
  }

  let text = typeof input === 'string' ? input : decode(input)
  if (preset !== null) {
    return preset.format === 'mt940'
      ? readMT940(text, preset)
      : readCsv(text, options, preset as Preset)
  }

  switch (options.format) {
    case 'mt940':
      return readMT940(text, null)
    case 'coda':
      return readCoda(text)
    case 'camt':
      return readCamt(text)
    case 'csv':
      return readCsv(text, options, null)
    case 'xlsx':
    case undefined:
      break
    default: {
      options.format satisfies never
      throw new Error(`Unknown format: ${options.format}`)
    }
  }

  if (mt940.sniff(text)) return readMT940(text, null)
  if (coda.sniff(text)) return readCoda(text)
  if (camt.sniff(text)) return readCamt(text)

  return readCsv(text, { ...options, detecting: true }, null)
}

// XML can be UTF-16, which its byte order mark says. The other formats are UTF-8 or Windows-1252.
function decode(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16('utf-16le', bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16('utf-16be', bytes)
  return csv.decode(bytes)
}

// Broken bytes would otherwise become U+FFFD in someone's data, which still reads
function decodeUtf16(label: 'utf-16le' | 'utf-16be', bytes: Uint8Array) {
  try {
    // Removes the byte order mark itself
    return new TextDecoder(label, { fatal: true }).decode(bytes)
  } catch (error) {
    throw new ParseError('Expected UTF-16 after a UTF-16 byte order mark', null, { cause: error })
  }
}

function readCoda(text: string): Detection {
  let parsed = coda.parse(text)
  let statements = coda.toStatements(parsed)
  return { format: 'coda', preset: null, ...verify(statements), parsed, statements }
}

// The parser only checks the balances of a statement that has all its entries, the same ones
// `toStatements` checks. A page of a message or a statement has only some of them, and an entry with
// a proprietary status was left out without knowing whether it was booked. So adding up isn't proof.
function readCamt(text: string): Detection {
  let parsed = camt.parse(text)
  let statements = camt.toStatements(parsed)
  let pages = [parsed.group_header.pagination, ...statements.map(({ source }) => source.pagination)]
  let complete =
    pages.every((page) => page === null || (Number(page.page) === 1 && page.last)) &&
    statements.every(({ source }) => source.entries.every(({ status }) => status.type === 'code'))
  let common = verify(statements)
  if (!complete) common = { ...common, confidence: 'likely', checks: [] }
  return { format: 'camt', preset: null, ...common, parsed, statements }
}

function readMT940(text: string, forced: MT940Preset | null): Detection {
  // Revolut writes no sender, so it needs the `preset` option
  let start = text.indexOf(':20:')
  let sender = senderOf(text.slice(0, start === -1 ? 0 : start))
  let preset = forced ?? MT940_PRESETS.find(({ bank }) => bank.bic.includes(sender)) ?? null

  if (preset === null) {
    let parsed = mt940.parse(text)
    let statements = mt940.toStatements(parsed)
    return { format: 'mt940', preset: null, ...verify(statements), parsed, statements }
  }

  let parsed = preset.parse(text)
  let statements = preset.toStatements(parsed)
  return { format: 'mt940', preset, ...verify(statements), parsed, statements }
}

// The BIC of the bank that sent the first message, from what's in front of it. In the SWIFT
// envelope, the basic header block 1 has the sender's address of a message to SWIFT (`{2:I…`), and
// the application header block 2 has it after the input time and date of one from SWIFT (`{2:O…`).
// The receiver is in the other block. bunq writes the sender on the first line instead.
function senderOf(head: string) {
  let basic = block(head, '1')
  let application = block(head, '2')
  if (basic === null || application === null) {
    // `trimStart` also skips a byte order mark and blank lines in front of it
    let first = head.trimStart()
    let end = first.indexOf('\n')
    return first.slice(0, end === -1 ? first.length : end).trim()
  }

  // A logical terminal address is the 8 characters of the BIC, a terminal code and a branch
  if (application.startsWith('O')) return application.slice(14, 22)
  return basic.slice(3, 11)
}

function block(head: string, id: string) {
  let start = head.indexOf(`{${id}:`)
  if (start === -1) return null
  let end = head.indexOf('}', start)
  return end === -1 ? null : head.slice(start + 3, end)
}

// An MT 942 has no balances to check. The parser checked its :90D: and :90C: totals against its
// entries and floor limits, so when the totals count as many entries as the message has, every
// entry is in it.
function countsEveryEntry({ source }: Statement) {
  let message = source as mt940.Message
  if (message?.type !== 'report' || !('debit_entries' in message)) return false
  let { debit_entries: debits, credit_entries: credits, transactions } = message
  return debits !== null && credits !== null && debits.count + credits.count === transactions.length
}

// While detecting, a file that `guess` can't read either is of no format at all
function readCsv(
  text: string,
  options: ReadOptions & { detecting?: boolean },
  forced: Preset | null
): Detection {
  let errors: ParseError[] = []
  let matches = forced
    ? [{ preset: forced, table: csv.parse(text, forced.options), filename: false }]
    : CSV_PRESETS.flatMap((preset) => {
        // Only a preset whose header is in the file reads every row, and its errors are kept: a file
        // of a known bank that doesn't parse shouldn't be guessed instead
        if (!preset.match.headers.some((header) => hasHeader(text, header, preset))) return []
        let table: csv.Table
        try {
          table = csv.parse(text, preset.options)
        } catch (error) {
          if (!(error instanceof ParseError)) throw error
          errors.push(
            new ParseError(
              `${preset.id} matches the header, but: ${error.message}`,
              error.location,
              {
                cause: error,
              }
            )
          )
          return []
        }
        if (!preset.match.headers.some((header) => sameCells(header, table.header))) return []
        let { filename } = preset.match
        let named =
          filename !== undefined &&
          options.name !== undefined &&
          matchesFilename(filename, options.name)
        return [{ preset, table, filename: named }]
      })

  // A preset whose file name matches comes first. BNP Paribas Fortis and Fintro share their file
  // name as well as their header, so the first of them wins and the other is in `others`.
  matches.sort((a, z) => Number(z.filename) - Number(a.filename))

  let [best, ...others] = matches
  if (best) {
    return {
      format: 'csv',
      preset: best.preset,
      others: others.map(({ preset }) => preset),
      guess: null,
      confidence: 'likely',
      checks: [],
      problems: [],
      parsed: best.table,
      ...toStatements(best.table, options, best.preset),
    }
  }

  if (errors.length > 0) {
    throw new ParseError(errors.map(({ message }) => message).join('\n'), errors[0].location, {
      cause: errors[0],
    })
  }

  let guess: csv.Guess
  try {
    guess = csv.guess(text)
  } catch (error) {
    if (!options.detecting || !(error instanceof ParseError)) throw error
    throw new ParseError(
      [
        'Not a format that can be read:',
        'mt940: no :20: line followed by a :60F:, :60M: or :34F: line',
        'coda: no header record 0 on the first line',
        'camt: no Document with a BkToCstmrStmt or BkToCstmrAcctRpt element',
        `csv: ${error.message}`,
      ].join('\n'),
      error.location,
      { cause: error }
    )
  }
  let table = csv.parse(text, guess.options)
  return {
    format: 'csv',
    preset: null,
    others: [],
    guess,
    confidence: 'guess',
    checks: [],
    problems: [],
    parsed: table,
    ...toStatements(table, options, null),
  }
}

// The sheets of an XLSX file, for an app that maps the columns of one without a preset, with the CSV
// parser's `guessRows` and `parseRows`. A sheet ends a row at its last value, so each row gets
// empty cells up to the sheet's widest row, which those read as a table. A row without values is
// left out, as in a sheet's rows. A number with 3 decimals gets a fourth, `0`, so `1.234` isn't
// read as a thousand.
export function readSheets(bytes: Uint8Array): Sheet[] {
  if (!isZip(bytes)) throw new ParseError('Expected an XLSX file, which is a ZIP file', null)
  return readXlsx(readZip(bytes), { table: true }).sheets
}

// Reads each sheet with the header of the first preset that a sheet has it of, or of the preset
// given. A preset whose file name matches comes first, as for a CSV export.
function readXlsxFile(
  bytes: Uint8Array,
  options: ReadOptions,
  forced: XlsxPreset | null
): Detection {
  let { sheets } = readXlsx(readZip(bytes))
  let candidates = (forced ? [forced] : XLSX_PRESETS)
    .filter((preset) => sheets.some((sheet) => findHeader(sheet, preset) !== null))
    .map((preset) => {
      let { filename } = preset.match
      let named =
        filename !== undefined &&
        options.name !== undefined &&
        matchesFilename(filename, options.name)
      return { preset, named }
    })
    .sort((a, z) => Number(z.named) - Number(a.named))

  let preset = candidates[0]?.preset
  if (preset === undefined) {
    let names = sheets.map(({ name }) => quote(name)).join(', ')
    throw new ParseError(
      forced
        ? `Expected a sheet with the header of ${forced.id}, got none in ${names || 'no sheets'}`
        : `Expected a sheet with the header of an XLSX preset, got none in ${names || 'no sheets'}`,
      null
    )
  }

  let parsed: { sheet: string; table: csv.Table }[] = []
  let statements: Statement<csv.Table, csv.Transaction>[] = []
  let needs = new Set<'account' | 'currency'>()
  let currency = options.currency ?? preset.currency
  for (let sheet of sheets) {
    let header = findHeader(sheet, preset)
    if (header === null) continue
    let table: csv.Table
    try {
      table = csv.parseRows(fit(sheet.rows, header), { ...preset.options, header: header.line })
    } catch (error) {
      if (!(error instanceof ParseError)) throw error
      throw new ParseError(`${error.message} in sheet ${quote(sheet.name)}`, error.location, {
        cause: error,
      })
    }
    parsed.push({ sheet: sheet.name, table })
    let read = toStatements(table, { ...options, currency }, null)
    for (let need of read.needs) needs.add(need)
    for (let statement of read.statements ?? []) statements.push(statement)
  }

  return {
    format: 'xlsx',
    preset,
    confidence: 'likely',
    checks: [],
    problems: [],
    parsed,
    statements: needs.size > 0 ? null : statements,
    needs: [...needs],
  }
}

// The row of one of the preset's headers, among the first rows of the sheet
function findHeader(sheet: Sheet, preset: XlsxPreset) {
  for (let row of sheet.rows.slice(0, HEADER_LINES)) {
    let cells = row.cells.map((cell) => cell.trim())
    if (preset.match.headers.some((header) => sameCells(header, cells))) return row
  }
  return null
}

// A sheet leaves out the empty cells at the end of a row, which a CSV row has, so the rows below
// the header get them back. A row with a value past the header keeps it, and `parseRows` throws on
// it.
function fit(rows: csv.Row[], header: csv.Row) {
  let width = header.cells.length
  return rows.map((row) =>
    row.line > header.line && row.cells.length < width
      ? {
          line: row.line,
          cells: [...row.cells, ...Array.from({ length: width - row.cells.length }, () => '')],
        }
      : row
  )
}

// A CSV export of only a header has no statements, because banks export that for a period without
// transactions
function toStatements(
  table: csv.Table,
  { account, currency, name }: ReadOptions,
  preset: Preset | null
) {
  if (account === undefined && name !== undefined) account = preset?.account?.(name) ?? undefined
  let needs: ('account' | 'currency')[] = []
  if (account === undefined && table.transactions.some((row) => row.account === null)) {
    needs.push('account')
  }
  if (currency === undefined && table.transactions.some((row) => row.currency === null)) {
    needs.push('currency')
  }
  if (needs.length > 0) return { statements: null, needs }
  let statements = csv.toStatements(table, { account, currency })

  let balances = preset?.balances?.(table, statements) ?? []
  for (let [i, { opening, closing }] of balances.entries()) {
    statements[i].opening_balance = opening
    statements[i].closing_balance = closing
  }

  return { statements, needs }
}

// Whether one of the first lines is the header. Banks don't quote a delimiter or a line break in
// their header, so splitting the line is enough to tell, before `csv.parse` reads every row.
function hasHeader(text: string, header: string[], { options }: Preset) {
  let start = 0
  for (let n = 0; n < HEADER_LINES && start < text.length; n++) {
    let end = start
    while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++
    let cells = text
      .slice(start, end)
      .split(options.delimiter)
      .map((cell) => {
        let trimmed = cell.trim()
        return trimmed.startsWith('"') && trimmed.endsWith('"')
          ? trimmed.slice(1, -1).trim()
          : trimmed
      })
    if (sameCells(header, cells)) return true
    start = text[end] === '\r' && text[end + 1] === '\n' ? end + 2 : end + 1
  }
  return false
}

function sameCells(a: string[], b: string[]) {
  return a.length === b.length && a.every((cell, i) => cell === b[i])
}

// `verified` when every statement has both balances and its transactions add up to them, or has no
// balances but totals that count every entry, as an MT 942 can. The parsers already throw on a file
// that doesn't add up, except where they can't check it, such as a CAMT statement of several pages
// or in several currencies.
function verify(statements: Statement[]): Common {
  // A file of no statements, such as an empty file read as CODA or MT940, has nothing in it
  if (statements.length === 0) throw new ParseError('Expected a statement, got none', null)

  let problems: Problem[] = []
  let checks = new Set<Check>()
  let complete = true
  for (let [i, statement] of statements.entries()) {
    let { opening_balance: opening, closing_balance: closing } = statement
    if (opening === null || closing === null) {
      if (countsEveryEntry(statement)) checks.add('totals')
      else complete = false
      continue
    }
    checks.add('balances')

    // Amounts in different currencies can't be added up
    let currencies = new Set([
      ...(statement.account.currency === null ? [] : [statement.account.currency]),
      opening.currency,
      closing.currency,
      ...statement.transactions.map(({ currency }) => currency),
    ])
    if (currencies.size > 1) {
      problems.push({ type: 'currencies', statement: i, currencies: [...currencies] })
      continue
    }

    // A sum past the safe integers is rounded, and could then match a closing balance that's wrong
    let expected = opening.amount
    for (let { amount } of statement.transactions) {
      expected += amount
      if (!Number.isSafeInteger(expected)) {
        throw new ParseError(
          `Expected the transactions of statement ${i + 1} to add up to a smaller amount`,
          null
        )
      }
    }
    if (expected !== closing.amount) {
      problems.push({ type: 'unbalanced', statement: i, expected, closing: closing.amount })
    }
  }

  let confidence: Confidence = problems.length === 0 && complete ? 'verified' : 'likely'
  return { confidence, checks: confidence === 'verified' ? [...checks] : [], problems }
}
