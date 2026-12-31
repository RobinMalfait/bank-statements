import { isoDate, ParseError, parseDecimalAmount, quote } from '@robinmalfait/bank-statement-core'
import { readSheets, type Sheet } from '@robinmalfait/bank-statements'

export type Trades = {
  broker: 'saxo'
  // As Saxo writes it, such as `12345/1234567EUR`
  account: string
  // The account's currency, which `booked_amount`, `costs` and `conversion_cost` are in
  currency: string
  trades: Trade[]
  // Every event of the account that isn't a trade, such as a deposit or a dividend
  skipped: Skipped[]
}

export type Trade = {
  // The line of the trade in `_Transacties`
  line: number
  // `Transactie-ID`, which is unique per trade, and `Order-ID`, which several trades of one order
  // share
  reference: string
  order_id: string
  trade_date: string
  value_date: string
  // As written, without a timezone, such as `2026-12-01T08:06:12`
  executed_at: string
  side: 'buy' | 'sell'
  // Decimals as written, without the zeros at the end, because a quantity can be a fraction and a
  // price can have more decimals than an amount. `quantity` is never negative.
  quantity: string
  price: string
  instrument: {
    name: string
    isin: string | null
    symbol: string
    // As Saxo writes it, such as `Stock`, `Etf`, `Etc`, `Etn` or `Rights`
    type: string
    currency: string
  }
  venue: {
    name: string
    // ISO 10383, from the part of the symbol after its colon, such as `XBRU` for `KBC:xbru`
    mic: string | null
  }
  // In thousandths of the account's currency, negative for a buy: the price times the quantity,
  // converted at `exchange_rate`
  booked_amount: number
  // From the instrument's currency to the account's, `1` when they're the same
  exchange_rate: string
  // What each booking of the trade charged, in thousandths of the account's currency, under Saxo's
  // own label such as `Commissie` or `Beurstaks 0.35%`. A credit, such as `Commissiecreditering voor
  // de klant`, is negative. A booking of 0 is left out.
  costs: { label: string; amount: number }[]
  // What converting cost, in thousandths of the account's currency. It's already in
  // `booked_amount` and `costs`, through the exchange rate, so it isn't charged on top of them.
  conversion_cost: number
}

export type Skipped = {
  // The line of the event in `Transacties`
  line: number
  kind: 'corporate_action' | 'deposit_or_withdrawal' | 'cash_amount'
  date: string
  description: string
  // In thousandths of the account's currency
  amount: number
}

// The detailed export of SaxoTraderGO's account statement, in Dutch: `Transacties` has every event
// of the account, `_Transacties` every trade, and `Bookings` every amount each event booked
const EVENTS = 'Transacties'
const TRADES = '_Transacties'
const BOOKINGS = 'Bookings'

const SHARE_AMOUNT = 'Aandeelbedrag'

const NO_BREAK_SPACE = 0xa0
const DASH = 0x2d
const DOT = 0x2e
const COLON = 0x3a
const ZERO = 0x30
const NINE = 0x39
const UPPER_T = 0x54

// Reads the trades of a Saxo export. It throws a `ParseError` on a file that isn't Saxo's detailed
// export, or whose bookings don't add up to its trades.
export function read(bytes: Uint8Array): Trades {
  let sheets = readSheets(bytes)
  // The simpler export of the same account statement has `Transacties` only, without the trades
  for (let name of [EVENTS, TRADES, BOOKINGS]) {
    if (!sheets.some((sheet) => sheet.name === name)) {
      throw new ParseError(
        `Expected the sheets ${[EVENTS, TRADES, BOOKINGS].map(quote).join(', ')} of Saxo's detailed export, without ${quote(name)}`,
        null
      )
    }
  }

  let events = table(sheets, EVENTS, [
    'Rekening-ID',
    'Transactiedatum',
    'Valutadatum',
    'Transactie-ID',
    'Transactietype',
    'Acties',
    'Boekingsbedrag',
    'Valuta',
  ])
  let fills = table(sheets, TRADES, [
    'Rekening-ID',
    'Transactie-ID',
    'Corporate action-Id',
    'Order-ID',
    'Aangepaste transactiedatum',
    'Trade execution date',
    'Trade Event Type',
    'Traded Quantity',
    'Prijs',
    'Instrument',
    'Instrumentsymbool',
    'Instrument ISIN',
    'Instrumentvaluta',
    'Type',
    'Uitwisselingsbeschrijving',
  ])
  let bookings = table(sheets, BOOKINGS, [
    'Rekening-ID',
    'Transactie-ID',
    'Amount Type',
    'Boekingsbedrag',
    'Conversion cost',
    'Omrekeningskoers',
  ])

  let account: string | null = null
  let currency: string | null = null
  for (let row of [...events.rows, ...fills.rows, ...bookings.rows]) {
    let value = row.required('Rekening-ID', text)
    if (account === null) account = value
    else if (value !== account) {
      throw row.error(`Expected one account, got ${quote(account)} and ${quote(value)}`)
    }
  }
  for (let row of events.rows) {
    let value = row.required('Valuta', text)
    if (currency === null) currency = value
    else if (value !== currency) {
      throw row.error(`Expected one currency, got ${quote(currency)} and ${quote(value)}`)
    }
  }
  if (account === null || currency === null) {
    throw new ParseError(`Expected an event in sheet ${quote(EVENTS)}`, null)
  }

  // A trade's event in `Transacties` and its bookings share its `Transactie-ID`
  let tradeEvents = new Map<string, Row>()
  let skipped: Skipped[] = []
  for (let row of events.rows) {
    let type = row.required('Transactietype', text)
    switch (type) {
      case 'Transactie': {
        let reference = row.required('Transactie-ID', text)
        if (tradeEvents.has(reference)) {
          throw row.error(`Expected one event for trade ${quote(reference)}, got another`)
        }
        tradeEvents.set(reference, row)
        break
      }
      case 'Corporate action':
      case 'Storting/opname':
      case 'Cashbedrag': {
        skipped.push({
          line: row.line,
          kind:
            type === 'Corporate action'
              ? 'corporate_action'
              : type === 'Storting/opname'
                ? 'deposit_or_withdrawal'
                : 'cash_amount',
          date: row.required('Transactiedatum', date),
          description: row.optional('Acties', text) ?? '',
          amount: row.required('Boekingsbedrag', money),
        })
        break
      }
      default:
        throw row.error(`Expected a known type of event, got ${quote(type)}`)
    }
  }

  let bookingsOf = new Map<string, Row[]>()
  for (let row of bookings.rows) {
    // A corporate action's bookings have no trade
    let reference = row.optional('Transactie-ID', text)
    if (reference === null) continue
    let list = bookingsOf.get(reference)
    if (list === undefined) bookingsOf.set(reference, (list = []))
    list.push(row)
  }

  let trades: Trade[] = []
  let seen = new Set<string>()
  for (let row of fills.rows) {
    let reference = row.required('Transactie-ID', text)
    if (seen.has(reference)) {
      throw row.error(`Expected one row with Transactie-ID ${quote(reference)}, got another`)
    }
    seen.add(reference)

    // A corporate action, such as a capital increase, also books shares in `_Transacties`, with its
    // own bookings. It isn't a trade, and its event in `Transacties` is in `skipped` already.
    if (row.optional('Corporate action-Id', text) !== null) {
      if (tradeEvents.has(reference)) {
        throw row.error(`Expected a trade without a Corporate action-Id for ${quote(reference)}`)
      }
      continue
    }

    let event = tradeEvents.get(reference)
    if (event === undefined) {
      throw row.error(`Expected a row of ${quote(EVENTS)} with Transactie-ID ${quote(reference)}`)
    }
    let booked = bookingsOf.get(reference) ?? []

    let side: Trade['side']
    let eventType = row.required('Trade Event Type', text)
    if (eventType === 'Gekocht') side = 'buy'
    else if (eventType === 'Verkocht') side = 'sell'
    else throw row.error(`Expected "Gekocht" or "Verkocht", got ${quote(eventType)}`)

    // A sale's quantity is negative
    let quantity = row.required('Traded Quantity', decimal)
    if (quantity === '0' || isNegative(quantity) !== (side === 'sell')) {
      throw row.error(
        `Expected a ${side === 'buy' ? 'positive' : 'negative'} quantity, got ${quote(quantity)}`
      )
    }
    let price = row.required('Prijs', decimal)
    if (isNegative(price)) throw row.error(`Expected a price, got ${quote(price)}`)

    let share: { amount: number; rate: string } | null = null
    let costs: Trade['costs'] = []
    let conversion = 0
    let total = 0
    for (let booking of booked) {
      let label = booking.required('Amount Type', text)
      let amount = booking.required('Boekingsbedrag', money)
      // Saxo writes 0 for a booking without a conversion
      conversion -= booking.optional('Conversion cost', money) ?? 0
      total += amount
      // Each amount is a safe integer, but their sum can round
      if (!Number.isSafeInteger(conversion) || !Number.isSafeInteger(total)) {
        throw booking.error(`Expected the bookings of trade ${quote(reference)} to add up exactly`)
      }
      if (label === SHARE_AMOUNT) {
        if (share !== null) {
          throw booking.error(`Expected one ${quote(SHARE_AMOUNT)} for trade ${quote(reference)}`)
        }
        if (amount !== 0 && amount < 0 !== (side === 'buy')) {
          throw booking.error(
            `Expected a ${side === 'buy' ? 'negative' : 'positive'} ${quote(SHARE_AMOUNT)} for a ${side}, got ${quote(booking.cell('Boekingsbedrag'))}`
          )
        }
        let rate = booking.required('Omrekeningskoers', decimal)
        if (rate === '0' || isNegative(rate)) {
          throw booking.error(`Expected a positive exchange rate, got ${quote(rate)}`)
        }
        share = { amount, rate }
      } else if (amount !== 0) {
        costs.push({ label, amount: 0 - amount })
      }
    }
    if (share === null) {
      throw row.error(`Expected a booking ${quote(SHARE_AMOUNT)} for trade ${quote(reference)}`)
    }

    let amount = event.required('Boekingsbedrag', money)
    if (total !== amount) {
      throw event.error(
        `Expected the bookings of trade ${quote(reference)} to add up to ${quote(event.cell('Boekingsbedrag'))}`
      )
    }

    let symbol = row.required('Instrumentsymbool', text)
    let colon = symbol.lastIndexOf(':')
    let mic =
      colon === -1
        ? ''
        : symbol
            .slice(colon + 1)
            .trim()
            .toUpperCase()
    trades.push({
      line: row.line,
      reference,
      order_id: row.required('Order-ID', text),
      trade_date: row.required('Aangepaste transactiedatum', date),
      value_date: event.required('Valutadatum', date),
      executed_at: row.required('Trade execution date', dateTime),
      side,
      quantity: side === 'sell' ? quantity.slice(1) : quantity,
      price,
      instrument: {
        name: row.required('Instrument', text),
        isin: row.optional('Instrument ISIN', text),
        symbol,
        type: row.required('Type', text),
        currency: row.required('Instrumentvaluta', text),
      },
      venue: {
        name: row.required('Uitwisselingsbeschrijving', text),
        mic: mic === '' ? null : mic,
      },
      booked_amount: share.amount,
      exchange_rate: share.rate,
      costs,
      conversion_cost: conversion,
    })
  }

  for (let [reference, row] of tradeEvents) {
    if (!seen.has(reference)) {
      throw row.error(`Expected a row of ${quote(TRADES)} with Transactie-ID ${quote(reference)}`)
    }
  }
  for (let [reference, [booking]] of bookingsOf) {
    if (!seen.has(reference)) {
      throw booking.error(
        `Expected a row of ${quote(TRADES)} with Transactie-ID ${quote(reference)}`
      )
    }
  }

  return { broker: 'saxo', account, currency, trades, skipped }
}

type Row = {
  line: number
  cell(column: string): string
  optional<T>(column: string, parse: (value: string) => T): T | null
  required<T>(column: string, parse: (value: string) => T): T
  error(message: string): ParseError
}

// The rows of a sheet below its header, on its first row, with the columns read by name
function table(sheets: Sheet[], name: string, columns: string[]) {
  let [header, ...body] = sheets.find((sheet) => sheet.name === name)!.rows
  if (header === undefined) throw new ParseError(`Expected a header in sheet ${quote(name)}`, null)

  let index = new Map<string, number>()
  let repeated = new Set<string>()
  header.cells.forEach((cell, i) => {
    let column = columnName(cell)
    if (index.has(column)) repeated.add(column)
    index.set(column, i)
  })
  let indexes = new Map<string, number>()
  for (let column of columns) {
    let i = index.get(column)
    if (repeated.has(column)) {
      throw new ParseError(
        `Expected one column ${quote(column)} in sheet ${quote(name)}, got more on line ${header.line}`,
        { type: 'line', line: header.line }
      )
    }
    if (i === undefined) {
      throw new ParseError(
        `Expected a column ${quote(column)} in sheet ${quote(name)} on line ${header.line}`,
        { type: 'line', line: header.line }
      )
    }
    indexes.set(column, i)
  }

  let rows = body.map((row): Row => {
    let error = (message: string) =>
      new ParseError(`${message} in sheet ${quote(name)} on line ${row.line}`, {
        type: 'line',
        line: row.line,
      })
    let cell = (column: string) => row.cells[indexes.get(column)!] ?? ''
    let optional = <T>(column: string, parse: (value: string) => T) => {
      let value = cell(column).trim()
      if (value === '') return null
      try {
        return parse(value)
      } catch (cause) {
        if (!(cause instanceof ParseError)) throw cause
        throw new ParseError(
          `${cause.message} in column ${quote(column)} of sheet ${quote(name)} on line ${row.line}`,
          { type: 'line', line: row.line },
          { cause }
        )
      }
    }
    return {
      line: row.line,
      cell,
      optional,
      required<T>(column: string, parse: (value: string) => T) {
        let value = optional(column, parse)
        if (value === null) throw error(`Expected a value in column ${quote(column)}`)
        return value
      },
      error,
    }
  })

  return { rows }
}

// Saxo pads some column names with no-break spaces, such as `Trade Event Type` and `Traded Quantity`
function columnName(cell: string) {
  let name = ''
  for (let i = 0; i < cell.length; i++) {
    name += cell.charCodeAt(i) === NO_BREAK_SPACE ? ' ' : cell[i]
  }
  return name.trim()
}

function text(value: string) {
  return value
}

function money(value: string) {
  return parseDecimalAmount(value, { decimal: '.' })
}

// A number as `readSheets` writes it: an optional minus, digits, and decimals after a point. It
// comes back without the zeros before its digits and at the end of its decimals, as `readSheets` adds
// one to a number with 3 decimals, so a value has one spelling: `-00.50` is `-0.5`, and `-0.0` is `0`.
function decimal(value: string) {
  let negative = value.charCodeAt(0) === DASH
  let i = negative ? 1 : 0
  let start = i
  while (i < value.length && isDigit(value.charCodeAt(i))) i++
  let wholeEnd = i
  let end = i
  if (i < value.length && value.charCodeAt(i) === DOT) {
    i++
    let decimals = i
    while (i < value.length && isDigit(value.charCodeAt(i))) i++
    if (i === decimals) wholeEnd = start
    end = i
    while (end > decimals && value.charCodeAt(end - 1) === ZERO) end--
    if (end === decimals) end--
  }
  if (wholeEnd === start || i !== value.length) {
    throw new ParseError(`Expected a decimal number, got ${quote(value)}`, null)
  }

  while (start < wholeEnd - 1 && value.charCodeAt(start) === ZERO) start++
  let digits = value.slice(start, end)
  return negative && digits !== '0' ? `-${digits}` : digits
}

function isNegative(decimal: string) {
  return decimal.charCodeAt(0) === DASH
}

// `2026-12-01`, as `readSheets` writes a number with a date format
function date(value: string) {
  if (
    value.length !== 10 ||
    value.charCodeAt(4) !== DASH ||
    value.charCodeAt(7) !== DASH ||
    !digits(value, 0, 4) ||
    !digits(value, 5, 7) ||
    !digits(value, 8, 10)
  ) {
    throw new ParseError(`Expected a date, got ${quote(value)}`, null)
  }
  let year = Number(value.slice(0, 4))
  let month = Number(value.slice(5, 7))
  let day = Number(value.slice(8, 10))
  try {
    return isoDate(year, month, day)
  } catch {
    throw new ParseError(`Expected a date, got ${quote(value)}`, null)
  }
}

// `2026-12-01T08:06:12`, as `readSheets` writes a number with a date and time format
function dateTime(value: string) {
  if (
    value.length !== 19 ||
    value.charCodeAt(10) !== UPPER_T ||
    value.charCodeAt(13) !== COLON ||
    value.charCodeAt(16) !== COLON ||
    !digits(value, 11, 13) ||
    !digits(value, 14, 16) ||
    !digits(value, 17, 19) ||
    Number(value.slice(11, 13)) > 23 ||
    Number(value.slice(14, 16)) > 59 ||
    Number(value.slice(17, 19)) > 59
  ) {
    throw new ParseError(`Expected a date and time, got ${quote(value)}`, null)
  }
  try {
    date(value.slice(0, 10))
  } catch {
    throw new ParseError(`Expected a date and time, got ${quote(value)}`, null)
  }
  return value
}

function digits(value: string, start: number, end: number) {
  for (let i = start; i < end; i++) if (!isDigit(value.charCodeAt(i))) return false
  return true
}

function isDigit(char: number) {
  return char >= ZERO && char <= NINE
}
