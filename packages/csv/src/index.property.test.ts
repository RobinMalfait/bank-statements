import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { ParseError } from '@robinmalfait/bank-statement-core'
import { parseError } from '@robinmalfait/bank-statement-core/testing'
import {
  decode,
  guess,
  guessLayout,
  guessRows,
  guessRowsLayout,
  parse,
  parseRows,
  readRows,
  toStatements,
  type Columns,
  type DateFormat,
  type Options,
} from '.'

// Writes a file the way RFC 4180 describes it, independent of the reader: a field that holds the
// delimiter, a quote or a line break is quoted, and a quote inside it doubled. Other fields are
// quoted at random, as some tools quote every field.
function write(rows: string[][], delimiter: string, quoteAll: boolean[], newline: string) {
  let lines = rows.map((row, y) =>
    row
      .map((cell, x) => {
        let quote =
          quoteAll[(y + x) % quoteAll.length] ||
          (row.length === 1 && cell === '') ||
          cell.includes(delimiter) ||
          /["\r\n]/.test(cell)
        return quote ? `"${cell.replaceAll('"', '""')}"` : cell
      })
      .join(delimiter)
  )
  return lines.join(newline) + newline
}

// The 1-based line each row starts on, counted from what was written. In a file of CR lines, a CR,
// an LF and a CRLF in a quoted field each start a line, and in the others only an LF does.
function startLines(text: string, newline: string, rows: number) {
  let lines = [1]
  let line = 1
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    let char = text[i]
    if (char === '"') quoted = !quoted
    let isBreak =
      newline === '\r' ? char === '\n' || (char === '\r' && text[i + 1] !== '\n') : char === '\n'
    if (isBreak) {
      line++
      if (!quoted) lines.push(line)
    }
  }
  return lines.slice(0, rows)
}

let delimiter = fc.constantFrom<Options['delimiter']>(';', ',', '\t', '|')
let newline = fc.constantFrom('\n', '\r\n', '\r')

let date = fc
  .date({ min: new Date('1000-01-01'), max: new Date('9999-12-31'), noInvalidDate: true })
  .map((value) => ({
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    iso: value.toISOString().slice(0, 10),
  }))

let dateFormat = fc.record<DateFormat>({
  order: fc.constantFrom('DMY', 'MDY', 'YMD'),
  separator: fc.constantFrom('/', '.', '-'),
})

function formatDate(
  { year, month, day }: { year: number; month: number; day: number },
  { order, separator }: DateFormat,
  pad: boolean
) {
  let fields = {
    D: pad ? `${day}`.padStart(2, '0') : `${day}`,
    M: pad ? `${month}`.padStart(2, '0') : `${month}`,
    Y: `${year}`,
  }
  return [...order].map((field) => fields[field as 'D' | 'M' | 'Y']).join(separator)
}

// Thousandths, written with a decimal mark and an optional thousands separator
let amount = fc.integer({ min: -(10 ** 12), max: 10 ** 12 })

function formatAmount(thousandths: number, decimal: ',' | '.', group: string, plus: boolean) {
  let sign = thousandths < 0 ? '-' : plus ? '+' : ''
  let digits = `${Math.abs(thousandths)}`.padStart(4, '0')
  let whole = digits.slice(0, -3)
  let fraction = digits.slice(-3).replace(/0$/, '')
  let grouped = ''
  for (let i = whole.length; i > 0; i -= 3) {
    grouped = whole.slice(Math.max(0, i - 3), i) + (grouped === '' ? '' : group + grouped)
  }
  return `${sign}${grouped}${fraction === '' ? '' : decimal + fraction}`
}

it('reads back every field that was written, on the line it starts on', async () => {
  await fc.assert(
    fc.property(
      delimiter,
      newline,
      fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
      fc.array(fc.array(fc.string({ unit: 'grapheme', maxLength: 8 }), { maxLength: 4 }), {
        maxLength: 10,
      }),
      fc.boolean(),
      (delimiter, newline, quoteAll, extra, bom) => {
        let width = Math.max(0, ...extra.map((row) => row.length))
        let header = ['Datum', 'Bedrag', ...Array.from({ length: width }, (_, i) => `Column ${i}`)]
        let rows = extra.map((row) => [
          '01/02/2026',
          '1',
          ...Array.from({ length: width }, (_, i) => row[i] ?? ''),
        ])
        let text = write([header, ...rows], delimiter, quoteAll, newline)

        let table = parse((bom ? '﻿' : '') + text, {
          delimiter,
          decimal: ',',
          date: { order: 'DMY', separator: '/' },
          columns: { booking_date: 'Datum', amount: 'Bedrag' },
        })

        expect(table.header).toEqual(header)
        expect(table.transactions.map((row) => row.cells)).toEqual(rows)
        expect(table.transactions.map((row) => row.line)).toEqual(
          startLines(text, newline, rows.length + 1).slice(1)
        )

        // The rows an app shows, split the same way
        let lines = startLines(text, newline, rows.length + 1)
        expect(readRows((bom ? '﻿' : '') + text, delimiter)).toEqual(
          [header, ...rows].map((cells, i) => ({ line: lines[i], cells }))
        )
      }
    )
  )
})

it('reads every amount and date as it was written', async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom<',' | '.'>(',', '.'),
      fc.constantFrom('', 'other', ' ', ' ', ' '),
      dateFormat,
      fc.array(
        fc.record({ booking: date, value: date, amount, balance: amount, plus: fc.boolean() }),
        { minLength: 1, maxLength: 10 }
      ),
      fc.boolean(),
      (decimal, group, format, transactions, pad) => {
        let thousands = group === 'other' ? (decimal === ',' ? '.' : ',') : group
        let rows = transactions.map((transaction) => [
          formatDate(transaction.booking, format, pad),
          formatDate(transaction.value, format, !pad),
          formatAmount(transaction.amount, decimal, thousands, transaction.plus),
          formatAmount(transaction.balance, decimal, thousands, false),
        ])
        let text = write([['Date', 'Value', 'Amount', 'Balance'], ...rows], ';', [false], '\n')

        let table = parse(text, {
          delimiter: ';',
          decimal,
          date: format,
          columns: {
            booking_date: 'Date',
            value_date: 'Value',
            amount: 'Amount',
            balance: 'Balance',
          },
        })

        expect(
          table.transactions.map(({ booking_date, value_date, amount, balance }) => ({
            booking_date,
            value_date,
            amount,
            balance,
          }))
        ).toEqual(
          transactions.map(({ booking, value, amount, balance }) => ({
            booking_date: booking.iso,
            value_date: value.iso,
            amount,
            balance,
          }))
        )
      }
    )
  )
})

// index-windows-1252 of the WHATWG Encoding Standard for 0x80 to 0x9F. Every other byte is the code
// point of the same value. Written out instead of read with `TextDecoder`, which `decode` uses.
// prettier-ignore
const WINDOWS_1252 = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
]

it('reads valid UTF-8 as UTF-8, and anything else as Windows-1252', async () => {
  let utf8 = new TextDecoder('utf-8', { fatal: true })
  let windows1252 = {
    decode: (bytes: Uint8Array) =>
      Array.from(bytes, (byte) =>
        String.fromCharCode(byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252[byte - 0x80] : byte)
      ).join(''),
  }

  await fc.assert(
    fc.property(
      fc.oneof(
        fc.uint8Array({ maxLength: 50 }),
        // Every byte of 0x80 to 0x9F, which is where Windows-1252 differs from ISO-8859-1
        fc.uint8Array({ min: 0x80, max: 0xff, maxLength: 50 }),
        fc.string({ unit: 'grapheme' }).map((text) => new TextEncoder().encode(text))
      ),
      (bytes) => {
        let expected: string
        try {
          expected = utf8.decode(bytes)
        } catch {
          expected = windows1252.decode(bytes)
        }
        if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
          return
        }
        if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) {
          expect(() => decode(bytes)).toThrow('UTF-16')
          return
        }
        expect(decode(bytes)).toBe(expected)
      }
    )
  )
})

// The names banks give their columns, from the exports of Belgian banks and a few others
let NAMES = {
  booking_date: ['Datum', 'Boekingsdatum', 'Uitvoeringsdatum', 'Date', 'Buchungstag'],
  value_date: ['Valutadatum', 'Date valeur', 'Value date', 'Wertstellung'],
  amount: ['Bedrag', 'Montant', 'Amount', 'Betrag'],
  pair: [
    ['credit', 'debet'],
    ['Crédit', 'Débit'],
    ['Money in', 'Money out'],
    ['Haben', 'Soll'],
  ],
  currency: ['Munt', 'Devies', 'Devise', 'Currency', 'Währung'],
  balance: ['Saldo', 'Solde', 'Balance', 'Kontostand'],
  counterparty_name: [
    'Naam tegenpartij',
    'Naam van de tegenpartij',
    'Contrepartie',
    'CounterpartyName',
    'Empfänger',
  ],
  counterparty_account: [
    'Rekening tegenpartij',
    'Compte contrepartie',
    'CounterpartyAccount',
    'Gegenkonto',
  ],
  communication: ['Mededeling', 'Vrije mededeling', 'Communication', 'Bericht', 'Verwendungszweck'],
  description: ['Omschrijving', 'Description', 'Libellé', 'Details'],
}

let words = fc
  .array(fc.stringMatching(/^[A-Z][a-z]{2,8}$/), { minLength: 1, maxLength: 4 })
  .map((words) => words.join(' '))
let iban = fc.stringMatching(/^BE\d{14}$/)

it('guesses the columns that were written, whatever their order and language', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        delimiter,
        decimal: fc.constantFrom<',' | '.'>(',', '.'),
        date: dateFormat,
        names: fc.record({
          booking_date: fc.constantFrom(...NAMES.booking_date),
          value_date: fc.option(fc.constantFrom(...NAMES.value_date)),
          amount: fc.oneof(fc.constantFrom(...NAMES.amount), fc.constantFrom(...NAMES.pair)),
          currency: fc.option(fc.constantFrom(...NAMES.currency)),
          balance: fc.option(fc.constantFrom(...NAMES.balance)),
          counterparty_name: fc.option(fc.constantFrom(...NAMES.counterparty_name)),
          counterparty_account: fc.option(fc.constantFrom(...NAMES.counterparty_account)),
          communication: fc.option(fc.constantFrom(...NAMES.communication)),
          description: fc.option(fc.constantFrom(...NAMES.description)),
        }),
        order: fc.array(fc.nat(), { minLength: 12, maxLength: 12 }),
      }),
      fc.array(
        fc.record({
          booking: date,
          value: date,
          // Cents, written with 2 decimals, so the decimal mark shows
          amount: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }).map((cents) => cents * 10),
          balance: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }).map((cents) => cents * 10),
          currency: fc.constantFrom('EUR', 'USD'),
          counterparty_name: words,
          counterparty_account: iban,
          communication: words,
          description: words,
        }),
        { minLength: 1, maxLength: 10 }
      ),
      (layout, transactions) => {
        // A day after the 12th settles the order of the day and the month
        transactions[0].booking = { year: 2026, month: 1, day: 13, iso: '2026-01-13' }
        transactions[0].value = { year: 2026, month: 1, day: 14, iso: '2026-01-14' }

        let { names } = layout
        let columns: [string, (transaction: (typeof transactions)[number]) => string][] = []
        let money = (thousandths: number) => formatAmount(thousandths, layout.decimal, '', false)
        columns.push([names.booking_date, (row) => formatDate(row.booking, layout.date, true)])
        if (names.value_date) {
          columns.push([names.value_date, (row) => formatDate(row.value, layout.date, true)])
        }
        if (typeof names.amount === 'string') {
          columns.push([names.amount, (row) => money(row.amount)])
        } else {
          let [credit, debit] = names.amount
          columns.push([credit, (row) => (row.amount >= 0 ? money(row.amount) : '')])
          columns.push([debit, (row) => (row.amount < 0 ? money(row.amount) : '')])
        }
        for (let role of [
          'currency',
          'counterparty_name',
          'counterparty_account',
          'communication',
          'description',
        ] as const) {
          let name = names[role]
          if (name) columns.push([name, (row) => row[role]])
        }
        if (names.balance) columns.push([names.balance, (row) => money(row.balance)])

        // Shuffled by the generated order
        let shuffled = columns
          .map((column, i) => ({ column, key: layout.order[i] }))
          .sort((a, b) => a.key - b.key)
          .map(({ column }) => column)

        let text = write(
          [
            shuffled.map(([name]) => name),
            ...transactions.map((row) => shuffled.map(([, cell]) => cell(row))),
          ],
          layout.delimiter,
          [false],
          '\r\n'
        )

        let guessed = guess(text)

        let expected: Columns = {
          booking_date: names.booking_date,
          amount:
            typeof names.amount === 'string'
              ? names.amount
              : { credit: names.amount[0], debit: names.amount[1] },
        }
        for (let role of [
          'value_date',
          'currency',
          'balance',
          'counterparty_name',
          'counterparty_account',
          'communication',
          'description',
        ] as const) {
          let name = names[role]
          if (name) expected[role] = name
        }
        // Without a column named like one, the longest text describes the transaction
        if (!names.description) {
          delete guessed.options.columns.description
        }

        expect(guessed).toEqual({
          options: {
            delimiter: layout.delimiter,
            decimal: layout.decimal,
            date: layout.date,
            columns: expected,
          },
          assumed: [],
        })

        let table = parse(text, guessed.options)
        expect(table.transactions.map((row) => row.amount)).toEqual(
          transactions.map((row) => row.amount)
        )
        expect(table.transactions.map((row) => row.booking_date)).toEqual(
          transactions.map((row) => row.booking.iso)
        )
      }
    )
  )
})

let options: Options = {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: { credit: 'In', debit: 'Out' }, balance: 'Saldo' },
}

// Fails loudly: our own error, with where it went wrong, and never a TypeError
function expectOwnError(read: () => unknown) {
  try {
    read()
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError)
    expect((error as ParseError).message).toMatch(/^Expected /)
    expect(error).toEqual(parseError((error as ParseError).message))
  }
}

it('either parses random input or throws an error that says what it expected', async () => {
  let cell = fc.oneof(
    fc.string({ unit: 'grapheme', maxLength: 6 }),
    fc.constantFrom(
      '',
      '"',
      ';',
      '\n',
      '\r',
      '01/02/2026',
      '31/02/2026',
      '-1,50',
      '1.234,5',
      'Datum',
      'In',
      'Out',
      'Saldo'
    )
  )
  await fc.assert(
    fc.property(fc.array(cell, { maxLength: 40 }), (cells) => {
      let text = cells.join('')
      expectOwnError(() => parse(text, options))
      expectOwnError(() => guess(text))
    })
  )
})

it('either parses a valid file with one character changed or throws an error that says what it expected', async () => {
  let valid = 'Datum;In;Out;Saldo\n01/02/2026;1,50;;10,00\n02/02/2026;;"-2,00";8,00\n'
  await fc.assert(
    fc.property(
      fc.nat({ max: valid.length - 1 }),
      fc.string({ unit: 'grapheme', minLength: 0, maxLength: 1 }),
      (at, replacement) => {
        let text = valid.slice(0, at) + replacement + valid.slice(at + 1)
        expectOwnError(() => parse(text, options))
        expectOwnError(() => guess(text))
      }
    )
  )
})

// The rows of a spreadsheet come split already, and read as the same rows of a CSV file do
it('reads rows that are already split as it reads them from a file', async () => {
  let valid = 'Datum;In;Out;Saldo\n01/02/2026;1,50;;10,00\n\n02/02/2026;;"-2,00";8,00\n'
  let file = fc.oneof(
    fc
      .tuple(fc.nat({ max: valid.length - 1 }), fc.constantFrom('', ';', '\n', 'x', '9', '"'))
      .map(([at, replacement]) => valid.slice(0, at) + replacement + valid.slice(at + 1)),
    fc
      .array(fc.constantFrom('Datum', 'In', 'Out', 'Saldo', '01/02/2026', '1,50', ';', '\n'), {
        maxLength: 30,
      })
      .map((parts) => parts.join(''))
  )
  let lines = fc.record(
    {
      header: fc.constantFrom(undefined, 1, 2),
      skip: fc.array(fc.nat({ max: 5 }), { maxLength: 2 }),
    },
    { requiredKeys: [] }
  )
  await fc.assert(
    fc.property(file, lines, (text, { header, skip }) => {
      let given: Options = { ...options, header, skip: skip?.map((line) => line + 1) }
      let { delimiter, ...rest } = given
      let rows: ReturnType<typeof readRows>
      try {
        rows = readRows(text, delimiter)
      } catch {
        return
      }
      let read = (run: () => unknown) => {
        try {
          return { table: run() }
        } catch (error) {
          return { error }
        }
      }
      expect(read(() => parseRows(rows, rest))).toEqual(read(() => parse(text, given)))
    })
  )
})

// A guess of rows that are already split is the guess of the file they come from, with its delimiter
it('guesses rows that are already split as it guesses them in a file', async () => {
  let valid =
    'Rekening BE68539007547034\n\nDatum;Omschrijving;Bedrag;Af/Bij\n01/02/2026;Koffie;1,50;Af\n\n02/02/2026;Loon;2.000,00;Bij\nTotaal;;2.001,50;\n'
  let file = fc
    .array(
      fc.tuple(fc.nat({ max: valid.length - 1 }), fc.constantFrom('', ';', '\n', 'x', '9', '/')),
      { maxLength: 3 }
    )
    .map((edits) =>
      edits.reduce((text, [at, by]) => text.slice(0, at) + by + text.slice(at + 1), valid)
    )
  let lines = fc.record(
    {
      header: fc.constantFrom(undefined, undefined, 3, null, 1, 4),
      // Mostly the Totaal row on line 7, so most files guess, and lines that start no row
      skip: fc.oneof(
        fc.constant<number[]>([7]),
        fc.constant<number[]>([5, 7]),
        fc.array(fc.nat({ max: 9 }), { maxLength: 2 }).map((skip) => skip.map((l) => l + 1))
      ),
    },
    { requiredKeys: [] }
  )
  // The same error, which names rows instead of a file
  let read = (run: () => unknown) => {
    try {
      return { result: run() }
    } catch (error) {
      if (!(error instanceof ParseError)) throw error
      return {
        error: error.message.replace('Expected rows', 'Expected a CSV file'),
        at: error.location,
      }
    }
  }
  let guessed = 0
  await fc.assert(
    fc.property(file, lines, (text, given) => {
      let rows = readRows(text, ';')
      let fromFile = read(() => {
        let { options, assumed } = guess(text, { ...given, delimiter: ';' })
        let { delimiter: _, ...rest } = options
        return { options: rest, assumed }
      })
      if ('result' in fromFile) guessed++
      expect(read(() => guessRows(rows, given))).toEqual(fromFile)
      expect(read(() => guessRowsLayout(rows, given))).toEqual(
        read(() => ({ header: guessLayout(text, { ...given, delimiter: ';' }).header }))
      )
    }),
    { numRuns: 500 }
  )
  // Not only the errors: the Totaal row needs `skip`, which the lines give most of the time
  expect(guessed).toBeGreaterThan(50)
})

// Belgian account numbers: a bank code and an account, followed by 2 check digits that are the first
// 10 digits modulo 97, or 97 when that's 0. The IBAN's own check digits make the whole number,
// with `BE` as 1114 and moved to the end, leave 1 when divided by 97.
let belgianIban = fc.nat({ max: 10 ** 10 - 1 }).map((value) => {
  let ten = `${value}`.padStart(10, '0')
  let bban = ten + `${value % 97 || 97}`.padStart(2, '0')
  let check = 98n - (BigInt(`${bban}111400`) % 97n)
  return `BE${`${check}`.padStart(2, '0')}${bban}`
})

it('maps every row once, in order, to the statement of its account', async () => {
  await fc.assert(
    fc.property(
      fc.array(belgianIban, { minLength: 1, maxLength: 3 }),
      fc.array(fc.record({ account: fc.nat(), amount, spaced: fc.boolean() }), { maxLength: 20 }),
      (accounts, rows) => {
        let written = rows.map((row) => {
          let iban = accounts[row.account % accounts.length]
          return {
            iban,
            number: row.spaced ? iban.replace(/(.{4})/g, '$1 ').trim() : iban,
            amount: row.amount,
          }
        })
        let text = write(
          [
            ['Rekening', 'Datum', 'Bedrag'],
            ...written.map((row) => [
              row.number,
              '01/02/2026',
              formatAmount(row.amount, ',', '', false),
            ]),
          ],
          ';',
          [false],
          '\n'
        )
        let table = parse(text, {
          delimiter: ';',
          decimal: ',',
          date: { order: 'DMY', separator: '/' },
          columns: { account: 'Rekening', booking_date: 'Datum', amount: 'Bedrag' },
        })

        let statements = toStatements(table, { currency: 'EUR' })

        // Rows of the same account written in two ways are one statement, with the number as its
        // first row writes it
        let ibans = [...new Set(written.map((row) => row.iban))]
        expect(statements.map((statement) => statement.account.iban)).toEqual(ibans)
        for (let statement of statements) {
          let expected = written.filter((row) => row.iban === statement.account.iban)
          expect(statement.account.number).toBe(expected[0].number)
          expect(statement.transactions.map((transaction) => transaction.amount)).toEqual(
            expected.map((row) => row.amount)
          )
        }
        expect(statements.flatMap((statement) => statement.transactions).length).toBe(rows.length)
      }
    )
  )
})

it('reads the decimal mark from the amounts, whatever the other columns hold', async () => {
  // Numbers with points and commas, as references, account numbers and short dates have them
  let number = fc
    .tuple(
      fc.array(fc.stringMatching(/^\d{1,4}$/), { minLength: 1, maxLength: 4 }),
      fc.constantFrom('.', ',')
    )
    .map(([groups, mark]) => groups.join(mark))
  await fc.assert(
    fc.property(
      fc.constantFrom<',' | '.'>(',', '.'),
      fc.boolean(),
      fc.constantFrom('Referentie', 'Mededeling', 'Rekeningnummer', 'Uittreksel', 'Valutadatum'),
      fc.array(fc.record({ cents: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }), other: number }), {
        minLength: 1,
        maxLength: 10,
      }),
      (decimal, cents, name, rows) => {
        // With cents, every amount shows its decimal mark. Whole euros leave it to the default.
        let written = rows.map((row) => ({
          ...row,
          amount: cents ? formatAmount(row.cents * 10, decimal, '', false) : `${row.cents}`,
        }))
        let text = write(
          [
            ['Datum', 'Bedrag', name],
            // A value date like `2.3.00` reads as one, so the booking date has its format
            ...written.map((row) => [
              name === 'Valutadatum' ? '13.01.2026' : '13/01/2026',
              row.amount,
              row.other,
            ]),
          ],
          ';',
          // Quoted, so the commas in them don't read as the delimiter
          [true],
          '\n'
        )

        let guessed = guess(text)

        expect(guessed.options.decimal).toBe(cents ? decimal : ',')
        expect(guessed.options.columns.amount).toBe('Bedrag')
        expect(guessed.assumed.includes('decimal')).toBe(!cents)
        expect(parse(text, guessed.options).transactions.map((row) => row.amount)).toEqual(
          rows.map((row) => (cents ? row.cents * 10 : row.cents * 1000))
        )
      }
    )
  )
})

it('guesses options that parse accepts, also when columns share a name', async () => {
  let names = ['Datum', 'Bedrag', 'Omschrijving', 'omschrijving', 'Naam', 'Saldo', '', 'Info']
  let cell = fc.constantFrom('13/01/2026', '-1,50', '2,00', 'Koffie', 'Jan Peeters', '')
  await fc.assert(
    fc.property(
      fc.array(fc.record({ name: fc.constantFrom(...names), padded: fc.boolean() }), {
        maxLength: 6,
      }),
      fc.array(fc.array(cell, { minLength: 6, maxLength: 6 }), { minLength: 1, maxLength: 5 }),
      (extra, rows) => {
        let header = [
          'Datum',
          'Bedrag',
          ...extra.map(({ name, padded }) => (padded ? ` ${name} ` : name)),
        ]
        let text = write(
          [header, ...rows.map((row) => ['13/01/2026', '-1,50', ...row.slice(0, extra.length)])],
          ';',
          [false],
          '\n'
        )

        let guessed: ReturnType<typeof guess>
        try {
          guessed = guess(text)
        } catch (error) {
          // A copy of `Datum` or `Bedrag` can leave no column to read them from
          expect((error as Error).message).toMatch(
            /^Expected (a column with (dates|amounts) |one column named as the amount,)/
          )
          return
        }
        expect(parse(text, guessed.options).transactions).toHaveLength(rows.length)
      }
    )
  )
})

it('finds the credit and debit columns that fill the other rows of each other', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), {
        minLength: 2,
        maxLength: 8,
      }),
      (filled) => {
        // Columns without a name it knows, so only which rows they fill makes them a pair
        let header = ['Datum', ...filled.map((_, i) => `c${i}`)]
        let rows = Array.from({ length: 4 }, (_, row) => [
          '13/01/2026',
          ...filled.map((column, i) => (column[row] ? `${i + 1},50` : '')),
        ])
        let text = write([header, ...rows], ';', [false], '\n')

        // Every pair in order, the first that fills each row exactly once
        let amounts = filled.flatMap((column, i) => (column.some(Boolean) ? [i] : []))
        let expected: [number, number] | undefined
        search: for (let first of amounts) {
          for (let second of amounts) {
            if (second <= first) continue
            if (filled[first].every((value, row) => value !== filled[second][row])) {
              expected = [first, second]
              break search
            }
          }
        }

        let amount: unknown
        try {
          amount = guess(text).options.columns.amount
        } catch {
          amount = null
        }
        if (expected === undefined) {
          // No pair, so a signed amount or none
          expect(amount === null || typeof amount === 'string').toBe(true)
        } else {
          // Without minuses, the first of the pair is the debit
          expect(amount).toEqual({ debit: `c${expected[0]}`, credit: `c${expected[1]}` })
        }
      }
    )
  )
})

it('reads a credit as itself and a debit as negative, and zero as 0, from two columns or a direction', async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          thousandths: fc.oneof(fc.constant(0), fc.nat({ max: 10 ** 12 })),
          debit: fc.boolean(),
          minus: fc.boolean(),
        }),
        { minLength: 1, maxLength: 10 }
      ),
      (rows) => {
        let text = write(
          [
            ['Datum', 'In', 'Out'],
            ...rows.map((row) => {
              let written = formatAmount(row.thousandths, ',', '', false)
              let debit = row.minus ? `-${written}` : written
              return row.debit ? ['01/02/2026', '', debit] : ['01/02/2026', written, '']
            }),
          ],
          ';',
          [false],
          '\n'
        )

        let { transactions } = parse(text, {
          ...options,
          columns: { booking_date: 'Datum', amount: { credit: 'In', debit: 'Out' } },
        })

        // The same rows, with the direction in a column of its own
        let indicated = write(
          [
            ['Datum', 'Bedrag', 'Af/Bij'],
            ...rows.map((row) => {
              let written = formatAmount(row.thousandths, ',', '', false)
              return row.debit
                ? ['01/02/2026', row.minus ? `-${written}` : written, 'Af']
                : ['01/02/2026', written, 'Bij']
            }),
          ],
          ';',
          [false],
          '\n'
        )
        let { transactions: byIndicator } = parse(indicated, {
          ...options,
          columns: {
            booking_date: 'Datum',
            amount: {
              value: 'Bedrag',
              indicator: { column: 'Af/Bij', credit: 'Bij', debit: 'Af' },
            },
          },
        })

        // `toEqual` tells `-0` and `0` apart
        let expected = rows.map((row) =>
          row.debit && row.thousandths !== 0 ? -row.thousandths : row.thousandths
        )
        expect(transactions.map((row) => row.amount)).toEqual(expected)
        expect(byIndicator.map((row) => row.amount)).toEqual(expected)
      }
    )
  )
})

function withDecimals(amount: string) {
  return amount.includes(',') ? amount : `${amount},00`
}

it('guesses a file without a header and reads every row of it, the first one too', async () => {
  await fc.assert(
    fc.property(
      fc.shuffledSubarray(['date', 'amount', 'text'] as const, { minLength: 3, maxLength: 3 }),
      fc.array(
        fc.record({ date, amount: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }), text: words }),
        { minLength: 1, maxLength: 8 }
      ),
      (order, rows) => {
        let cell = (row: (typeof rows)[number], kind: (typeof order)[number]) =>
          kind === 'date'
            ? formatDate(row.date, { order: 'DMY', separator: '/' }, true)
            : kind === 'amount'
              ? // With a decimal mark, as a signed amount has
                withDecimals(formatAmount(row.amount, ',', '.', false))
              : row.text
        let text = write(
          rows.map((row) => order.map((kind) => cell(row, kind))),
          ';',
          [false],
          '\n'
        )

        let { options } = guess(text)
        let { transactions } = parse(text, options)

        expect(options.header).toBeNull()
        expect(
          transactions.map(({ line, booking_date, amount }) => ({ line, booking_date, amount }))
        ).toEqual(
          rows.map((row, i) => ({ line: i + 1, booking_date: row.date.iso, amount: row.amount }))
        )
      }
    )
  )
})

it('skips the lines it is told to, and throws on the first broken row it is not', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.record({ amount, broken: fc.boolean(), skipped: fc.boolean() }), {
        minLength: 1,
        maxLength: 10,
      }),
      newline,
      (rows, newline) => {
        let text = write(
          [
            ['Datum', 'Bedrag'],
            ...rows.map((row) =>
              row.broken
                ? ['Totaal', '1']
                : ['01/02/2026', formatAmount(row.amount, ',', '', false)]
            ),
          ],
          ';',
          [false],
          newline
        )
        // One row per line, under the header on line 1
        let skip = rows.flatMap((row, i) => (row.skipped ? [i + 2] : []))
        let read = () =>
          parse(text, {
            delimiter: ';',
            decimal: ',',
            date: { order: 'DMY', separator: '/' },
            columns: { booking_date: 'Datum', amount: 'Bedrag' },
            skip,
          })

        let unskipped = rows.findIndex((row) => row.broken && !row.skipped)
        if (unskipped !== -1) {
          expect(read).toThrow(
            parseError(
              `Expected a date like DD/MM/YYYY, got "Totaal" in column "Datum" on line ${unskipped + 2}`
            )
          )
          return
        }
        expect(read().transactions.map(({ line, amount }) => ({ line, amount }))).toEqual(
          rows.flatMap((row, i) => (row.skipped ? [] : [{ line: i + 2, amount: row.amount }]))
        )
      }
    )
  )
})

it('reads a column by its position as it reads it by its name', async () => {
  let names = ['Datum', 'Bedrag', 'Info', 'Naam', 'Munt'] as const
  await fc.assert(
    fc.property(
      fc.shuffledSubarray([...names], { minLength: 5, maxLength: 5 }),
      fc.array(fc.record({ amount, info: words, name: words }), { maxLength: 5 }),
      fc.array(fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }), { maxLength: 3 }),
      fc.subarray([...names]),
      (header, rows, preamble, byPosition) => {
        let values = (row: (typeof rows)[number]): Record<(typeof names)[number], string> => ({
          Datum: '01/02/2026',
          Bedrag: formatAmount(row.amount, ',', '.', false),
          Info: row.info,
          Naam: row.name,
          Munt: 'EUR',
        })
        // Above the header, rows that can't be it, as they don't have every name. Without any name,
        // the first row is the header.
        let above =
          byPosition.length === names.length
            ? []
            : preamble.map((cells) => cells.map((cell) => `x${cell}`))
        let text = write(
          [...above, header, ...rows.map((row) => header.map((name) => values(row)[name]))],
          ';',
          [false],
          '\n'
        )
        let column = (name: (typeof names)[number]) =>
          byPosition.includes(name) ? header.indexOf(name) : name
        let read = (columns: Columns) =>
          parse(text, {
            delimiter: ';',
            decimal: ',',
            date: { order: 'DMY', separator: '/' },
            columns,
          })

        let named = read({
          booking_date: 'Datum',
          amount: 'Bedrag',
          description: 'Info',
          counterparty_name: 'Naam',
          currency: 'Munt',
        })
        let positioned = read({
          booking_date: column('Datum'),
          amount: column('Bedrag'),
          description: column('Info'),
          counterparty_name: column('Naam'),
          currency: column('Munt'),
        })

        expect(positioned).toEqual(named)
        expect(named.transactions.map((row) => row.amount)).toEqual(rows.map((row) => row.amount))
      }
    )
  )
})

it('reads the same table with an optional column given as undefined or left out', async () => {
  let optional = [
    'value_date',
    'currency',
    'balance',
    'account',
    'statement',
    'bank_reference',
    'counterparty_name',
    'counterparty_account',
    'counterparty_bic',
    'counterparty_address',
    'description',
    'communication',
    'structured_communication',
  ] as const
  await fc.assert(
    fc.property(fc.subarray([...optional]), (undefinedColumns) => {
      let text = 'Datum;Bedrag;Info\n01/02/2026;1,50;Koffie\n'
      let given: Columns = { booking_date: 'Datum', amount: 'Bedrag', description: 'Info' }
      let left: Columns = { ...given }
      for (let column of undefinedColumns) {
        given[column] = undefined
        delete left[column]
      }

      expect(parse(text, { ...options, columns: given })).toEqual(
        parse(text, { ...options, columns: left })
      )
    })
  )
})

// Belgian structured communication: 10 digits and 2 check digits, the 10 modulo 97, or 97 when
// that's 0
let structured = fc.nat({ max: 10 ** 10 - 1 }).map((value) => {
  let ten = `${value}`.padStart(10, '0')
  return ten + `${value % 97 || 97}`.padStart(2, '0')
})

it('reads a Belgian structured communication in free text only when written as one', async () => {
  await fc.assert(
    fc.property(
      structured,
      fc.constantFrom('bare', 'slashes', '+++', '***'),
      fc.boolean(),
      (digits, form, dedicated) => {
        let slashed = `${digits.slice(0, 3)}/${digits.slice(3, 7)}/${digits.slice(7)}`
        let written =
          form === 'bare' ? digits : form === 'slashes' ? slashed : `${form}${slashed}${form}`
        let [ogm, free] = dedicated ? [written, ''] : ['', written]
        let table = parse(`Datum;Bedrag;OGM;Bericht\n01/02/2026;1;${ogm};${free}\n`, {
          ...options,
          columns: {
            booking_date: 'Datum',
            amount: 'Bedrag',
            structured_communication: 'OGM',
            communication: 'Bericht',
          },
        })

        let [statement] = toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })

        // Any 12 digits pass the check 1 in 97 times, so free text has to say it's one
        let isStructured = dedicated || form === '+++' || form === '***'
        expect(statement.transactions[0].communication).toEqual(
          isStructured
            ? { type: 'structured', scheme: 'BE', reference: digits }
            : { type: 'unstructured', value: written }
        )
      }
    )
  )
})

it('maps any value in the column of structured communications, without throwing', async () => {
  await fc.assert(
    fc.property(
      fc
        .string({ unit: 'grapheme', minLength: 1, maxLength: 30 })
        .filter((value) => value.trim() !== '' && !/[";\r\n]/.test(value)),
      (value) => {
        let table = parse(`Datum;Bedrag;OGM\n01/02/2026;1;${value}\n`, {
          ...options,
          columns: { booking_date: 'Datum', amount: 'Bedrag', structured_communication: 'OGM' },
        })

        let [statement] = toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })

        let communication = statement.transactions[0].communication!
        if (communication.type !== 'structured') {
          expect(communication).toEqual({ type: 'unknown', value: value.trim() })
        }
      }
    )
  )
})

it('never quotes a row of a file without a header in the error of guess', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.array(words, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 5 }),
      (rows) => {
        let width = Math.max(...rows.map((row) => row.length))
        let text = write(
          rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? 'Peeters')),
          ';',
          [false],
          '\n'
        )

        let message = ''
        try {
          guess(text)
        } catch (error) {
          message = (error as Error).message
        }

        for (let row of rows) for (let cell of row) expect(message).not.toContain(cell)
      }
    )
  )
})
