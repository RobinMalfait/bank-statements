import { ParseError } from './error.ts'
import { isDigit, ZERO } from './chars.ts'
import { quote } from './quote.ts'

// Dates don't have a timezone in statements, therefore they are strings instead of `Date`s, which could
// end up on a different day depending on the timezone.

// Returns `'YYYY-MM-DD'`, or throws when the date doesn't exist, e.g. the 30th of February
export function isoDate(year: number, month: number, day: number) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !exists(year, month, day)
  ) {
    throw new Error(`Expected a date, got year ${year}, month ${month} and day ${day}`)
  }

  return format(year, month, day)
}

// In the Gregorian calendar, from the year 1000 to 9999
function exists(year: number, month: number, day: number) {
  return (
    year >= 1000 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysIn(year, month)
  )
}

function daysIn(year: number, month: number) {
  if (month !== 2) return DAYS_IN_MONTH[month]
  let leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return leap ? 29 : 28
}

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function format(year: number, month: number, day: number) {
  return `${year}-${month < 10 ? '0' : ''}${month}-${day < 10 ? '0' : ''}${day}`
}

export type DateFormat = {
  order: 'DMY' | 'MDY' | 'YMD'
  separator: '/' | '.' | '-'
}

// Exports write the day and the month with or without a leading zero, e.g. KBC writes `3/01/2026`
//
// A year at the end can have 2 digits, as in `5/01/26`. A year at the start can't, or `13/01/26`
// would read as the 26th of January 2013 too.
//
// E.g.: `parseDate('3/01/2026', { order: 'DMY', separator: '/' })` is `'2026-01-03'`
export function parseDate(value: string, { order, separator }: DateFormat) {
  let input = value.trim()
  let separatorChar = separator.charCodeAt(0)

  // The day, month and year in the order of the format, and how many digits each one has
  let fields = [0, 0, 0]
  let lengths = [0, 0, 0]
  let field = 0
  for (let i = 0; i < input.length; i++) {
    let char = input.charCodeAt(i)
    if (isDigit(char)) {
      fields[field] = fields[field] * 10 + (char - ZERO)
      lengths[field]++
    } else if (char === separatorChar && field < 2) {
      field++
    } else {
      throw new ParseError(
        `Expected a date like ${example(order, separator)}, got ${quote(value)}`,
        null
      )
    }
  }

  let day = order.indexOf('D')
  let month = order.indexOf('M')
  let year = order.indexOf('Y')
  let shortYear = year === 2 && lengths[year] === 2
  if (shortYear) fields[year] += CENTURY
  if (
    field !== 2 ||
    lengths[day] < 1 ||
    lengths[day] > 2 ||
    lengths[month] < 1 ||
    lengths[month] > 2 ||
    (lengths[year] !== 4 && !shortYear) ||
    !exists(fields[year], fields[month], fields[day])
  ) {
    throw new ParseError(
      `Expected a date like ${example(order, separator)}, got ${quote(value)}`,
      null
    )
  }

  return format(fields[year], fields[month], fields[day])
}

// A date has no century for a 2-digit year. The clock can't decide it either, or the same file would
// read differently in another century. CODA and MT940 read theirs as 20YY as well.
const CENTURY = 2000

function example(order: DateFormat['order'], separator: DateFormat['separator']) {
  let fields = { D: 'DD', M: 'MM', Y: 'YYYY' }
  let result = ''
  for (let i = 0; i < order.length; i++) {
    if (i > 0) result += separator
    result += fields[order[i] as 'D' | 'M' | 'Y']
  }
  return result
}
