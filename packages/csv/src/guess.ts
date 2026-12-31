import {
  parseDate,
  parseDecimalAmount,
  ParseError,
  quote,
  type DateFormat,
} from '@robinmalfait/bank-statement-core'
import type { Column, Columns, DecimalMark, Delimiter, Options, RowOptions } from './index.ts'
import { checkLines, isCurrency, RowReader, toText, type Row } from './read.ts'

export type Guess = {
  options: Options
  // The settings no value in the file settled, such as a date column where every day is 12 or
  // lower, or where no year has 4 digits. Where several fit, they're the Belgian defaults, DMY and a
  // decimal comma. An app should let the user confirm them.
  assumed: ('date' | 'decimal')[]
}

const DELIMITERS: Delimiter[] = [';', ',', '\t', '|']

// In order of preference when several read every value, the Belgian order first
const DATE_FORMATS: DateFormat[] = [
  { order: 'DMY', separator: '/' },
  { order: 'DMY', separator: '.' },
  { order: 'DMY', separator: '-' },
  { order: 'YMD', separator: '-' },
  { order: 'YMD', separator: '/' },
  { order: 'YMD', separator: '.' },
  { order: 'MDY', separator: '/' },
  { order: 'MDY', separator: '.' },
  { order: 'MDY', separator: '-' },
]

// Rows enough to see what a column holds. A file of thousands of rows says the same.
const SAMPLE = 200

type Role = Exclude<keyof Columns, 'amount'> | 'amount' | 'credit' | 'debit'

// What a column's values have to be for its name to count
type Kind = 'date' | 'amount' | 'currency' | 'iban' | 'text' | 'any'

// A column name that is one of the words, has one of them in it, or has one of each list in it
type Name =
  | { kind: 'is'; words: string[] }
  | { kind: 'has'; words: string[] }
  | { kind: 'both'; words: string[]; and: string[] }

// The names of an amount column, as a whole or in a longer name such as `Fee amount`
const AMOUNT = ['bedrag', 'montant', 'amount', 'betrag']

// A column named after both directions, such as `Debit/Credit`, `D/C` or `Af/Bij`
function isDirectionName(name: string) {
  let words: string[] = []
  let word = ''
  for (let character of `${name} `) {
    let code = character.charCodeAt(0)
    if (code >= 0x61 && code <= 0x7a) {
      word += character
    } else if (word !== '') {
      words.push(word)
      word = ''
    }
  }
  let found = new Set(words.map((word) => DIRECTIONS.get(word)))
  return found.has(-1) && found.has(1)
}

let is = (...words: string[]): Name => ({ kind: 'is', words })
let has = (...words: string[]): Name => ({ kind: 'has', words })
let both = (words: string[], and: string[]): Name => ({ kind: 'both', words, and })

function matches(name: string, pattern: Name) {
  switch (pattern.kind) {
    case 'is':
      return pattern.words.includes(name)
    case 'has':
      return pattern.words.some((word) => name.includes(word))
    case 'both':
      return (
        pattern.words.some((word) => name.includes(word)) &&
        pattern.and.some((word) => name.includes(word))
      )
    default: {
      pattern satisfies never
      throw new Error(`Unexpected name: ${pattern}`)
    }
  }
}

const COUNTERPARTY = ['tegenpartij', 'counterparty', 'contrepartie']

// The names banks give their columns in Dutch, French, English and German, lowercase and without
// accents. The first name that fits a role takes it, so the more specific ones come first.
const NAMES: [Role, Kind, Name][] = [
  ['value_date', 'date', has('valut', 'value date', 'valuedate', 'valeur', 'wertstellung')],
  ['booking_date', 'date', has('datum', 'date', 'buchung')],
  ['balance', 'amount', has('saldo', 'solde', 'balance', 'kontostand')],
  [
    'credit',
    'amount',
    is(
      'credit',
      'credits',
      'bij',
      'in',
      'money in',
      'paid in',
      'inflow',
      'deposit',
      'deposits',
      'haben'
    ),
  ],
  [
    'debit',
    'amount',
    is(
      'debet',
      'debit',
      'debits',
      'af',
      'out',
      'money out',
      'paid out',
      'outflow',
      'withdrawal',
      'withdrawals',
      'soll'
    ),
  ],
  ['amount', 'amount', has(...AMOUNT)],
  ['currency', 'currency', has('munt', 'devies', 'valuta', 'currency', 'devise', 'wahrung')],
  ['counterparty_bic', 'text', has('bic', 'swift')],
  [
    'counterparty_address',
    'text',
    has('adres', 'address', 'straat', 'postcode', 'gemeente', 'rue', 'strasse'),
  ],
  [
    'counterparty_account',
    'any',
    both(['rekening', 'account', 'compte', 'konto', 'iban'], COUNTERPARTY),
  ],
  ['counterparty_account', 'any', has('tegenrekening', 'gegenkonto')],
  // As BNP Paribas Fortis's `Tegenpartij`, which holds the account next to `Naam van de tegenpartij`
  ['counterparty_account', 'iban', has(...COUNTERPARTY)],
  [
    'counterparty_name',
    'text',
    has(...COUNTERPARTY, 'begunstigde', 'beneficiaire', 'payee', 'empfanger', 'auftraggeber'),
  ],
  ['counterparty_name', 'text', is('naam', 'name', 'nom')],
  [
    'account',
    'any',
    is(
      'rekening',
      'rekeningnummer',
      'account',
      'account number',
      'iban',
      'compte',
      'numero de compte',
      'konto',
      'kontonummer'
    ),
  ],
  ['statement', 'any', has('afschrift', 'uittreksel', 'extrait', 'statement', 'auszug')],
  [
    'bank_reference',
    'any',
    has(
      'volgnummer',
      'omzetnummer',
      'transactienummer',
      'reference',
      'referentie',
      'transaction id',
      'numero de sequence'
    ),
  ],
  // As a whole only, as `ref` is in other names, such as `Preferred`
  ['bank_reference', 'any', is('ref', 'ref.')],
  [
    'structured_communication',
    'text',
    has('gestructureerd', 'structured', 'structuree', 'strukturiert'),
  ],
  [
    'communication',
    'text',
    has('mededeling', 'communication', 'bericht', 'message', 'verwendungszweck', 'memo'),
  ],
  ['description', 'text', has('omschrijving', 'description', 'libelle', 'detail', 'buchungstext')],
  ['description', 'text', has('transactie', 'type', 'operation', 'verrichting')],
]

// The words and letters an export writes in a column that says which way an amount went: -1 for money
// out, 1 for money in
const DIRECTIONS = new Map([
  ['d', -1],
  ['debit', -1],
  ['debet', -1],
  ['af', -1],
  ['dbit', -1],
  ['soll', -1],
  ['dr', -1],
  ['c', 1],
  ['credit', 1],
  ['bij', 1],
  ['crdt', 1],
  ['haben', 1],
  ['cr', 1],
])

const SPACE = 0x20
const NO_BREAK_SPACE = 0xa0
const NARROW_NO_BREAK_SPACE = 0x202f
const PLUS = 0x2b
const MINUS = 0x2d
const COMMA = 0x2c
const POINT = 0x2e
const DIGIT_0 = 0x30
const DIGIT_9 = 0x39
const UPPER_A = 0x41
const UPPER_Z = 0x5a

function isDigit(code: number) {
  return code >= DIGIT_0 && code <= DIGIT_9
}

function isUpper(code: number) {
  return code >= UPPER_A && code <= UPPER_Z
}

// ISO 13616: a country code, 2 check digits and 10 to 30 letters or digits, which exports often
// write in groups separated by a space. The check digits aren't checked, because this only tells
// what a column holds.
function looksLikeIban(value: string) {
  if (
    value.length < 4 ||
    !isUpper(value.charCodeAt(0)) ||
    !isUpper(value.charCodeAt(1)) ||
    !isDigit(value.charCodeAt(2)) ||
    !isDigit(value.charCodeAt(3))
  ) {
    return false
  }

  let count = 0
  for (let i = 4; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === SPACE && i + 1 < value.length && value.charCodeAt(i + 1) !== SPACE) continue
    if (!isDigit(code) && !isUpper(code)) return false
    count++
  }
  return count >= 10 && count <= 30
}

// Every letter of the scripts statements are written in has an uppercase and a lowercase form,
// unlike digits, spaces and punctuation
function hasLetter(value: string) {
  return value.toLowerCase() !== value.toUpperCase()
}

// What an app already knows of a file, such as what the user picked, which `guess` takes as it is
// instead of guessing it. As in `Options`.
export type Given = {
  delimiter?: Delimiter
  header?: number | null
  skip?: number[]
}

// What an app knows of rows that are already split, which have no delimiter
export type RowGiven = Omit<Given, 'delimiter'>

export type RowGuess = {
  options: RowOptions
  assumed: Guess['assumed']
}

// Works out the delimiter, the header, the decimal mark, the date format and which column holds
// what, from the column names and the values under them. Throws when it can't find a date and an
// amount.
export function guess(input: string | Uint8Array, given: Given = {}): Guess {
  checkLines(given)
  let { delimiter, ...layout } = findLayout(textSources(toText(input), given), given, 'a CSV file')
  let { options, assumed } = guessColumns(layout, given)
  return { options: { delimiter, ...options }, assumed }
}

// As `guess`, for rows that are already split, such as the rows of a sheet, which `parseRows`
// reads
export function guessRows(rows: Row[], given: RowGiven = {}): RowGuess {
  checkLines(given)
  return guessColumns(findLayout(rowSources(rows), given, 'rows'), given)
}

function guessColumns(
  { header, body, width }: { header: Row | null; body: Row[]; width: number },
  given: RowGiven
): RowGuess {
  // A file without a header has no names, so every column gets its role from its values
  let cells = header?.cells ?? Array.from({ length: width }, () => '')
  let line = header?.line ?? body[0].line
  let where = header ? `in the header on line ${line}` : `on line ${line}`
  let names = cells.map(normalize)

  let all = names.map((_, index) => index)
  // A column without a name, or with the name of another one, can't be referred to by its name:
  // `parse` throws on a name that several columns have. One without a name is referred to by its
  // position, and gets its role from its values only.
  let count = new Map<string, number>()
  for (let cell of cells) count.set(cell.trim(), (count.get(cell.trim()) ?? 0) + 1)
  let usable = all.filter((index) => names[index] !== '' && count.get(cells[index].trim()) === 1)
  let byName = new Set(usable)
  let ref = (index: number): Column => (byName.has(index) ? cells[index].trim() : index)
  let values = all.map((index) =>
    body.map((row) => row.cells[index].trim()).filter((value) => value !== '')
  )

  let dates = values.map((found) =>
    DATE_FORMATS.filter((format) => found.every((value) => isDateIn(value, format)))
  )
  let isDate = (index: number) => values[index].length > 0 && dates[index].length > 0

  // Only money says which decimal mark a file uses: a reference like `12.34` or a date like
  // `01.02.26` doesn't, and would outvote an amount like `1.500`. So in a file with a header, a
  // column without a name doesn't vote, as it's never the amount.
  let voters = header === null ? all : usable
  let decimal = guessDecimal(
    voters
      .filter((index) => !isDate(index) && isMoneyName(names[index]))
      .flatMap((index) => values[index])
  )
  let amounts = all.map(
    (index) =>
      values[index].length > 0 &&
      !isDate(index) &&
      values[index].every((value) => isAmountIn(value, decimal.mark))
  )
  let isAmount = (index: number) => amounts[index]

  function fits(kind: Kind, index: number) {
    if (values[index].length === 0) return true
    switch (kind) {
      case 'date':
        return isDate(index)
      case 'amount':
        return isAmount(index)
      case 'currency':
        return values[index].every(isCurrency)
      case 'iban':
        return values[index].every(looksLikeIban)
      case 'text':
        return !isDate(index) && !isAmount(index)
      case 'any':
        return true
      default: {
        kind satisfies never
        throw new Error(`Unexpected kind: ${kind}`)
      }
    }
  }

  let found = new Map<Role, number[]>()
  let taken = new Set<number>()
  function take(role: Role, index: number) {
    let indexes = found.get(role)
    if (indexes) indexes.push(index)
    else found.set(role, [index])
    taken.add(index)
  }

  // `parse` requires the booking date and a signed amount on every row, so a column that holds them
  // has to have them all
  let isFull = (index: number) => values[index].length === body.length
  // The columns named as the amount that `parse` would refuse: ones that don't hold amounts, or
  // have a blank
  let refused: number[] = []

  // A column named only `Amount` is the amount before one with a longer name, such as `Fee amount`,
  // and two of them can't be told apart
  let isExactAmount = (index: number) => AMOUNT.includes(names[index])
  if (all.filter(isExactAmount).length > 1) {
    throw new ParseError(`Expected one column named as the amount, got several ${where}`, {
      type: 'line',
      line,
    })
  }
  let byAmountName = [
    ...usable.filter(isExactAmount),
    ...usable.filter((index) => !isExactAmount(index)),
  ]

  for (let [role, kind, pattern] of NAMES) {
    for (let index of role === 'amount' ? byAmountName : usable) {
      if (taken.has(index) || !matches(names[index], pattern)) continue
      let full = isFull(index) || (role !== 'booking_date' && role !== 'amount')
      if (!fits(kind, index) || !full) {
        if (role === 'amount') refused.push(index)
        continue
      }
      if (found.has(role) && role !== 'counterparty_address') continue
      take(role, index)
    }
  }

  // A column without a name can still be read for its values. One whose name another column has is
  // left out, as that name says what it holds, such as two balances, but not which is which.
  let free = () =>
    all.filter((index) => !taken.has(index) && (names[index] === '' || byName.has(index)))

  if (!found.has('booking_date')) {
    let index = free().find((index) => isDate(index) && isFull(index))
    if (index !== undefined) take('booking_date', index)
  }

  let amount: Columns['amount'] | null = null
  let one = (role: Role) => found.get(role)?.[0]

  // Without another column named as the amount, nor named credits and debits, a column named as the
  // amount that `parse` would refuse is still the amount, unless it's taken as something else, such
  // as `Amount currency`. Taking another column's numbers instead, such as a fee's, would book the
  // wrong money.
  // A column named only `Amount` is the amount, also when a longer name such as `Fee amount` fills
  // every row.
  let index =
    refused.find((index) => AMOUNT.includes(names[index])) ??
    (one('amount') === undefined && !(found.has('credit') && found.has('debit'))
      ? refused.find((index) => !taken.has(index))
      : undefined)
  if (index !== undefined) {
    if (values[index].length > 0 && !isAmount(index)) {
      let row = body.find((row) => {
        let value = row.cells[index].trim()
        return value !== '' && !isAmountIn(value, decimal.mark)
      })
      throw new ParseError(
        `Expected amounts with the decimal mark of the others in column ${index + 1}, which is named as the amount, on line ${row?.line ?? line}`,
        { type: 'line', line: row?.line ?? line }
      )
    }
    let row = body.find((row) => row.cells[index].trim() === '')
    throw new ParseError(
      `Expected an amount in column ${index + 1}, which is named as the amount, on line ${row?.line ?? line}`,
      { type: 'line', line: row?.line ?? line }
    )
  }

  let hasMinus = (index: number) =>
    values[index].some((value) => parseDecimalAmount(value, { decimal: decimal.mark }) < 0)
  // As written, so `-0,00` has a sign too
  let hasSign = (index: number) =>
    values[index].some((value) => value.charCodeAt(0) === PLUS || value.charCodeAt(0) === MINUS)
  // The columns `parse` reads the amount from: one signed amount, or a credit and a debit
  let money: number | [number, number] | undefined
  let named = one('amount')
  let credit = one('credit')
  let debit = one('debit')
  if (named !== undefined) {
    money = named
    amount = ref(named)
  } else if (credit !== undefined && debit !== undefined) {
    money = [credit, debit]
    amount = { credit: ref(credit), debit: ref(debit) }
  } else {
    // In a file with a header, a column without a name is never the amount, as it could as well be
    // a balance or a fee, which would book the wrong money. The user can still map it by position.
    let amounts = free().filter(
      (index) => isAmount(index) && (header === null || byName.has(index))
    )
    // Two columns of which each row fills one are money in and out: the one with minuses goes out,
    // or else the first, as in `Debit;Credit` and `Paid out,Paid in`.
    //
    // The rows a column fills, as `1` and `0`, so the column that fills the other rows is one
    // lookup away instead of a comparison with every other column.
    let filled = (index: number, empty: string, value: string) =>
      body.map((row) => (row.cells[index].trim() === '' ? empty : value)).join('')
    // Money in is never negative, so two columns that both have minuses aren't in and out. So the
    // columns that fill each pattern of rows are listed twice, all of them and those without
    // minuses, in order. A search only ever looks further in them than the one before, because it
    // looks for a column after its own, so each list is read once.
    let negative = new Map(amounts.map((index) => [index, hasMinus(index)]))
    type Bucket = { indexes: number[]; at: number }
    let anyByRows = new Map<string, Bucket>()
    let positiveByRows = new Map<string, Bucket>()
    let add = (byRows: Map<string, Bucket>, key: string, index: number) => {
      let bucket = byRows.get(key)
      if (bucket) bucket.indexes.push(index)
      else byRows.set(key, { indexes: [index], at: 0 })
    }
    let after = (bucket: Bucket | undefined, first: number) => {
      if (bucket === undefined) return undefined
      while (bucket.at < bucket.indexes.length && bucket.indexes[bucket.at] <= first) {
        bucket.at += 1
      }
      return bucket.indexes[bucket.at]
    }
    for (let index of amounts) {
      let key = filled(index, '0', '1')
      add(anyByRows, key, index)
      if (!negative.get(index)) add(positiveByRows, key, index)
    }
    let pair: [number, number] | undefined
    for (let first of amounts) {
      let byRows = negative.get(first) ? positiveByRows : anyByRows
      let second = after(byRows.get(filled(first, '1', '0')), first)
      if (second !== undefined) {
        pair = [first, second]
        break
      }
    }
    if (pair) {
      let [first, second] = pair
      let [debit, credit] = negative.get(second) ? [second, first] : [first, second]
      take('debit', debit)
      take('credit', credit)
      money = [credit, debit]
      amount = { credit: ref(credit), debit: ref(debit) }
    } else {
      // A signed amount has minuses and cents, unlike a running balance or a number that counts
      // the rows
      let best: { index: number; score: number } | null = null
      for (let index of amounts.filter(isFull)) {
        let score =
          (values[index].some((value) => value.startsWith('-')) ? 2 : 0) +
          (values[index].some((value) => value.includes(decimal.mark)) ? 1 : 0)
        if (score > 0 && (best === null || score > best.score)) best = { index, score }
      }
      if (best !== null) {
        take('amount', best.index)
        money = best.index
        amount = ref(best.index)
      }
    }
  }

  // A column of `Debit` and `Credit` says which way an amount went. An amount whose sign says
  // otherwise, or that has no sign next to a `Debit`, would be booked as money in while it went out.
  // Every such column is checked, because a reference can hold those words as well. A column of only
  // `D` or only `C` can be a code of something else, unless it's named after both directions, such
  // as `Debit/Credit`. Then every value has to be a direction.
  let directions = all.filter((index) => {
    let column = values[index].map(normalize)
    if (isDirectionName(names[index])) {
      let row = body.find((row) => {
        let value = normalize(row.cells[index])
        return value !== '' && !DIRECTIONS.has(value)
      })
      if (row !== undefined) {
        throw new ParseError(
          `Expected debit or credit in column ${index + 1}, which says whether an amount goes in or out, on line ${row.line}`,
          { type: 'line', line: row.line }
        )
      }
      return true
    }
    return (
      column.length > 0 &&
      column.every((value) => DIRECTIONS.has(value)) &&
      (column.some((value) => value.length > 1) || new Set(column).size > 1)
    )
  })
  // The sign `parse` gives each row: of the amount, or + for a credit and - for a debit
  let signOf = (row: Row, index: number) => {
    let value = row.cells[index].trim()
    return value === '' ? 0 : Math.sign(parseDecimalAmount(value, { decimal: decimal.mark }))
  }
  // An amount without a sign next to a column of `Debit` and `Credit` takes its direction from that
  // column, when it writes each direction one way on every row, as `parse` reads every row. A plus
  // says the amount is a credit, so another column doesn't decide that. Only a column without a
  // role, or the one taken as the description, which a column of directions doesn't describe, can be
  // it: a reference with those words is no direction.
  let indicated: { value: number; indicator: number } | undefined
  if (typeof money === 'number' && !hasSign(money)) {
    let value = money
    let description = found.get('description') ?? []
    // A name of another role, such as a second reference, says it isn't the direction, unless it's
    // named after both directions. A name another column has never is, even `Debit/Credit`, as
    // it doesn't say which of the two to read.
    let isShared = (index: number) => names[index] !== '' && !byName.has(index)
    let isOther = (index: number) =>
      NAMES.some(([role, , name]) => role !== 'description' && matches(names[index], name))
    let candidates = directions
      .filter((index) => !taken.has(index) || description.includes(index))
      .filter((index) => !isShared(index) && (isDirectionName(names[index]) || !isOther(index)))
      // A column named after both directions, such as `Debit/Credit`, comes first
      .sort((a, z) => Number(isDirectionName(names[z])) - Number(isDirectionName(names[a])))
    for (let index of candidates) {
      let spellings = new Map<number, Set<string>>([
        [1, new Set()],
        [-1, new Set()],
      ])
      let complete = body.every((row) => {
        let written = row.cells[index].trim()
        let direction = DIRECTIONS.get(normalize(written))
        spellings.get(direction ?? 0)?.add(written)
        return direction !== undefined
      })
      let [credit] = spellings.get(1)!
      let [debit] = spellings.get(-1)!
      if (complete && spellings.get(1)!.size === 1 && spellings.get(-1)!.size === 1) {
        indicated = { value, indicator: index }
        taken.add(index)
        let rest = description.filter((other) => other !== index)
        if (rest.length > 0) found.set('description', rest)
        else found.delete('description')
        amount = { value: ref(value), indicator: { column: ref(index), credit, debit } }
        break
      }
    }
  }

  if (money !== undefined) {
    for (let row of body) {
      let sign =
        indicated !== undefined
          ? signOf(row, indicated.value) === 0
            ? 0
            : (DIRECTIONS.get(normalize(row.cells[indicated.indicator])) ?? 0)
          : typeof money === 'number'
            ? signOf(row, money)
            : signOf(row, money[0]) !== 0
              ? 1
              : signOf(row, money[1]) !== 0
                ? -1
                : 0
      if (sign === 0) continue
      for (let index of directions) {
        let direction = DIRECTIONS.get(normalize(row.cells[index]))
        if (direction !== undefined && direction !== sign) {
          throw new ParseError(
            `Expected the sign of the amount to agree with column ${index + 1}, which says whether it goes in or out, on line ${row.line}`,
            { type: 'line', line: row.line }
          )
        }
      }
    }
  }

  if (!found.has('currency')) {
    let index = free().find((index) => values[index].length > 0 && values[index].every(isCurrency))
    if (index !== undefined) take('currency', index)
  }

  if (!found.has('description')) {
    // The longest text describes a transaction
    let longest: { index: number; length: number } | null = null
    for (let index of free()) {
      if (values[index].length === 0 || !values[index].every(hasLetter)) {
        continue
      }
      let length = values[index].join('').length / values[index].length
      if (longest === null || length > longest.length) longest = { index, length }
    }
    if (longest !== null) take('description', longest.index)
  }

  // Without quoting the header, because it's a guess, and could be a row of someone's payments
  let bookingDate = one('booking_date')
  if (bookingDate === undefined) {
    throw new ParseError(
      `Expected a column with dates ${where}, which has ${cells.length} columns`,
      { type: 'line', line }
    )
  }
  // A first row with an amount where the header names the amount is a transaction, not a header,
  // and so is one with an amount anywhere and no name for the date, such as a first transaction
  // without its date. Its amount can be the only debit, or have the other decimal mark. A name for
  // the date that's written like one is a transaction with a date that doesn't exist, such as
  // `31/02/2026`. Before looking for the amount, as the row can hold the only one of its column. A
  // header the app gives is the header, as the user said so.
  let isAmountLike = (cell: string) => isAmountIn(cell.trim(), ',') || isAmountIn(cell.trim(), '.')
  let moneyColumns = money === undefined ? [] : typeof money === 'number' ? [money] : money
  let dateName = cells[bookingDate].trim()
  if (
    header !== null &&
    given.header === undefined &&
    (moneyColumns.some((index) => isAmountLike(cells[index])) ||
      DATE_FORMATS.some((format) => hasDateShape(dateName, format)) ||
      (dateName === '' && cells.some(isAmountLike)))
  ) {
    throw new ParseError(`Expected a header with column names on line ${line}`, {
      type: 'line',
      line,
    })
  }
  if (amount === null) {
    throw new ParseError(
      `Expected a column with amounts ${where}, which has ${cells.length} columns`,
      { type: 'line', line }
    )
  }

  let name = (role: Role) => {
    let index = one(role)
    return index === undefined ? undefined : ref(index)
  }
  let columns: Columns = { booking_date: name('booking_date')!, amount }
  for (let role of [
    'value_date',
    'currency',
    'balance',
    'account',
    'statement',
    'bank_reference',
    'counterparty_name',
    'counterparty_account',
    'counterparty_bic',
    'description',
    'communication',
    'structured_communication',
  ] as const) {
    let value = name(role)
    if (value !== undefined) columns[role] = value
  }
  let address = found.get('counterparty_address')
  if (address) columns.counterparty_address = address.map(ref)

  // Every date column has to read with the same format
  let formats = DATE_FORMATS.filter((format) =>
    [bookingDate, one('value_date')].every(
      (index) => index === undefined || values[index].length === 0 || dates[index].includes(format)
    )
  )
  if (formats.length === 0) {
    throw new ParseError(
      `Expected the columns ${label(name('booking_date')!)} and ${label(name('value_date')!)} to have dates in the same format`,
      null
    )
  }
  // A copy, so an app that changes the guess doesn't change the next one
  let date = { ...formats[0] }

  let assumed: Guess['assumed'] = []
  // `parseDate` reads a 2-digit year at the end only, so a column without a 4-digit year could have
  // the year first instead, as in `26-12-27`
  let dateValues = [bookingDate, one('value_date')].flatMap((index) =>
    index === undefined ? [] : values[index]
  )
  if (
    formats.some((format) => format.order !== date.order) ||
    !dateValues.some((value) => hasLongYear(value, date))
  ) {
    assumed.push('date')
  }
  if (!decimal.certain) assumed.push('decimal')

  let options: RowOptions = { decimal: decimal.mark, date, columns }
  // A column by its position counts in the header that was guessed, and a line above the header can
  // have the same names, so `parse` is told the header's line instead of finding another one
  if (
    given.header !== undefined ||
    header === null ||
    header.line > 1 ||
    Object.values(columns).some(hasPosition)
  ) {
    options.header = header?.line ?? null
  }
  // So `parse` leaves out the rows `guess` left out. A copy, as the date format is.
  if (given.skip !== undefined) options.skip = [...given.skip]
  return { options, assumed }
}

export type Layout = {
  delimiter: Delimiter
  // The line of the header, or `null` for a file without one
  header: number | null
}

// How to split a file into its rows and which of them is the header, which `guess` works out
// first. An app can show the rows with it when `guess` finds no date or amount among them.
export function guessLayout(input: string | Uint8Array, given: Given = {}): Layout {
  checkLines(given)
  let { delimiter, header } = findLayout(textSources(toText(input), given), given, 'a CSV file')
  return { delimiter, header: header?.line ?? null }
}

export type RowLayout = Omit<Layout, 'delimiter'>

// As `guessLayout`, for rows that are already split: which of them is the header
export function guessRowsLayout(rows: Row[], given: RowGiven = {}): RowLayout {
  checkLines(given)
  let { header } = findLayout(rowSources(rows), given, 'rows')
  return { header: header?.line ?? null }
}

// Reads one row at a time, with the line the next one starts on and whether every row is read
type Reader = { next(): Row | null; readonly line: number; readonly done: boolean }

// The ways to split a file into rows: with the delimiter given, or with each of them. Only one given
// has to read, as `parse` would throw the same.
function textSources(text: string, given: Given) {
  let delimiters = given.delimiter === undefined ? DELIMITERS : [given.delimiter]
  return {
    strict: given.delimiter !== undefined,
    sources: delimiters.map((delimiter) => ({
      delimiter,
      open: (): Reader => new RowReader(text, delimiter),
    })),
  }
}

// Rows that are already split, which `parseRows` reads as they are
function rowSources(rows: Row[]) {
  let open = (): Reader => {
    let i = 0
    return {
      next: () => rows[i++] ?? null,
      get line() {
        return i < rows.length ? rows[i].line : (rows.at(-1)?.line ?? 0) + 1
      },
      get done() {
        return i >= rows.length
      },
    }
  }
  return { strict: true, sources: [{ delimiter: null, open }] }
}

// The delimiter and the number of fields of the rows that hold the most fields together. The
// header is the first of those rows, or the first that names a date and an amount below padding, so
// the summary some banks write above it is left out, even when it has more lines than the table, as
// Belfius's filters can. What the app gives is taken as it is, and the lines it skips are left out,
// as `parse` leaves them out.
function findLayout<D>(
  { strict, sources }: { strict: boolean; sources: { delimiter: D; open: () => Reader }[] },
  given: RowGiven,
  what: string
) {
  let skip = new Set(given.skip)
  // As `parse` throws on them, so a guess doesn't give options it refuses
  let below = given.header !== null
  let refuse = (line: number) => {
    throw new ParseError(
      `Expected a row${below ? ' below the header' : ''} that starts on line ${line} to skip`,
      { type: 'line', line }
    )
  }
  for (let line of [...skip].sort((a, z) => a - z)) {
    if (typeof given.header === 'number' && line <= given.header) refuse(line)
  }

  type Read = { delimiter: D; all: Row[]; rows: Row[]; read: number; complete: boolean }
  let best: (Read & { width: number; fields: number }) | null = null
  let found = false
  for (let { delimiter, open } of sources) {
    let read: Read
    try {
      read = { delimiter, ...readSample(open(), skip, given.header) }
    } catch (error) {
      if (strict) throw error
      continue
    }

    // A header the app gives has to split, and the lines above it don't say how the table does
    let from = 0
    if (typeof given.header === 'number') {
      let header = read.all.find((row) => row.line === given.header)
      if (header === undefined) continue
      found = true
      if (header.cells.length < 2) continue
      from = read.rows.indexOf(header)
    }
    let fields = new Map<number, number>()
    for (let { cells } of read.rows.slice(from)) {
      if (cells.length < 2) continue
      let total = (fields.get(cells.length) ?? 0) + cells.length
      fields.set(cells.length, total)
      if (
        best === null ||
        total > best.fields ||
        (total === best.fields && cells.length > best.width)
      ) {
        best = { ...read, width: cells.length, fields: total }
      }
    }
  }
  if (typeof given.header === 'number' && !found) {
    throw new ParseError(`Expected a row that starts on line ${given.header} as the header`, {
      type: 'line',
      line: given.header,
    })
  }
  if (best === null) throw new ParseError(`Expected ${what} with at least two columns`, null)

  let { delimiter, all, rows, read, complete, width: widest } = best
  let header: Row | null
  let at: number
  if (typeof given.header === 'number') {
    at = rows.findIndex((row) => row.line === given.header)
    header = rows[at]
  } else if (given.header === null) {
    // As `parse` reads it: every row has as many fields as the first one with a value
    at = rows.findIndex((row) => !isBlankRow(row))
    header = null
  } else {
    let wide = rows.filter((row) => row.cells.length === widest)
    // Lines above the table can have as many fields as its header, as Belfius pads its filters
    // with `;`. They're skipped only up to a row without a date that names a date and an amount
    // column, so a header or a transaction is never taken for padding.
    let named: Row | undefined
    for (let row of wide) {
      if (!hasDate(row) && namesDateAndAmount(row)) {
        named = row
        break
      }
      if (!isBlankRow(row) && !isPadding(row)) break
    }
    let first = named ?? wide[0]
    at = rows.indexOf(first)
    // A first row with a date is a transaction, so the file has no header. Its rows then have to
    // start on the first line, as `parse` reads every row of a file without a header.
    let isData = hasDate(first)
    // Blank lines above the rows don't count, as `parse` leaves them out
    if (isData && rows.slice(0, at).some((row) => !isBlankRow(row)))
      throw new ParseError(`Expected a header with column names on line ${first.line}`, {
        type: 'line',
        line: first.line,
      })
    header = isData ? null : first
  }

  // A line to skip has to start a row below the header. One past the rows read can still be one.
  below = header !== null
  let starts = new Set(all.map((row) => row.line))
  for (let line of [...skip].sort((a, z) => a - z)) {
    if (
      (header !== null && line <= header.line) ||
      (!starts.has(line) && (complete || line < read))
    ) {
      refuse(line)
    }
  }

  let width = header?.cells.length ?? rows[at]?.cells.length ?? 0
  if (width < 2) {
    throw new ParseError(`Expected ${what} with at least two columns`, null)
  }
  let body = rows
    .slice(header === null ? at : at + 1)
    .filter((row) => row.cells.length === width && !isBlankRow(row))
  return { delimiter, header, body, width }
}

// The rows up to the given header, and `SAMPLE` rows not to skip after it, in `rows`. `all` has the
// skipped ones too, `read` the line every line above is read to, and `complete` whether that's the
// whole file.
function readSample(reader: Reader, skip: Set<number>, header?: number | null) {
  let all: Row[] = []
  let rows: Row[] = []
  let sampled = 0
  while (sampled < SAMPLE) {
    let row = reader.next()
    if (row === null) break
    all.push(row)
    if (skip.has(row.line)) continue
    rows.push(row)
    if (typeof header !== 'number' || row.line > header) sampled++
  }
  return { all, rows, read: reader.line, complete: reader.done }
}

function isBlankRow(row: Row) {
  return row.cells.every((cell) => cell.trim() === '')
}

function hasDate(row: Row) {
  return row.cells.some((cell) => isDateCell(cell.trim()))
}

// A line of filters such as `Laatste saldo;1.234,56 EUR;;;;;;;;;;;;;`: a label, then nothing or a
// value with a digit, such as a date or an amount, and then only empty cells. A filter on a name or
// a communication is text, and stops the search, as it can't be told apart from a transaction. In
// a table of two columns, only a label with nothing after it is, such as a title above a sheet's
// table, as `Koffie;1,50` could be a transaction.
function isPadding(row: Row) {
  let [label, value] = row.cells.map((cell) => cell.trim())
  if (row.cells.length < 2 || !hasLetter(label) || isDateCell(label)) return false
  if (row.cells.length === 2 && value !== '') return false
  let digit = false
  for (let i = 0; i < value.length; i++) if (isDigit(value.charCodeAt(i))) digit = true
  if (value !== '' && !digit) return false
  return row.cells.slice(2).every((cell) => cell.trim() === '')
}

function isDateCell(value: string) {
  return DATE_FORMATS.some((format) => isDateIn(value, format))
}

const DATES = new Set<Role>(['booking_date', 'value_date'])
const AMOUNTS = new Set<Role>(['amount', 'credit', 'debit'])

// A cell that `NAMES` reads as a date and another as an amount, without a balance counting as one
function namesDateAndAmount(row: Row) {
  let roles = row.cells.map((cell) => {
    let name = normalize(cell)
    return NAMES.find(([, , pattern]) => matches(name, pattern))?.[0]
  })
  return (
    roles.some((role) => role && DATES.has(role)) && roles.some((role) => role && AMOUNTS.has(role))
  )
}

// The last mark in an amount is its decimal mark when the other one comes before it, or when it's
// followed by other than 3 digits: `1.234,56` and `12,5` say comma. `1.234` could be either, and
// `1.234.567` says the point separates thousands.
function guessDecimal(values: string[]): { mark: DecimalMark; certain: boolean } {
  let votes = { ',': 0, '.': 0 }
  for (let value of values) {
    let mark = readMarks(value)
    if (mark !== null) votes[mark]++
  }
  if (votes['.'] > votes[',']) return { mark: '.', certain: true }
  return { mark: ',', certain: votes[','] > votes['.'] }
}

// The decimal mark an amount says it uses, or `null` when it's no amount or could have either
function readMarks(value: string): DecimalMark | null {
  let i = 0
  let first = value.charCodeAt(0)
  if (first === PLUS || first === MINUS) i++
  if (!isDigit(value.charCodeAt(i))) return null

  let commas = 0
  let points = 0
  let last = -1
  for (; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === COMMA) {
      commas++
      last = i
    } else if (code === POINT) {
      points++
      last = i
    } else if (
      !isDigit(code) &&
      code !== SPACE &&
      code !== NO_BREAK_SPACE &&
      code !== NARROW_NO_BREAK_SPACE
    ) {
      return null
    }
  }
  if (last === -1) return null

  let mark: DecimalMark = value.charCodeAt(last) === COMMA ? ',' : '.'
  let other: DecimalMark = mark === ',' ? '.' : ','
  let says: DecimalMark | null
  if (commas > 0 && points > 0) says = mark
  else if (commas + points > 1) says = other
  // `1.234` could be either, but `1234.567` can't group thousands: a group has at most 3 digits
  else says = value.length - last - 1 === 3 && digitsBefore(value, last) <= 3 ? null : mark

  // Only when it's an amount with that mark, so `01.02.26` doesn't say comma, since its points
  // don't separate groups of 3 digits
  return says !== null && isAmountIn(value, says) ? says : null
}

function digitsBefore(value: string, end: number) {
  let count = 0
  for (let i = 0; i < end; i++) if (isDigit(value.charCodeAt(i))) count++
  return count
}

// A name that holds money as `NAMES` reads it, or one it doesn't know. The first name that fits a
// role is the one `guess` reads, so `Bedrag in munt` is an amount and not a currency.
function isMoneyName(name: string) {
  let first = NAMES.find(([, , pattern]) => matches(name, pattern))
  return first === undefined || first[1] === 'amount'
}

// Throwing costs more than the rest of `guess` for a wide file of text, so a value that doesn't
// start like a number isn't parsed
function isAmountIn(value: string, decimal: DecimalMark) {
  let first = value.charCodeAt(0)
  let digit = first === PLUS || first === MINUS ? value.charCodeAt(1) : first
  return isDigit(digit) && reads(() => parseDecimalAmount(value, { decimal }))
}

// Whether one of the date's 3 parts has 4 digits, which only a year can have
function hasLongYear(value: string, { separator }: DateFormat) {
  let length = 0
  for (let i = 0; i <= value.length; i++) {
    if (i < value.length && value[i] !== separator) {
      length++
      continue
    }
    if (length === 4) return true
    length = 0
  }
  return false
}

// Only digits and the format's 2 separators can be a date, which is checked first for the same
// reason
function isDateIn(value: string, format: DateFormat) {
  return hasDateShape(value, format) && reads(() => parseDate(value, format))
}

// Written like a date, even one that doesn't exist, such as `31/02/2026`
function hasDateShape(value: string, format: DateFormat) {
  let separator = format.separator.charCodeAt(0)
  let separators = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === separator) separators++
    else if (!isDigit(code)) return false
  }
  return separators === 2
}

// How an error names a column: its name in quotes, or its position counted from 1
function label(column: Column) {
  return typeof column === 'string' ? quote(column) : `${column + 1}`
}

function hasPosition(value: Columns[keyof Columns]): boolean {
  if (value === undefined || typeof value === 'string') return false
  if (typeof value === 'number') return true
  if (Array.isArray(value)) return value.some(hasPosition)
  if ('indicator' in value) return hasPosition(value.value) || hasPosition(value.indicator.column)
  return hasPosition(value.credit) || hasPosition(value.debit)
}

// Lowercase and without accents, so `Libellé` reads as `libelle`. NFD writes an accented letter as
// the letter followed by its accents, which are in the Combining Diacritical Marks block.
function normalize(name: string) {
  let decomposed = name.trim().toLowerCase().normalize('NFD')
  let result = ''
  for (let i = 0; i < decomposed.length; i++) {
    let code = decomposed.charCodeAt(i)
    if (code < 0x0300 || code > 0x036f) result += decomposed[i]
  }
  return result
}

function reads(read: () => unknown) {
  try {
    read()
    return true
  } catch {
    return false
  }
}
