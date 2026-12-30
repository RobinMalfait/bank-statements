import { ParseError } from '@robinmalfait/bank-statement-core'
import { growth } from '@robinmalfait/bank-statement-core/testing'
import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { writeXlsx, writeZip, type Cell } from './testing.ts'
import { readXlsx } from './xlsx.ts'
import { readZip } from './zip.ts'

// Fliegel and Van Flandern's Julian day number, a count of days that doesn't use `Date`: a
// spreadsheet's day is the Julian day minus that of 1899-12-30, from 1900-03-01 on
function julianDay(year: number, month: number, day: number) {
  let a = Math.floor((14 - month) / 12)
  let y = year + 4800 - a
  let m = month + 12 * a - 3
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  )
}
const EPOCH = julianDay(1899, 12, 30)

let pad = (value: number, length = 2) => `${value}`.padStart(length, '0')

let date = fc
  .record({
    year: fc.integer({ min: 1901, max: 9999 }),
    month: fc.integer({ min: 1, max: 12 }),
    day: fc.integer({ min: 1, max: 28 }),
    seconds: fc.integer({ min: 0, max: 86399 }),
  })
  .map(({ year, month, day, seconds }) => ({
    serial: julianDay(year, month, day) - EPOCH,
    seconds,
    iso: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    time: `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`,
  }))

// A decimal number of at most 15 significant digits, as someone types it, and the double a
// spreadsheet stores for it, written with as many digits as it takes or with 17, as Excel does
let decimal = fc
  .record({
    digits: fc.bigInt({ min: 0n, max: 10n ** 15n - 1n }),
    scale: fc.integer({ min: 0, max: 18 }),
    negative: fc.boolean(),
    long: fc.boolean(),
  })
  .map(({ digits, scale, negative, long }) => {
    let written = `${digits}`.padStart(scale + 1, '0')
    let whole = written.slice(0, written.length - scale).replace(/^0+(?=\d)/, '')
    let fraction = written.slice(written.length - scale).replace(/0+$/, '')
    let text = fraction === '' ? whole : `${whole}.${fraction}`
    if (negative && text !== '0') text = `-${text}`
    let double = Number(text)
    return { text, value: long ? double.toPrecision(17) : String(double) }
  })

type Generated = { cell: Cell; text: string }

let cell: fc.Arbitrary<Generated> = fc.oneof(
  fc.constant({ cell: null, text: '' }),
  fc.constant({ cell: { s: 0 }, text: '' }),
  fc.string({ unit: 'grapheme', maxLength: 8 }).map((value) => ({
    cell: { t: 's' as const, value },
    text: value,
  })),
  fc
    .string({
      unit: fc.constantFrom('a', ' ', '\r', '\n', '\t', '\u0001', '_x0041_', '&', '<', '€'),
      maxLength: 6,
    })
    .map((value) => ({ cell: { t: 'inlineStr' as const, value }, text: value })),
  decimal.map(({ text, value }) => ({ cell: { value }, text })),
  date.map(({ serial, iso }) => ({ cell: { value: `${serial}`, s: 1 }, text: iso })),
  date.map(({ serial, seconds, iso, time }) => ({
    cell: { value: `${serial + seconds / 86400}`, s: 2 },
    text: `${iso}T${time}`,
  }))
)

let rows = fc.array(fc.array(cell, { maxLength: 6 }), { maxLength: 8 })

it('reads every cell as the text a spreadsheet shows, in its row and column', async () => {
  await fc.assert(
    fc.property(fc.array(rows, { minLength: 1, maxLength: 3 }), fc.boolean(), (sheets, stored) => {
      let bytes = writeXlsx({
        sheets: sheets.map((rows, i) => ({
          name: `Sheet ${i + 1}`,
          rows: rows.map((row) => row.map(({ cell }) => cell)),
        })),
        formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
        styles: [0, 164, 22],
        stored,
      })

      let expected = sheets.map((rows, i) => ({
        name: `Sheet ${i + 1}`,
        rows: rows.flatMap((row, y) => {
          let cells = row.map(({ text }) => text)
          while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
          return cells.length === 0 ? [] : [{ line: y + 1, cells }]
        }),
      }))
      expect(readXlsx(readZip(bytes))).toEqual({ sheets: expected })
    })
  )
})

let valid = writeXlsx({
  sheets: [
    {
      name: 'Verrichtingen',
      rows: [
        [
          { t: 's', value: 'Boekdatum' },
          { t: 's', value: 'Bedrag' },
          { t: 's', value: 'Mededeling' },
        ],
        [
          { value: '46385', s: 1 },
          { value: '-48.17' },
          null,
          { t: 's', value: '+++090/9337/55493+++' },
        ],
        [{ value: '46384', s: 1 }, { value: '12.340000000000003' }, { t: 'inlineStr', value: 'a' }],
      ],
    },
  ],
  formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
  styles: [0, 164],
})

let changes = fc.constantFrom(
  '<',
  '>',
  '"',
  '/',
  '=',
  ' ',
  'r',
  's',
  't',
  'v',
  'A',
  '1',
  '9',
  '-',
  '.',
  '_',
  'x',
  'E',
  ''
)

it('either reads an XLSX file with one character of a part changed or throws an error that says what it expected', async () => {
  let zip = readZip(valid)
  let parts = zip.names.map((name) => [name, new TextDecoder().decode(zip.read(name)!)] as const)
  await fc.assert(
    fc.property(fc.nat({ max: parts.length - 1 }), fc.nat(), changes, (part, at, change) => {
      let [name, xml] = parts[part]
      let position = at % xml.length
      let changed = xml.slice(0, position) + change + xml.slice(position + 1)
      let bytes = writeZip(
        parts.map(([other, contents]): [string, Uint8Array] => [
          other,
          new TextEncoder().encode(other === name ? changed : contents),
        ])
      )
      try {
        readXlsx(readZip(bytes))
      } catch (error) {
        expect(error).toBeInstanceOf(ParseError)
        expect((error as ParseError).message).toMatch(/^Expected /)
      }
    })
  )
})

it('reads a sheet in linear time', () => {
  let input = (size: number) =>
    writeXlsx({
      sheets: [
        {
          name: 'S',
          rows: Array.from({ length: size }, (_, i): Cell[] => [
            { value: `${46000 + (i % 300)}`, s: 1 },
            { value: `-${i}.5` },
            { t: 's', value: `Mededeling ${i % 50}` },
          ]),
        },
      ],
      styles: [0, 14],
    })
  expect(growth(input, (bytes) => readXlsx(readZip(bytes)), 500)).toBeLessThan(8)
})
