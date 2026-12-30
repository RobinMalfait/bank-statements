import { ParseError } from '@robinmalfait/bank-statement-core'
import { describe, expect, it } from 'vitest'
import { writeXlsx, writeZip, type Cell, type Workbook } from './testing.ts'
import { parseNumber, readXlsx } from './xlsx.ts'
import { readZip } from './zip.ts'

function sheet(rows: Cell[][], workbook: Omit<Workbook, 'sheets'> = {}) {
  return readXlsx(readZip(writeXlsx({ sheets: [{ name: 'Sheet1', rows }], ...workbook }))).sheets[0]
    .rows
}

function cells(rows: Cell[][], workbook: Omit<Workbook, 'sheets'> = {}) {
  return sheet(rows, workbook).map((row) => row.cells)
}

// Rewrites one part of an XLSX file, for what `writeXlsx` doesn't write
function withPart(bytes: Uint8Array, name: string, change: (xml: string) => string) {
  let zip = readZip(bytes)
  return writeZip(
    zip.names.map((part): [string, Uint8Array] => {
      let contents = zip.read(part)!
      if (part !== name) return [part, contents]
      return [part, new TextEncoder().encode(change(new TextDecoder().decode(contents)))]
    })
  )
}

let number = (value: string, s?: number): Cell => ({ value, s })
let string = (value: string): Cell => ({ t: 's', value })

describe('numbers', () => {
  // A double has about 17 significant digits, of which a spreadsheet shows 15
  it.each([
    ['-48.17', '-48.17'],
    ['12.340000000000003', '12.34'],
    ['-27.199999999999999', '-27.2'],
    ['7.0000000000000007E-2', '0.07'],
    ['1.5E-2', '0.015'],
    ['1.5E-0002', '0.015'],
    ['1E+00021', '1000000000000000000000'],
    ['1E+21', '1000000000000000000000'],
    ['999999999999999.94', '1000000000000000'],
    ['0.1234567890123456', '0.123456789012346'],
    ['-0', '0'],
    ['000120.500', '120.5'],
    ['46385', '46385'],
  ])('reads %s as %s', (written, read) => {
    expect(parseNumber(written)).toBe(read)
    expect(cells([[number(written)]])).toEqual([[read]])
  })

  it.each([
    '',
    '-',
    '.',
    '1.2.3',
    '1e',
    '1E+1234',
    '1E+999',
    '1E-400',
    'INF',
    'NaN',
    '0x10',
    ' 1',
    '1,5',
  ])('refuses %j', (written) => {
    expect(parseNumber(written)).toBeNull()
  })

  it('throws on a cell that holds no number, with the cell and the sheet', () => {
    expect(() => cells([[string('Bedrag')], [null, number('12,5')]])).toThrow(
      new ParseError('Expected a number, got "12,5" in cell B2 of sheet "Sheet1"', {
        type: 'line',
        line: 2,
      })
    )
  })
})

describe('dates', () => {
  let date = (value: string, format: number, date1904 = false) =>
    cells([[number(value, 1)]], { styles: [0, format], date1904 })[0][0]

  // §18.17.4.1, and the days Excel shows for them
  it.each([
    ['1', '1900-01-01'],
    ['59', '1900-02-28'],
    ['61', '1900-03-01'],
    ['45658', '2025-01-01'],
    ['46385', '2026-12-29'],
    ['2958465', '9999-12-31'],
  ])('reads day %s as %s', (serial, iso) => {
    expect(date(serial, 14)).toBe(iso)
  })

  it.each(['0', '60', '-1', '2958466'])('throws on day %s, which is no date', (serial) => {
    expect(() => date(serial, 14)).toThrow(
      `Expected a date from 1900 to 9999, got "${serial}" in cell A1 of sheet "Sheet1"`
    )
  })

  it('reads the day of a date just before midnight, and the day after it with its time', () => {
    expect(date('45658.999999', 14)).toBe('2025-01-01')
    expect(date('2958465.9', 14)).toBe('9999-12-31')
    expect(date('45658.999999', 22)).toBe('2025-01-02T00:00:00')
  })

  it('throws on a date system that is neither true nor false', () => {
    let bytes = withPart(writeXlsx({ sheets: [] }), 'xl/workbook.xml', (xml) =>
      xml.replace('<workbookPr/>', '<workbookPr date1904="tru"/>')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected date1904 to be true or false, got "tru"'
    )
  })

  it('counts from 1904 when the workbook does', () => {
    expect(date('0', 14, true)).toBe('1904-01-01')
    expect(date('1', 14, true)).toBe('1904-01-02')
    expect(date('1462', 14, true)).toBe('1908-01-02')
  })

  it('reads the time of a date and a time, to the second', () => {
    expect(date('45658.5', 22)).toBe('2025-01-01T12:00:00')
    // 10:30:15 is 0.43767361… of a day, which a double doesn't hold exactly
    expect(date('45658.437673611108', 22)).toBe('2025-01-01T10:30:15')
    expect(date('45658.99999999', 22)).toBe('2025-01-02T00:00:00')
    expect(date('0.75', 20)).toBe('18:00:00')
    expect(date('45658.75', 20)).toBe('18:00:00')
    expect(date('0.29166666666666669', 20)).toBe('07:00:00')
  })

  // §18.8.31, with the formats that Argenta, Saxo and other writers use
  it.each([
    ['dd\\-mm\\-yyyy', '2025-01-01'],
    ['dd\\-mmm\\-yyyy', '2025-01-01'],
    ['dd\\-mmm\\-yyyy\\ hh:mm:ss', '2025-01-01T00:00:00'],
    ['[$-813]dd/mm/yyyy;@', '2025-01-01'],
    ['mmm yyyy', '2025-01-01'],
    ['d/m/yy h:mm AM/PM', '2025-01-01T00:00:00'],
    ['hh:mm', '00:00:00'],
    ['yyyy-mm-dd hh:mm:ss.00', '2025-01-01T00:00:00'],
    ['#,##0.00 EUR', '45658'],
    ['USD #,##0.00', '45658'],
    ['0.00 GBP', '45658'],
    ['0.00 CHF', '45658'],
    ['0%', '45658'],
    ['# ?/?', '45658'],
    ['bb', '45658'],
    ['#,##0.00', '45658'],
    ['0.00E+00', '45658'],
    ['"Day "0', '45658'],
    ['[Red]0.00;[Blue]-0.00', '45658'],
    ['[h]:mm:ss', '45658'],
    ['General', '45658'],
    ['[Red]General', '45658'],
    ['General;General', '45658'],
    ['General EUR', '45658'],
    ['@', '45658'],
  ])('reads a number with the format %s as %s', (code, read) => {
    let value = code === 'hh:mm' ? '0' : '45658'
    expect(
      cells([[number(value, 1)]], { formats: [{ id: 164, code }], styles: [0, 164] })[0][0]
    ).toBe(read)
  })

  it('takes a format of the workbook over the built-in one of the same id, as Saxo writes', () => {
    expect(
      cells([[number('45658', 1)]], { formats: [{ id: 14, code: '@' }], styles: [0, 14] })[0][0]
    ).toBe('45658')
  })

  it('throws on the style of a cell that the workbook has none of', () => {
    expect(() => cells([[number('1', 5)]], { styles: [0, 14] })).toThrow(
      'Expected a style of the workbook, got "5" in cell A1 of sheet "Sheet1"'
    )
  })
})

describe('strings', () => {
  it('reads shared strings, inline ones, and the other types as a spreadsheet shows them', () => {
    expect(
      cells([
        [
          string('Naam'),
          { t: 'inlineStr', value: 'inline' },
          { t: 'str', value: 'formula' },
          { t: 'b', value: '1' },
          { t: 'b', value: '0' },
          { t: 'e', value: '#N/A' },
          { t: 'd', value: '2026-12-24T10:30:00' },
        ],
      ])
    ).toEqual([['Naam', 'inline', 'formula', 'TRUE', 'FALSE', '#N/A', '2026-12-24T10:30:00']])
  })

  it('reads characters that XML can only hold as an escape, and underscores that look like one', () => {
    let value = 'line\r\nbreak\ttab\u0001 _x0041_ end '
    expect(cells([[string(value), { t: 'inlineStr', value }]])).toEqual([[value, value]])
  })

  it('reads the runs of a rich text string, without its phonetic reading', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('x')]] }] }),
      'xl/sharedStrings.xml',
      (xml) =>
        xml.replace(
          '<si><t>x</t></si>',
          '<si><r><rPr><b/></rPr><t>Lokale </t></r><r><t xml:space="preserve">waarde </t></r><rPh sb="0" eb="1"><t>ろ</t></rPh></si>'
        )
    )
    expect(readXlsx(readZip(bytes)).sheets[0].rows[0].cells).toEqual(['Lokale waarde '])
  })

  it('reads the escapes of each run on their own, not one that two runs make together', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('x')]] }] }),
      'xl/sharedStrings.xml',
      (xml) =>
        xml.replace('<si><t>x</t></si>', '<si><r><t>a_x00</t></r><r><t>41_b_x000D_</t></r></si>')
    )
    expect(readXlsx(readZip(bytes)).sheets[0].rows[0].cells).toEqual(['a_x0041_b\r'])
  })

  it('throws on a shared string that the workbook doesn’t have', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('x')]] }] }),
      'xl/worksheets/sheet1.xml',
      (xml) => xml.replace('<v>0</v>', '<v>1</v>')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected one of the 1 shared strings, got "1" in cell A1 of sheet "S"'
    )
  })
})

describe('rows', () => {
  it('leaves out rows without values and the empty cells at the end of a row', () => {
    expect(
      sheet([
        [string('Rekening'), string('Bedrag'), string('Mededeling')],
        [string('BE68 5390 0754 7034'), null, string('')],
        [null, { s: 0 }, null],
        [string(''), number('1')],
      ])
    ).toEqual([
      { line: 1, cells: ['Rekening', 'Bedrag', 'Mededeling'] },
      { line: 2, cells: ['BE68 5390 0754 7034'] },
      { line: 4, cells: ['', '1'] },
    ])
  })

  it('reads rows and cells without a reference as the ones after the one before', () => {
    expect(sheet([[string('a'), null, string('c')], [string('d')]], { references: false })).toEqual(
      [
        // Without references, a left out cell can't leave a gap
        { line: 1, cells: ['a', 'c'] },
        { line: 2, cells: ['d'] },
      ]
    )
  })

  it('keeps the numbers of rows after a gap', () => {
    let rows = readXlsx(
      readZip(
        writeXlsx({
          sheets: [{ name: 'S', rows: [[string('a')], [string('b')]], numbers: [3, 10] }],
        })
      )
    ).sheets[0].rows
    expect(rows.map(({ line }) => line)).toEqual([3, 10])
  })

  it('throws on a formula without its value, instead of reading an empty cell', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('a'), number('1')]] }] }),
      'xl/worksheets/sheet1.xml',
      (xml) => xml.replace('<v>1</v>', '<f>SUM(C1:C9)</f>')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected the value of a formula in cell B1 of sheet "S"'
    )
  })

  it('throws on cells out of order', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('a'), string('b')]] }] }),
      'xl/worksheets/sheet1.xml',
      (xml) => xml.replace('r="B1"', 'r="A2"')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected a cell after column 1 in row 1, got "A2" in sheet "S"'
    )
  })

  // A file of a few bytes per row would otherwise take thousands of empty cells per row
  it('throws on a sheet with more cells than characters', () => {
    let rows = Array.from({ length: 50 }, (): Cell[] => [
      ...Array.from({ length: 1999 }, () => null),
      number('1'),
    ])
    expect(() => sheet(rows)).toThrow(
      /^Expected the cells of sheet "Sheet1" to fit in its size, got one in column BXX of row \d+$/
    )
  })
})

describe('workbooks', () => {
  it('reads every worksheet in the order of the tabs', () => {
    let bytes = writeXlsx({
      sheets: [
        { name: 'Transacties', rows: [[string('a')]] },
        { name: '_Transacties', rows: [] },
        { name: 'Bookings', rows: [[number('1')]] },
      ],
    })
    expect(readXlsx(readZip(bytes))).toEqual({
      sheets: [
        { name: 'Transacties', rows: [{ line: 1, cells: ['a'] }] },
        { name: '_Transacties', rows: [] },
        { name: 'Bookings', rows: [{ line: 1, cells: ['1'] }] },
      ],
    })
  })

  it('finds the parts by their relationships, with any prefix and absolute targets', () => {
    let bytes = writeXlsx({ sheets: [{ name: 'S', rows: [[string('a')]] }] })
    bytes = withPart(bytes, 'xl/workbook.xml', (xml) =>
      xml.replace('xmlns:r=', 'xmlns:rel=').replace('r:id=', 'rel:id=')
    )
    bytes = withPart(bytes, 'xl/_rels/workbook.xml.rels', (xml) =>
      xml.replace('Target="worksheets/sheet1.xml"', 'Target="/xl/worksheets/./sheet1.xml"')
    )
    expect(readXlsx(readZip(bytes)).sheets[0].rows).toEqual([{ line: 1, cells: ['a'] }])
  })

  it('reads the prefix of a sheet’s relationship id as the nearest element around it binds it', () => {
    let bytes = withPart(
      writeXlsx({ sheets: [{ name: 'S', rows: [[string('a')]] }] }),
      'xl/workbook.xml',
      (xml) => xml.replace('<sheets>', '<sheets xmlns:r="urn:example:other">')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected a part for sheet "S" in "xl/workbook.xml"'
    )
  })

  it('throws on two sheets of the same part, which would read its rows twice', () => {
    let bytes = withPart(
      writeXlsx({
        sheets: [
          { name: 'A', rows: [[string('a')]] },
          { name: 'B', rows: [] },
        ],
      }),
      'xl/workbook.xml',
      (xml) => xml.replace('r:id="rId4"', 'r:id="rId3"')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(
      'Expected each sheet in its own part, got "xl/worksheets/sheet1.xml" twice'
    )
  })

  it('throws on a ZIP file without a workbook, and on a document of another kind', () => {
    expect(() => readXlsx(readZip(writeZip([['a.cod', new Uint8Array(1)]])))).toThrow(
      'Expected an XLSX file, got a ZIP file without a workbook'
    )
    let document = withPart(writeXlsx({ sheets: [] }), 'xl/workbook.xml', () => '<document/>')
    expect(() => readXlsx(readZip(document))).toThrow(
      'Expected a workbook in "xl/workbook.xml", got a document'
    )
  })

  it('throws on broken XML, with the part it is in', () => {
    let bytes = withPart(writeXlsx({ sheets: [{ name: 'S', rows: [] }] }), 'xl/styles.xml', (xml) =>
      xml.replace('</styleSheet>', '')
    )
    expect(() => readXlsx(readZip(bytes))).toThrow(/^Expected .* in "xl\/styles.xml"$/)
  })
})
