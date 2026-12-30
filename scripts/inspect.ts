// Detect the format and the bank of real files, and show what is inside
//
// pnpm inspect <files…>                      Detect the format and the bank
// pnpm inspect <files…> --format csv         Only read the files as coda, camt, mt940, csv or xlsx
// pnpm inspect <files…> --preset be/kbc/csv  Read the files with one preset
// pnpm inspect <files…> --account BE…        The account, for CSV and XLSX exports without an account column
// pnpm inspect <files…> --currency EUR       The currency, for CSV and XLSX exports without a currency column
// pnpm inspect <files…> --sniff              Only the format, the accounts and how many statements there are
// pnpm inspect <files…> --json               Show the result as JSON

import { readFileSync } from 'fs'
import path from 'path'
import { parseArgs, stripVTControlCharacters, styleText } from 'util'
import {
  presets,
  read,
  type Balance,
  type Communication,
  type Detection,
  type Problem,
  type Statement,
  type Transaction,
} from '../packages/bank-statements/src/index.ts'
import { matchesFilename } from '../packages/bank-statements/src/presets/filename.ts'
import type * as mt940 from '../packages/mt940/src/index.ts'

const FORMATS = ['coda', 'camt', 'mt940', 'csv', 'xlsx'] as const
type Format = (typeof FORMATS)[number]

type Result = {
  format: Format
  preset: { id: string; bank: string } | null
  confidence: 'verified' | 'likely' | 'guess'
  // Why the format and preset were picked, and what else matched
  reasons: string[]
  // What makes it less sure, such as balances that don't add up
  problems: string[]
  parsed: unknown
  // Or why there are none
  statements: Statement[] | string
}

type Node = { label: string; value?: string; children?: Node[] }

let dim = (text: string) => styleText('dim', text)
let bold = (text: string) => styleText('bold', text)
let good = (text: string) => styleText('green', text)
let bad = (text: string) => styleText('red', text)
let warn = (text: string) => styleText('yellow', text)

let { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    format: { type: 'string' },
    preset: { type: 'string' },
    account: { type: 'string' },
    currency: { type: 'string' },
    sniff: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
})

let format = values.format as Format | undefined
if (positionals.length === 0 || (format !== undefined && !FORMATS.includes(format))) {
  console.error(
    `Usage: pnpm inspect <files…> [--format ${FORMATS.join('|')}] [--preset <id>] [--account <number>] [--currency <code>] [--sniff] [--json]`
  )
  process.exit(1)
}

let ids = [
  ...Object.values(presets.be).flatMap((bank) => Object.values(bank).map((preset) => preset.id)),
  ...Object.values(presets.intl).flatMap((bank) => Object.values(bank).map((preset) => preset.id)),
]
if (values.preset !== undefined && !ids.includes(values.preset)) {
  console.error(`Unknown preset "${values.preset}", expected one of: ${ids.join(', ')}`)
  process.exit(1)
}

let results: ({ file: string } & Result)[] = []

for (let file of positionals) {
  try {
    // pnpm runs scripts from the root of the package, `INIT_CWD` is where the command was executed
    let bytes = readFileSync(path.resolve(process.env.INIT_CWD ?? '.', file))
    results.push({ file, ...detect(path.basename(file), bytes) })
  } catch (error) {
    process.exitCode = 1
    console.error(
      `${bad('✗')} ${bold(file)}\n  ${bad(escape(message(error)).replaceAll('\n', '\n  '))}\n`
    )
  }
}

if (values.json) {
  console.log(
    JSON.stringify(
      results.map(({ statements, parsed, ...result }) =>
        typeof statements === 'string'
          ? { ...result, ...(values.sniff ? {} : { parsed }), statements }
          : values.sniff
            ? { ...result, ...summary(statements) }
            : { ...result, parsed, statements: statements.map(withoutSource) }
      ),
      null,
      2
    )
  )
} else {
  for (let { file, ...result } of results) {
    console.log(`${good('✓')} ${bold(file)}`)
    print(resultNodes(escape(result)))
    console.log()
  }
}

// Text from the file is shown with its control characters escaped, so a description can't clear the
// terminal or style what comes after it, as `\x1b[2J` would
function escape<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
    ) as T
  }
  if (Array.isArray(value)) return value.map(escape) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, escape(item)])) as T
  }
  return value
}

function detect(name: string, bytes: Uint8Array): Result {
  let detection = read(bytes, {
    name,
    format,
    preset: values.preset,
    account: values.account,
    currency: values.currency,
  })
  return {
    format: detection.format,
    preset: detection.preset && { id: detection.preset.id, bank: detection.preset.bank.name },
    confidence: detection.confidence,
    reasons: reasons(name, detection),
    problems: detection.problems.map(problem),
    parsed: detection.parsed,
    statements: detection.statements ?? missing(detection),
  }
}

// A CSV or XLSX export without an account or currency column has no statements until the option
// gives it
function missing(detection: Detection) {
  let needs = detection.format === 'csv' || detection.format === 'xlsx' ? detection.needs : []
  return `no ${needs.join(' or ')} column, pass ${needs.map((option) => `--${option}`).join(' and ')}`
}

// Why `read` picked the format and the preset, and what else matched
function reasons(name: string, detection: Detection) {
  let found: string[]
  switch (detection.format) {
    case 'coda':
      found = ['sniff found CODA']
      break
    case 'camt':
      found = [
        `sniff found ${detection.parsed.type === 'statement' ? 'a camt.053 statement' : 'a camt.052 report'}`,
      ]
      break
    case 'mt940':
      found = [
        detection.preset === null
          ? `sniff found ${messageTypes(detection.parsed)}, no preset matched its sender`
          : values.preset
            ? '--preset'
            : `sniff found MT940, sent by ${detection.preset.bank.name}`,
      ]
      break
    case 'csv': {
      let { preset, guess } = detection
      if (guess !== null) {
        return [
          'no preset matched its header, so guess inferred the columns',
          ...guess.assumed.map((setting) => `assumed the ${setting} format`),
          `options ${JSON.stringify(guess.options)}`,
        ]
      }
      let { filename } = preset!.match
      return [
        values.preset
          ? '--preset'
          : filename !== undefined && matchesFilename(filename, name)
            ? 'its header and file name match'
            : 'its header matches',
        ...detection.others.map((other) => `${other.id} matches as well`),
      ]
    }
    case 'xlsx': {
      let { filename } = detection.preset.match
      let sheets = detection.parsed.map(({ sheet }) => JSON.stringify(sheet)).join(', ')
      return [
        values.preset
          ? '--preset'
          : filename !== undefined && matchesFilename(filename, name)
            ? `the header of sheet ${sheets} and the file name match`
            : `the header of sheet ${sheets} matches`,
      ]
    }
    default: {
      detection satisfies never
      throw new Error('Unexpected format')
    }
  }

  if (detection.confidence === 'verified') {
    return [
      ...found,
      ...detection.checks.map((check) =>
        check === 'balances'
          ? 'the balances add up'
          : 'the :90D: and :90C: totals count every entry'
      ),
    ]
  }
  return detection.problems.length > 0 ? found : [...found, 'no balances to check']
}

function problem(problem: Problem) {
  switch (problem.type) {
    case 'currencies':
      return `statement ${problem.statement + 1} can't be checked: its balances and transactions are in ${problem.currencies.join(', ')}`
    case 'unbalanced':
      return `statement ${problem.statement + 1} doesn't add up: the opening balance and the transactions make ${decimal(problem.expected)}, the closing balance is ${decimal(problem.closing)}`
    default: {
      problem satisfies never
      throw new Error('Unexpected problem')
    }
  }
}

// MT940, MT942, or both when a file has statements and interim transaction reports
function messageTypes(messages: mt940.Message[]) {
  let types = new Set(messages.map(({ type }) => (type === 'statement' ? 'MT940' : 'MT942')))
  return [...types].sort().join(' and ')
}

function message(error: unknown) {
  return error instanceof Error ? error.message : `${error}`
}

function summary(statements: Statement[]) {
  let accounts = new Map(statements.map(({ account }) => [JSON.stringify(account), account]))
  return {
    accounts: [...accounts.values()],
    statement_count: statements.length,
    transaction_count: statements.reduce(
      (total, { transactions }) => total + transactions.length,
      0
    ),
  }
}

// `parsed` already has what `source` holds
function withoutSource({ source, transactions, ...statement }: Statement) {
  function strip({ source, details, ...transaction }: Transaction): object {
    return { ...transaction, details: details.map(strip) }
  }
  return { ...statement, transactions: transactions.map(strip) }
}

// The values of siblings start in one column, so they read as a table
function print(nodes: Node[], prefix = '') {
  let width = Math.max(
    0,
    ...nodes.filter((node) => node.value !== undefined).map((node) => visible(node.label))
  )
  for (let [i, node] of nodes.entries()) {
    let last = i === nodes.length - 1
    let line =
      node.value === undefined
        ? node.label
        : `${node.label}${' '.repeat(width - visible(node.label) + 2)}${node.value}`
    console.log(`${dim(prefix + (last ? '└─ ' : '├─ '))}${line}`)
    print(node.children ?? [], prefix + (last ? '   ' : '│  '))
  }
}

function visible(text: string) {
  return stripVTControlCharacters(text).length
}

function join(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join('  ')
}

// Amounts are in thousandths. Dividing them by 1,000 would round the last digits of a large amount,
// so the whole part and the thousandths are written separately.
function decimal(value: number) {
  let whole = Math.trunc(Math.abs(value) / 1_000).toLocaleString('en')
  let thousandths = `${Math.abs(value) % 1_000}`.padStart(3, '0')
  if (thousandths.endsWith('0')) thousandths = thousandths.slice(0, 2)
  return `${value < 0 ? '-' : ''}${whole}.${thousandths}`
}

function amount(value: number) {
  let formatted = decimal(value)
  return value < 0 ? bad(formatted) : good(`+${formatted}`)
}

function resultNodes({
  format,
  preset,
  confidence,
  reasons,
  problems,
  parsed,
  statements,
}: Result): Node[] {
  let color = { verified: good, likely: warn, guess: bad }[confidence]
  return [
    { label: dim('format'), value: bold(format) },
    {
      label: dim('preset'),
      value: preset ? `${preset.bank} ${dim(`(${preset.id})`)}` : dim('none'),
    },
    {
      label: dim('confidence'),
      value: color(confidence),
      children: [
        ...reasons.map((reason) => ({ label: dim(reason) })),
        ...problems.map((problem) => ({ label: bad(problem) })),
      ],
    },
    !values.sniff && {
      label: dim('parsed'),
      value: dim(preset ? `by ${preset.id}` : `by the ${format} parser`),
      children: valueNodes(parsed),
    },
    ...(typeof statements === 'string'
      ? [{ label: dim('statements'), value: warn(statements) }]
      : values.sniff
        ? summaryNodes(summary(statements))
        : [
            {
              label: dim('statements'),
              value: dim(`${statements.length}`),
              children: statements.map(statementNode),
            },
          ]),
  ].filter((node) => node !== false)
}

function summaryNodes({
  accounts,
  statement_count,
  transaction_count,
}: ReturnType<typeof summary>): Node[] {
  return [
    {
      label: dim('accounts'),
      value: dim(`${accounts.length}`),
      children: accounts.map((account) => ({
        label: join(
          bold(account.iban ?? account.number),
          account.currency,
          account.bic && dim(account.bic)
        ),
      })),
    },
    { label: dim('statements'), value: `${statement_count}` },
    { label: dim('transactions'), value: `${transaction_count}` },
  ]
}

// The parser's own result, whatever its shape. Numbers in fields named like amounts are thousandths,
// like MT942's floor limits for debits and credits.
function valueNodes(value: unknown): Node[] {
  if (Array.isArray(value)) {
    return value.map((item, i) => fieldNode(`${i + 1}`, item)).filter((node) => node !== null)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .map(([key, item]) => fieldNode(key, item))
      .filter((node) => node !== null)
  }
  return [{ label: `${value}` }]
}

function fieldNode(key: string, value: unknown): Node | null {
  if (value === null || value === undefined || value === '') return null
  if (Array.isArray(value) && value.length === 0) return null

  if (typeof value === 'number' && isAmountField(key))
    return { label: dim(key), value: decimal(value) }
  if (isAmount(value)) return { label: dim(key), value: join(decimal(value.value), value.currency) }
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null)) {
    return { label: dim(key), value: value.map((item) => JSON.stringify(item)).join(', ') }
  }
  if (typeof value === 'object') {
    let children = valueNodes(value)
    return children.length === 0 ? null : { label: dim(key), children }
  }
  return { label: dim(key), value: `${value}`.replaceAll('\n', ', ') }
}

// CODA's coupon amount (011) is a decimal number with 6 decimals, not thousandths
function isAmountField(key: string) {
  if (key === 'coupon_amount') return false
  return (
    ['amount', 'balance', 'sum', 'total', 'debit', 'credit'].includes(key) ||
    key.endsWith('_amount') ||
    key.endsWith('_balance')
  )
}

// CAMT's amounts, which carry their currency
function isAmount(value: unknown): value is { value: number; currency: string } {
  if (typeof value !== 'object' || value === null) return false
  let keys = Object.keys(value)
  return (
    keys.length === 2 &&
    'value' in value &&
    typeof value.value === 'number' &&
    'currency' in value &&
    typeof value.currency === 'string'
  )
}

function statementNode(statement: Statement): Node {
  let { account } = statement
  return {
    label: join(
      bold(account.iban ?? account.number),
      account.currency,
      account.bic && dim(account.bic),
      statement.sequence && dim(`sequence ${statement.sequence}`),
      statement.created_at && dim(`created ${statement.created_at}`)
    ),
    children: [
      balanceNode('Opening balance', statement.opening_balance),
      ...statement.transactions.map(transactionNode),
      balanceNode('Closing balance', statement.closing_balance),
    ],
  }
}

function balanceNode(name: string, balance: Balance | null): Node {
  if (balance === null) return { label: name, value: dim('none') }
  return { label: name, value: join(amount(balance.amount), balance.currency, dim(balance.date)) }
}

function transactionNode(transaction: Transaction): Node {
  let { counterparty, code } = transaction
  let account = counterparty.account
  let fields: [string, string | null][] = [
    ['value date', transaction.value_date],
    [
      'counterparty',
      join(counterparty.name, account && (account.iban ?? account.number), account?.bic) || null,
    ],
    [
      'address',
      counterparty.address && join(...counterparty.address.lines, counterparty.address.country),
    ],
    ['ultimate', counterparty.ultimate],
    ['communication', transaction.communication && communication(transaction.communication)],
    ['iso code', code.iso && `${code.iso.domain}/${code.iso.family}/${code.iso.subfamily}`],
    ['code', code.proprietary && join(code.proprietary.issuer, code.proprietary.code)],
    ['bank reference', transaction.bank_reference],
    ['end to end id', transaction.end_to_end_id],
    ['mandate id', transaction.mandate_id],
    ['creditor id', transaction.creditor_id],
    ['purpose', transaction.purpose],
    ['category purpose', transaction.category_purpose],
    ['return', transaction.return && join(transaction.return.type, transaction.return.reason)],
    [
      'instructed amount',
      transaction.instructed_amount &&
        join(
          decimal(transaction.instructed_amount.amount),
          transaction.instructed_amount.currency,
          transaction.instructed_amount.rate !== null &&
            `rate ${transaction.instructed_amount.rate}`
        ),
    ],
  ]

  return {
    label: join(
      amount(transaction.amount),
      transaction.currency,
      dim(transaction.booking_date ?? 'no booking date')
    ),
    children: [
      ...fields.flatMap(([name, value]) => (value === null ? [] : [{ label: dim(name), value }])),
      ...transaction.details.map(transactionNode),
    ],
  }
}

function communication(communication: Communication) {
  switch (communication.type) {
    case 'unstructured':
      return communication.value === '' ? dim('""') : communication.value.replaceAll('\n', ', ')
    case 'structured':
      return `${communication.reference} ${dim(`(${communication.scheme})`)}`
    case 'unknown':
      return `${bad('unknown')} ${communication.value}`
    default: {
      communication satisfies never
      throw new Error(`Unexpected communication: ${communication}`)
    }
  }
}
