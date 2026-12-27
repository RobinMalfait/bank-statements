import { ParseError } from './error.ts'
import {
  COMMA,
  DASH,
  DOT,
  isDigit,
  NARROW_NO_BREAK_SPACE,
  NO_BREAK_SPACE,
  PLUS,
  SPACE,
  ZERO,
} from './chars.ts'
import { quote } from './quote.ts'

// Amounts are whole numbers in thousandths, because adding decimal numbers results in rounding errors.
// E.g.: `0.1 + 0.2` is `0.30000000000000004`. No currency has more than 3 decimals in ISO 4217.
//
// E.g.: `parseDecimalAmount('-1.234,56', { decimal: ',' })` is `-1234560`
export function parseDecimalAmount(value: string, { decimal }: { decimal: ',' | '.' }) {
  let input = value.trim()
  let decimalMark = decimal === ',' ? COMMA : DOT
  let thousandsMark = decimal === ',' ? DOT : COMMA

  let i = 0
  let negative = false
  let char = input.charCodeAt(0)
  if (char === PLUS || char === DASH) {
    negative = char === DASH
    i++
  }

  // A thousands separator only counts in groups of 3, otherwise `1.234` could be read as 1234 or as
  // 1.234 depending on the file. Besides the other mark, exports use spaces, and number formatting in
  // French uses a narrow no-break space (U+202F). One file uses one kind of separator.
  //
  // The digits are added up as they're read instead of joined into a string, which is exact for every
  // amount that is a safe integer, and any larger one throws below.
  let whole = 0
  let wholeDigits = 0
  let separator = 0
  let groupLength = 0
  for (; i < input.length; i++) {
    char = input.charCodeAt(i)

    if (isDigit(char)) {
      whole = whole * 10 + (char - ZERO)
      wholeDigits++
      groupLength++
    } else if (char === decimalMark) {
      break
    } else if (
      (char === thousandsMark ||
        char === SPACE ||
        char === NO_BREAK_SPACE ||
        char === NARROW_NO_BREAK_SPACE) &&
      (separator === 0 ? groupLength >= 1 && groupLength <= 3 : groupLength === 3) &&
      (separator === 0 || separator === char)
    ) {
      separator = char
      groupLength = 0
    } else {
      throw new ParseError(`Expected an amount, got ${quote(value)}`, null)
    }
  }
  if (wholeDigits === 0 || (separator !== 0 && groupLength !== 3)) {
    throw new ParseError(`Expected an amount, got ${quote(value)}`, null)
  }

  let thousandths = 0
  if (i < input.length) {
    let decimals = 0
    for (i++; i < input.length; i++) {
      char = input.charCodeAt(i)
      if (!isDigit(char)) throw new ParseError(`Expected an amount, got ${quote(value)}`, null)

      // Zeros after the 3rd decimal change nothing, e.g. CAMT allows 5 decimals
      if (decimals === 3) {
        if (char !== ZERO) {
          throw new ParseError(
            `Expected an amount with at most 3 decimals, got ${quote(value)}`,
            null
          )
        }
      } else {
        thousandths += (char - ZERO) * DECIMAL_PLACES[decimals]
        decimals++
      }
    }
    if (decimals === 0) throw new ParseError(`Expected an amount, got ${quote(value)}`, null)
  }

  let amount = whole * 1000 + thousandths
  if (!Number.isSafeInteger(amount))
    throw new ParseError(`Expected a smaller amount, got ${quote(value)}`, null)

  // Not `-amount`, because that results in `-0` when there is no amount
  return negative ? 0 - amount : amount
}

// What the 1st, 2nd and 3rd decimal are worth in thousandths
const DECIMAL_PLACES = [100, 10, 1]
