import { ParseError, quote } from '@robinmalfait/bank-statement-core'
import type { Delimiter } from './index.ts'

export function toText(input: string | Uint8Array) {
  if (typeof input !== 'string') return decode(input)
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
}

// Minimal declaration, because the published code only has the ESNext lib. Every browser, Node, Bun
// and Deno has `TextDecoder`, with UTF-8 and Windows-1252, as the WHATWG Encoding Standard maps it.
declare class TextDecoder {
  constructor(label: 'utf-8' | 'windows-1252', options: { fatal: boolean })
  decode(input: Uint8Array): string
}

// Follows a byte order mark, then reads UTF-8 when the bytes are valid UTF-8, and Windows-1252
// otherwise, which older Belgian exports such as Belfius's use.
export function decode(bytes: Uint8Array): string {
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) {
    throw new ParseError('Expected UTF-8 or Windows-1252, got a UTF-16 byte order mark', null)
  }

  let utf8 = new TextDecoder('utf-8', { fatal: true })
  let bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  try {
    // Removes the byte order mark itself
    return utf8.decode(bytes)
  } catch (error) {
    if (bom)
      throw new ParseError('Expected UTF-8 after a UTF-8 byte order mark', null, { cause: error })
  }

  return new TextDecoder('windows-1252', { fatal: false }).decode(bytes)
}

const QUOTE = 0x22
const CR = 0x0d
const LF = 0x0a

export type Row = { line: number; cells: string[] }

// RFC 4180, with any delimiter:
//
// - A field in double quotes can hold the delimiter, line breaks, and `""` for a quote.
// - A field without quotes can't hold a quote.
// - Lines end with CRLF, with LF as most tools write them, or with CR alone as some banks export.
//   A file that ends its first line with CR alone ends every line that way, because a CR in a file
//   of LF or CRLF lines, or an LF in a file of CR lines, is more likely damage than a line break.
//
// `line` is the 1-based line a row starts on, since a quoted field can span several lines. Up to
// `limit` rows, for a look at the start of a file.
export function readRows(
  input: string | Uint8Array,
  delimiter: Delimiter,
  limit = Infinity
): Row[] {
  let rows: Row[] = []
  let reader = new RowReader(toText(input), delimiter)
  while (rows.length < limit) {
    let row = reader.next()
    if (row === null) break
    rows.push(row)
  }
  return rows
}

// Reads one row at a time, so `parse` doesn't hold every row of a large file at once
export class RowReader {
  #text: string
  #separator: number
  #line = 1
  #i = 0
  #crOnly: boolean | null = null

  constructor(text: string, delimiter: Delimiter) {
    this.#text = text
    this.#separator = delimiter.charCodeAt(0)
  }

  // The line the next row starts on, so every line before it is read
  get line() {
    return this.#line
  }

  // Whether every row is read
  get done() {
    return this.#i >= this.#text.length
  }

  // The next row, or `null` after the last one
  next(): Row | null {
    let text = this.#text
    let separator = this.#separator
    let line = this.#line
    let i = this.#i
    let crOnly = this.#crOnly
    if (i >= text.length) return null

    let start = line
    // Inside quotes, a carriage return without a line feed only ends a line in a file whose lines all
    // end that way, which the end of the first row tells
    let bareReturns = 0
    let cells: string[] = []
    while (true) {
      if (text.charCodeAt(i) === QUOTE) {
        let opened = line
        let value = ''
        let from = ++i
        while (true) {
          if (i >= text.length) {
            throw new ParseError(
              `Expected a closing quote for the field that starts on line ${opened}`,
              { type: 'line', line: opened }
            )
          }
          let code = text.charCodeAt(i)
          if (code === QUOTE) {
            if (text.charCodeAt(i + 1) !== QUOTE) break
            value += text.slice(from, i + 1)
            i += 2
            from = i
            continue
          }
          if (code === LF) {
            line++
          } else if (code === CR && text.charCodeAt(i + 1) !== LF) {
            if (crOnly === true) line++
            else if (crOnly === null) bareReturns++
          }
          i++
        }
        cells.push(value + text.slice(from, i++))

        if (i < text.length) {
          let code = text.charCodeAt(i)
          if (code !== separator && code !== CR && code !== LF) {
            throw new ParseError(
              `Expected a delimiter or the end of the line after a quoted field, got "${text[i]}" on line ${line}`,
              { type: 'line', line }
            )
          }
        }
      } else {
        let from = i
        while (i < text.length) {
          let code = text.charCodeAt(i)
          if (code === separator || code === CR || code === LF) break
          if (code === QUOTE) {
            throw new ParseError(`Expected no quotes in a field without quotes on line ${line}`, {
              type: 'line',
              line,
            })
          }
          i++
        }
        cells.push(text.slice(from, i))
      }

      if (text.charCodeAt(i) !== separator) break
      i++
    }

    if (i < text.length) {
      let cr = text.charCodeAt(i) === CR && text.charCodeAt(i + 1) !== LF
      crOnly ??= cr
      if (crOnly) line += bareReturns
      if (cr && !crOnly) {
        throw new ParseError(`Expected a line feed after a carriage return on line ${line}`, {
          type: 'line',
          line,
        })
      }
      if (!cr && crOnly) {
        throw new ParseError(
          `Expected a carriage return without a line feed to end line ${line}, like the lines before it`,
          { type: 'line', line }
        )
      }
      i += text.charCodeAt(i) === CR && !cr ? 2 : 1
    }
    line++

    this.#line = line
    this.#i = i
    this.#crOnly = crOnly
    return { line: start, cells }
  }
}

const UPPER_A = 0x41
const UPPER_Z = 0x5a

// ISO 4217: three uppercase letters, such as `EUR`
export function isCurrency(value: string) {
  if (value.length !== 3) return false
  for (let i = 0; i < 3; i++) {
    let code = value.charCodeAt(i)
    if (code < UPPER_A || code > UPPER_Z) return false
  }
  return true
}

export function parseCurrency(value: string) {
  if (!isCurrency(value)) {
    throw new ParseError(`Expected an ISO 4217 currency code, got ${quote(value)}`, null)
  }
  return value
}

// The lines an app gives, which are its mistake when they aren't lines
export function checkLines({ header, skip }: { header?: number | null; skip?: number[] }) {
  if (typeof header === 'number' && (!Number.isInteger(header) || header < 1)) {
    throw new Error(`Expected the header's line to be a whole number from 1, got ${header}`)
  }
  for (let line of skip ?? []) {
    if (!Number.isInteger(line) || line < 1) {
      throw new Error(`Expected a line to skip to be a whole number from 1, got ${line}`)
    }
  }
}
