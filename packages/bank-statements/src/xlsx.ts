// Reads the sheets of an XLSX file into rows of text, as a CSV file holds them, so the CSV presets'
// column mapping reads a spreadsheet export as well.
//
// Specification: ECMA-376 5th edition, Office Open XML File Formats:
// https://ecma-international.org/publications-and-standards/standards/ecma-376/
//
// Part 1 describes SpreadsheetML, and section numbers such as `§18.3.1.4` refer to it. Part 2, the
// Open Packaging Conventions, describes how the parts find each other in the ZIP file, with
// relationships (`Part 2 §9.3`).
//
// A cell's text is what a spreadsheet shows of its value, written the way the CSV presets read it:
//
// - A string is itself.
// - A number is a decimal number with a point, such as `-1234.5`, of at most 15 significant digits.
// - A number with a date format is a date, `2026-12-24`, a date and a time, `2026-12-24T10:30:00`,
//   or a time, `10:30:00`.
// - A boolean is `TRUE` or `FALSE`, an error such as `#N/A` itself.
//
// Formats only change how a number is shown, so they're not applied, except to tell dates apart.

import { ParseError, quote, type Location } from '@robinmalfait/bank-statement-core'
import {
  localName,
  parse as parseXml,
  read as readTape,
  type Element,
  type Tape,
} from '@robinmalfait/bank-statement-core/xml'
import type { Row } from '@robinmalfait/csv-parser'
import type { Zip } from './zip.ts'

// Every runtime has `TextDecoder`, with UTF-8 as the WHATWG Encoding Standard maps it
declare class TextDecoder {
  constructor(label: 'utf-8', options: { fatal: boolean })
  decode(input: Uint8Array): string
}

export type Sheet = {
  name: string
  // Each row's `line` is its number in the sheet, as a spreadsheet shows it. A row without values
  // is left out. A row ends at its last value, or for `readSheets`, at the sheet's widest row.
  rows: Row[]
}

export type Workbook = { sheets: Sheet[] }

// Part 2 §9.3: relationship types, in the namespaces of ECMA-376's transitional and strict
// conformance, of which only the last segment differs between the parts
const RELATIONSHIPS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]

// §18.17.4.1: the largest row and column, `XFD1048576`
const MAX_ROW = 1048576
const MAX_COLUMN = 16384

const DIGIT_0 = 0x30
const DIGIT_5 = 0x35
const DIGIT_9 = 0x39
const UPPER_A = 0x41
const UPPER_E = 0x45
const UPPER_F = 0x46
const UPPER_Z = 0x5a
const LOWER_A = 0x61
const LOWER_E = 0x65
const LOWER_F = 0x66
const LOWER_X = 0x78
const PLUS = 0x2b
const MINUS = 0x2d
const DOT = 0x2e
const UNDERSCORE = 0x5f

// For an app that maps a sheet's columns, `table` fills every row to the sheet's widest, and writes a
// number with 3 decimals with a fourth, `0`, so `1.234` can't be read as a thousand: a number has
// no thousands separator, but text in the same sheet can.
export function readXlsx(zip: Zip, { table = false }: { table?: boolean } = {}): Workbook {
  let path = officeDocument(zip)
  if (path === null) {
    throw new ParseError('Expected an XLSX file, got a ZIP file without a workbook', null)
  }
  let workbook = readPart(zip, path)
  if (workbook.name !== 'workbook') {
    throw new ParseError(`Expected a workbook in ${quote(path)}, got a ${workbook.name}`, null)
  }
  let relationships = readRelationships(zip, path)

  // §18.2.28: dates count from 1904 instead of 1900, as older Mac versions of Excel wrote them
  let properties = child(workbook, 'workbookPr')
  let flag = properties?.attributes.date1904 ?? 'false'
  if (!['1', 'true', '0', 'false'].includes(flag)) {
    throw new ParseError(`Expected date1904 to be true or false, got ${quote(flag)}`, null)
  }
  let date1904 = flag === '1' || flag === 'true'

  let sharedStrings = relationships.find(({ type }) => type === 'sharedStrings')
  let strings = sharedStrings
    ? readSharedStrings(tapeOf(readText(zip, sharedStrings.path), sharedStrings.path))
    : []
  let styles = relationships.find(({ type }) => type === 'styles')
  let formats = styles ? readDateFormats(readPart(zip, styles.path)) : []

  // §18.2.19: the sheets, in the order of their tabs, each with the id of the relationship to its
  // part. Chart sheets and dialog sheets are other relationships, and have no cells.
  let sheets: Sheet[] = []
  // A part read for two sheets would read its transactions twice
  let read = new Set<string>()
  let list = child(workbook, 'sheets')
  for (let sheet of children(list, 'sheet')) {
    let name = sheet.attributes.name ?? ''
    let id = relationshipId(sheet, [list!, workbook])
    let target = relationships.find((relationship) => relationship.id === id)
    if (target === undefined) {
      throw new ParseError(`Expected a part for sheet ${quote(name)} in ${quote(path)}`, null)
    }
    if (target.type !== 'worksheet') continue
    if (read.has(target.path)) {
      throw new ParseError(
        `Expected each sheet in its own part, got ${quote(target.path)} twice`,
        null
      )
    }
    read.add(target.path)
    let text = readText(zip, target.path)
    sheets.push({
      name,
      rows: readSheet(
        tapeOf(text, target.path),
        text.length,
        name,
        strings,
        formats,
        date1904,
        table
      ),
    })
  }
  return { sheets }
}

type Relationship = { id: string; type: string; path: string }

// Part 2 §9.3.2: the package's own relationships are in `_rels/.rels`, and those of a part in the
// `_rels` folder next to it
function officeDocument(zip: Zip) {
  let relationship = readRelationships(zip, '').find(({ type }) => type === 'officeDocument')
  return relationship?.path ?? null
}

function readRelationships(zip: Zip, part: string): Relationship[] {
  let folder = part.slice(0, part.lastIndexOf('/') + 1)
  let path = `${folder}_rels/${part.slice(folder.length)}.rels`
  let bytes = zip.read(path)
  if (bytes === null) return []

  let relationships: Relationship[] = []
  for (let relationship of children(parseOf(decode(bytes, path), path), 'Relationship')) {
    let { Id: id, Type: type, Target: target, TargetMode: mode } = relationship.attributes
    if (id === undefined || type === undefined || target === undefined || mode === 'External') {
      continue
    }
    let namespace = type.slice(0, type.lastIndexOf('/'))
    if (!RELATIONSHIPS.includes(namespace)) continue
    relationships.push({
      id,
      type: type.slice(namespace.length + 1),
      path: resolve(folder, target),
    })
  }
  return relationships
}

// Part 2 §9.3.3.1: a target is relative to the folder of the part that has the relationship, or to
// the root of the package when it starts with a slash. Part names in the ZIP file have no slash in
// front.
function resolve(folder: string, target: string) {
  let segments = target.startsWith('/') ? [] : folder.split('/').filter((segment) => segment !== '')
  for (let segment of target.split('/')) {
    if (segment === '..') segments.pop()
    else if (segment !== '.' && segment !== '') segments.push(segment)
  }
  return segments.join('/')
}

// The relationship id of a sheet is an attribute in the namespace of relationships, whatever its
// prefix. A prefix means what the nearest element that declares it says, from the sheet outwards, so
// a prefix that an inner element binds to another namespace isn't read.
function relationshipId(sheet: Element, around: Element[]) {
  let seen = new Set<string>()
  for (let element of [sheet, ...around]) {
    for (let [name, value] of Object.entries(element.attributes)) {
      if (!name.startsWith('xmlns:')) continue
      let prefix = name.slice('xmlns:'.length)
      if (seen.has(prefix)) continue
      seen.add(prefix)
      if (!RELATIONSHIPS.includes(value)) continue
      let id = sheet.attributes[`${prefix}:id`]
      if (id !== undefined) return id
    }
  }
  return null
}

function readPart(zip: Zip, path: string) {
  return parseOf(readText(zip, path), path)
}

function readText(zip: Zip, path: string) {
  let bytes = zip.read(path)
  if (bytes === null) throw new ParseError(`Expected a part ${quote(path)} in the XLSX file`, null)
  return decode(bytes, path)
}

function decode(bytes: Uint8Array, path: string) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    throw new ParseError(`Expected UTF-8 in ${quote(path)}`, null, { cause: error })
  }
}

function parseOf(text: string, path: string) {
  return withPath(path, () => parseXml(text))
}

// Sheets and their strings are read from the XML reader's tape, without an object per element, as
// they hold most of a workbook
function tapeOf(text: string, path: string) {
  return withPath(path, () => readTape(text))
}

function withPath<T>(path: string, read: () => T) {
  try {
    return read()
  } catch (error) {
    if (!(error instanceof ParseError)) throw error
    throw new ParseError(`${error.message} in ${quote(path)}`, error.location, { cause: error })
  }
}

// §18.4.8 si: a string is the text of its `t`, or of the `t` of each of its runs, `r`, each with
// its own escapes. Its phonetic
// runs, `rPh`, are a reading aid that a cell doesn't show.
function readSharedStrings(tape: Tape) {
  let strings: string[] = []
  for (let si = tape.firstChild[tape.root]; si !== -1; si = tape.nextSibling[si]) {
    if (localName(tape, si) === 'si') strings.push(readString(tape, si))
  }
  return strings
}

function readString(tape: Tape, index: number) {
  let value = ''
  for (let node = tape.firstChild[index]; node !== -1; node = tape.nextSibling[node]) {
    let name = localName(tape, node)
    if (name === 't') value += unescapeString(textIn(tape, node))
    else if (name === 'r') value += unescapeString(textIn(tape, childIn(tape, node, 't')))
  }
  return value
}

// §22.9.2.19 ST_Xstring: a character that XML can't hold, such as a carriage return, is written as
// `_x` and 4 hexadecimal digits of its code, followed by `_`, as in `_x000D_`. An underscore that
// starts such an escape is written as `_x005F_`.
function unescapeString(value: string) {
  if (!value.includes('_x')) return value
  let result = ''
  let i = 0
  while (i < value.length) {
    if (
      value.charCodeAt(i) === UNDERSCORE &&
      value.charCodeAt(i + 1) === LOWER_X &&
      value.charCodeAt(i + 6) === UNDERSCORE
    ) {
      let code = 0
      let valid = true
      for (let j = i + 2; j < i + 6; j++) {
        let digit = hexDigit(value.charCodeAt(j))
        if (digit === -1) valid = false
        code = code * 16 + digit
      }
      if (valid) {
        result += String.fromCharCode(code)
        i += 7
        continue
      }
    }
    result += value[i]
    i++
  }
  return result
}

function hexDigit(code: number) {
  if (code >= DIGIT_0 && code <= DIGIT_9) return code - DIGIT_0
  if (code >= UPPER_A && code <= UPPER_F) return code - UPPER_A + 10
  if (code >= LOWER_A && code <= LOWER_F) return code - LOWER_A + 10
  return -1
}

type DateFormat = 'date' | 'datetime' | 'time' | null

// §18.8.10 cellXfs: a cell's style `s` is the index of a format record, whose `numFmtId` is a format
// of `numFmts` (§18.8.31) or a built-in one (§18.8.30)
function readDateFormats(root: Element): DateFormat[] {
  // Classified once, as every style may refer to the same format
  let custom = new Map<string, DateFormat>()
  for (let format of children(child(root, 'numFmts'), 'numFmt')) {
    let { numFmtId: id, formatCode: code } = format.attributes
    if (id !== undefined && code !== undefined) custom.set(id, classify(code))
  }
  return children(child(root, 'cellXfs'), 'xf').map((xf) => {
    let id = xf.attributes.numFmtId ?? '0'
    return custom.has(id) ? custom.get(id)! : builtInFormat(id)
  })
}

// §18.8.30: the built-in formats of dates and times. 46, `[h]:mm:ss`, is a duration, not a time
// of day. 27 to 36 and 50 to 58 depend on an East Asian locale, and are left as numbers.
function builtInFormat(id: string): DateFormat {
  switch (id) {
    case '14':
    case '15':
    case '16':
    case '17':
      return 'date'
    case '18':
    case '19':
    case '20':
    case '21':
    case '45':
    case '47':
      return 'time'
    case '22':
      return 'datetime'
    default:
      return null
  }
}

// §18.8.31: a format shows a date with `y`, `d` or `m`, and a time with `h` or `s`, where `m` next
// to them is minutes. Text in quotes, a character after `\`, `_` or `*`, and a part in brackets
// such as a color are no codes. `AM/PM` and `A/P` are, and `E+` is a number's exponent. A format
// can have up to four sections, of which the first one formats a date. A digit placeholder, `0`,
// `#` or `?`, or a percent sign makes it a number's format, such as `#,##0.00 EUR` or `USD 0.00`,
// whose letters are text. The zeros after the point of seconds, as in `mm:ss.00`, are fractions of
// a second instead.
function classify(code: string): DateFormat {
  let date = false
  let time = false
  let month = false
  // The last code was `s`, and then the last one was its point or a zero after it
  let seconds = false
  let fraction = false
  for (let i = 0; i < code.length; i++) {
    let char = code[i]
    let afterSeconds = seconds
    let inFraction = fraction
    seconds = false
    fraction = false
    if (char === ';') break
    if (char === '.' && afterSeconds) {
      fraction = true
    } else if (char === '0' && inFraction) {
      fraction = true
    } else if (char === '0' || char === '#' || char === '?' || char === '%') {
      return null
    } else if (char === '"') {
      let end = code.indexOf('"', i + 1)
      i = end === -1 ? code.length : end
    } else if (char === '\\' || char === '_' || char === '*') {
      i++
    } else if (char === '[') {
      let end = code.indexOf(']', i)
      let inside = code.slice(i + 1, end === -1 ? code.length : end).toLowerCase()
      // `[h]`, `[mm]` or `[ss]`: a duration, which counts past a day
      if (
        inside !== '' &&
        [...inside].every((letter) => letter === 'h' || letter === 'm' || letter === 's')
      ) {
        return null
      }
      i = end === -1 ? code.length : end
    } else if (code.slice(i, i + 7).toLowerCase() === 'general') {
      // A number as it is, whatever text is around it, such as `General EUR`
      return null
    } else if (code.slice(i, i + 5).toUpperCase() === 'AM/PM') {
      time = true
      i += 4
    } else if (code.slice(i, i + 3).toUpperCase() === 'A/P') {
      time = true
      i += 2
    } else {
      let lower = char.toLowerCase()
      let next = code.charCodeAt(i + 1)
      if (lower === 'e' && (next === PLUS || next === MINUS)) i++
      else if (lower === 'y' || lower === 'd' || lower === 'e' || lower === 'g') date = true
      else if (lower === 'h') time = true
      else if (lower === 's') {
        time = true
        seconds = true
      } else if (lower === 'm') month = true
    }
  }
  if (month && !time) date = true
  if (date) return time ? 'datetime' : 'date'
  return time ? 'time' : null
}

// §18.3.1.73 row and §18.3.1.4 c: each row's number is `r`, and each cell's reference, such as
// `B5`, is its `r`. Both may be left out, and then follow the row or the cell before.
function readSheet(
  tape: Tape,
  size: number,
  sheet: string,
  strings: string[],
  formats: DateFormat[],
  date1904: boolean,
  table: boolean
): Row[] {
  let rows: Row[] = []
  // A hostile file could write one cell far to the right on each row, and every cell before it
  // would be an empty one. A sheet holds fewer cells than characters.
  let budget = size
  let previous = 0
  let data = childIn(tape, tape.root, 'sheetData')
  for (
    let row = data === -1 ? -1 : tape.firstChild[data];
    row !== -1;
    row = tape.nextSibling[row]
  ) {
    if (localName(tape, row) !== 'row') continue
    let r = attributesOf(tape, row).r
    let number = r === undefined ? previous + 1 : wholeNumber(r)
    if (number === null || number <= previous || number > MAX_ROW) {
      throw new ParseError(
        `Expected a row number after ${previous} and up to ${MAX_ROW}, got ${quote(r ?? String(number))} in sheet ${quote(sheet)}`,
        null
      )
    }
    previous = number
    let where: Location = { type: 'line', line: number }

    let cells: string[] = []
    let column = 0
    for (let cell = tape.firstChild[row]; cell !== -1; cell = tape.nextSibling[cell]) {
      if (localName(tape, cell) !== 'c') continue
      let attributes = attributesOf(tape, cell)
      let reference = attributes.r
      let next = column + 1
      if (reference !== undefined) {
        let parsed = parseReference(reference)
        if (parsed === null || parsed.row !== number || parsed.column <= column) {
          throw new ParseError(
            `Expected a cell after column ${column} in row ${number}, got ${quote(reference)} in sheet ${quote(sheet)}`,
            where
          )
        }
        next = parsed.column
      }
      if (next > MAX_COLUMN) {
        throw new ParseError(
          `Expected at most ${MAX_COLUMN} columns in row ${number} of sheet ${quote(sheet)}`,
          where
        )
      }
      column = next

      let value = readCell(
        tape,
        cell,
        attributes,
        strings,
        formats,
        date1904,
        table,
        () => `in cell ${reference ?? `${columnName(column)}${number}`} of sheet ${quote(sheet)}`,
        where
      )
      if (value === '') continue
      budget -= column - cells.length
      if (budget < 0) {
        throw new ParseError(
          `Expected the cells of sheet ${quote(sheet)} to fit in its size, got one in column ${columnName(column)} of row ${number}`,
          where
        )
      }
      while (cells.length < column - 1) cells.push('')
      cells.push(value)
    }
    if (cells.length > 0) rows.push({ line: number, cells })
  }
  if (!table) return rows

  // The empty cells that fill the rows count against the same budget, as a row far to the right
  // would fill every other one
  let width = 0
  for (let row of rows) if (row.cells.length > width) width = row.cells.length
  for (let row of rows) {
    budget -= width - row.cells.length
    if (budget < 0) {
      throw new ParseError(
        `Expected the cells of sheet ${quote(sheet)} to fit in its size, got rows of ${width} columns`,
        null
      )
    }
    while (row.cells.length < width) row.cells.push('')
  }
  return rows
}

// §18.18.11 ST_CellType: the type `t` of a cell says what its value `v` holds
function readCell(
  tape: Tape,
  cell: number,
  attributes: Record<string, string>,
  strings: string[],
  formats: DateFormat[],
  date1904: boolean,
  table: boolean,
  where: () => string,
  location: Location
): string {
  let type = attributes.t ?? 'n'
  if (type === 'inlineStr') {
    let inline = childIn(tape, cell, 'is')
    return inline === -1 ? '' : readString(tape, inline)
  }

  let v = childIn(tape, cell, 'v')
  if (v === -1) {
    // A formula without the value it last had is no empty cell, and isn't computed here
    if (childIn(tape, cell, 'f') !== -1) {
      throw new ParseError(`Expected the value of a formula ${where()}`, location)
    }
    return ''
  }
  let value = textIn(tape, v)
  switch (type) {
    case 'n': {
      let style = attributes.s === undefined ? 0 : wholeNumber(attributes.s)
      if (style === null || (style >= formats.length && style !== 0)) {
        throw new ParseError(
          `Expected a style of the workbook, got ${quote(attributes.s ?? '')} ${where()}`,
          location
        )
      }
      let number = parseNumber(value)
      if (number === null) {
        throw new ParseError(`Expected a number, got ${quote(value)} ${where()}`, location)
      }
      let format = formats[style] ?? null
      if (format === null) return table && decimals(number) === 3 ? `${number}0` : number
      let date = toDate(Number(number), format, date1904)
      if (date === null) {
        throw new ParseError(
          `Expected a date from 1900 to 9999, got ${quote(value)} ${where()}`,
          location
        )
      }
      return date
    }
    case 's': {
      let index = wholeNumber(value)
      if (index === null || index >= strings.length) {
        throw new ParseError(
          `Expected one of the ${strings.length} shared strings, got ${quote(value)} ${where()}`,
          location
        )
      }
      return strings[index]
    }
    case 'b':
      if (value === '0' || value === '1') return value === '1' ? 'TRUE' : 'FALSE'
      throw new ParseError(`Expected a boolean, 0 or 1, got ${quote(value)} ${where()}`, location)
    case 'str':
    case 'e':
    case 'd':
      return unescapeString(value)
    default:
      throw new ParseError(`Expected a cell type, got ${quote(type)} ${where()}`, location)
  }
}

function decimals(number: string) {
  let point = number.indexOf('.')
  return point === -1 ? 0 : number.length - point - 1
}

// A number as a spreadsheet stores it, `xsd:double`, such as `-48.17`, `12.340000000000003` or
// `1.5E-2`, as a decimal number of at most 15 significant digits: the precision a spreadsheet
// shows, so the digits a double adds to `12.34` aren't read as part of the amount. `null` when it
// isn't a number.
export function parseNumber(value: string): string | null {
  let i = 0
  let negative = value.charCodeAt(0) === MINUS
  if (negative || value.charCodeAt(0) === PLUS) i++

  // The digits without the point, and how many of them come before it
  let digits = ''
  let point = -1
  for (; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code >= DIGIT_0 && code <= DIGIT_9) digits += value[i]
    else if (code === DOT && point === -1) point = digits.length
    else break
  }
  if (digits === '') return null
  if (point === -1) point = digits.length

  if (value.charCodeAt(i) === UPPER_E || value.charCodeAt(i) === LOWER_E) {
    i++
    let sign = 1
    if (value.charCodeAt(i) === MINUS || value.charCodeAt(i) === PLUS) {
      if (value.charCodeAt(i) === MINUS) sign = -1
      i++
    }
    let exponent = ''
    for (; i < value.length; i++) {
      let code = value.charCodeAt(i)
      if (code < DIGIT_0 || code > DIGIT_9) break
      exponent += value[i]
    }
    let zeros = 0
    while (zeros < exponent.length - 1 && exponent.charCodeAt(zeros) === DIGIT_0) zeros++
    exponent = exponent.slice(zeros)
    if (exponent === '' || exponent.length > 3) return null
    point += sign * Number(exponent)
  }
  if (i !== value.length) return null

  let start = 0
  while (start < digits.length && digits.charCodeAt(start) === DIGIT_0) start++
  digits = digits.slice(start)
  point -= start
  if (digits === '') return '0'
  // A double reaches from about 10^-324 to 10^308
  if (point > 309 || point < -323) return null

  // Rounded half up to 15 digits, of which a carry can add one in front
  if (digits.length > 15) {
    let up = digits.charCodeAt(15) >= DIGIT_5
    digits = digits.slice(0, 15)
    if (up) {
      let carried = ''
      let carry = true
      for (let j = digits.length - 1; j >= 0; j--) {
        let digit: number = digits.charCodeAt(j) - DIGIT_0 + (carry ? 1 : 0)
        carry = digit === 10
        carried = (carry ? '0' : String(digit)) + carried
      }
      if (carry) {
        carried = '1' + carried
        point++
      }
      digits = carried
    }
  }
  let end = digits.length
  while (end > 0 && digits.charCodeAt(end - 1) === DIGIT_0) end--
  digits = digits.slice(0, end)

  let decimal =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`
  return negative ? `-${decimal}` : decimal
}

const DAY = 24 * 60 * 60 * 1000

// §18.17.4.1: a date is the number of days since the start of 1900, with the time of day as its
// fraction. Day 1 is 1900-01-01, and day 60 is 1900-02-29, which doesn't exist but which Lotus 1-2-3
// had, and Excel kept. In the 1904 system, day 0 is 1904-01-01. `null` before day 1 or after
// 9999-12-31.
function toDate(serial: number, format: Exclude<DateFormat, null>, date1904: boolean) {
  // A day past 9999 can still be past the largest double
  if (!Number.isFinite(serial)) return null
  let days = Math.floor(serial)
  // To the second, as a spreadsheet shows a time, which the binary fraction is close to
  let seconds = Math.round((serial - days) * 86400)
  // A time format shows the time of day of a date as well
  if (format === 'time') {
    return serial < 0 ? null : toIsoString((seconds % 86400) * 1000).slice(11, 19)
  }

  let epoch: number
  if (date1904) {
    if (days < 0) return null
    epoch = Date.UTC(1904, 0, 1)
  } else if (days >= 61) {
    epoch = Date.UTC(1899, 11, 30)
  } else if (days >= 1 && days < 60) {
    epoch = Date.UTC(1899, 11, 31)
  } else {
    return null
  }
  // A date format shows the day, also of a time just before midnight
  let time = epoch + days * DAY + (format === 'date' ? 0 : seconds * 1000)
  if (time > Date.UTC(9999, 11, 31, 23, 59, 59)) return null
  let iso = toIsoString(time)
  return format === 'date' ? iso.slice(0, 10) : iso.slice(0, 19)
}

function toIsoString(time: number) {
  return new Date(time).toISOString()
}

// `B5` is column 2 of row 5: the letters count in base 26, with A as 1
function parseReference(reference: string) {
  let column = 0
  let i = 0
  for (; i < reference.length; i++) {
    let code = reference.charCodeAt(i)
    if (code < UPPER_A || code > UPPER_Z) break
    column = column * 26 + (code - UPPER_A + 1)
    if (column > MAX_COLUMN) return null
  }
  let row = wholeNumber(reference.slice(i))
  if (i === 0 || row === null || row === 0) return null
  return { column, row }
}

function columnName(column: number) {
  let name = ''
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(UPPER_A + ((n - 1) % 26)) + name
  }
  return name
}

function wholeNumber(value: string) {
  if (value === '' || value.length > 9) return null
  let number = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code < DIGIT_0 || code > DIGIT_9) return null
    number = number * 10 + (code - DIGIT_0)
  }
  return number
}

function child(element: Element | null, name: string): Element | null {
  if (element === null) return null
  for (let node of element.nodes) {
    if (node.kind === 'element' && node.name === name) return node
  }
  return null
}

function children(element: Element | null, name: string): Element[] {
  if (element === null) return []
  let found: Element[] = []
  for (let node of element.nodes) {
    if (node.kind === 'element' && node.name === name) found.push(node)
  }
  return found
}

const NO_ATTRIBUTES: Record<string, string> = Object.freeze(Object.create(null))

function attributesOf(tape: Tape, index: number) {
  return tape.attributes.get(index) ?? NO_ATTRIBUTES
}

// The first child of that name, or -1
function childIn(tape: Tape, index: number, name: string) {
  if (index === -1) return -1
  for (let node = tape.firstChild[index]; node !== -1; node = tape.nextSibling[node]) {
    if (localName(tape, node) === name) return node
  }
  return -1
}

// The text of an element, around its children
function textIn(tape: Tape, index: number) {
  if (index === -1) return ''
  let value = ''
  for (let node = tape.firstChild[index]; node !== -1; node = tape.nextSibling[node]) {
    value += tape.textBefore[node]
  }
  return value + tape.textAtEnd[index]
}
