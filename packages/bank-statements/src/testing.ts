// Writes XLSX files for the tests, the way Excel lays them out, with Node's zlib as the DEFLATE and
// CRC-32 that the readers are checked against. Only the tests use it.

import { crc32, deflateRawSync } from 'node:zlib'

// A cell as the sheet writes it. `value` is the string itself for `s` and `inlineStr`, which the
// writer puts in the shared strings or the cell, and the text of `<v>` otherwise. Without a value,
// the cell has no `<v>`, as Excel writes a cell that only has a style. `null` leaves the cell out.
export type Cell = {
  t?: 'n' | 's' | 'str' | 'inlineStr' | 'b' | 'e' | 'd'
  value?: string
  s?: number
} | null

export type Workbook = {
  sheets: { name: string; rows: Cell[][]; numbers?: number[] }[]
  // §18.8.31: custom formats, from id 164
  formats?: { id: number; code: string }[]
  // §18.8.10: the format of each style, by its index
  styles?: number[]
  date1904?: boolean
  // Leaves out the `r` of rows and cells, which the specification allows
  references?: boolean
  // ZIP method 0 instead of 8
  stored?: boolean
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships'

export function writeXlsx(workbook: Workbook): Uint8Array {
  let strings: string[] = []
  let index = new Map<string, number>()
  let shared = (value: string) => {
    let found = index.get(value)
    if (found === undefined) {
      found = strings.length
      strings.push(value)
      index.set(value, found)
    }
    return found
  }
  let references = workbook.references ?? true

  let sheets = workbook.sheets.map(({ rows, numbers }) => {
    let xml = rows
      .map((cells, y) => {
        let number = numbers?.[y] ?? y + 1
        let row = cells
          .map((cell, x) => {
            if (cell === null) return ''
            let attributes = references ? ` r="${columnName(x + 1)}${number}"` : ''
            if (cell.s !== undefined) attributes += ` s="${cell.s}"`
            if (cell.t !== undefined && cell.t !== 'n') attributes += ` t="${cell.t}"`
            if (cell.value === undefined) return `<c${attributes}/>`
            if (cell.t === 'inlineStr') return `<c${attributes}><is>${text(cell.value)}</is></c>`
            let value = cell.t === 's' ? `${shared(cell.value)}` : escapeXml(cell.value)
            return `<c${attributes}><v>${value}</v></c>`
          })
          .join('')
        return `<row${references ? ` r="${number}"` : ''}>${row}</row>`
      })
      .join('')
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}"><sheetData>${xml}</sheetData></worksheet>`
  })

  let formats = workbook.formats ?? []
  let styles = workbook.styles ?? [0]
  let files: [string, string][] = [
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}"><workbookPr${workbook.date1904 ? ' date1904="1"' : ''}/><sheets>${workbook.sheets
        .map(
          ({ name }, i) =>
            `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 3}"/>`
        )
        .join('')}</sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${RELATIONSHIPS}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${RELATIONSHIPS}/sharedStrings" Target="sharedStrings.xml"/>${sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 3}" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('')}</Relationships>`,
    ],
    [
      'xl/styles.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${MAIN}">${
        formats.length > 0
          ? `<numFmts count="${formats.length}">${formats
              .map(({ id, code }) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)
              .join('')}</numFmts>`
          : ''
      }<cellXfs count="${styles.length}">${styles
        .map(
          (id) =>
            `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0"${id === 0 ? '' : ' applyNumberFormat="1"'}/>`
        )
        .join('')}</cellXfs></styleSheet>`,
    ],
    ...sheets.map((xml, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, xml]),
  ]
  // The shared strings come last, once the sheets have added theirs
  files.push([
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="${MAIN}" count="${strings.length}" uniqueCount="${strings.length}">${strings
      .map((value) => `<si>${text(value)}</si>`)
      .join('')}</sst>`,
  ])

  return writeZip(
    files.map(([name, contents]) => [name, new TextEncoder().encode(contents)]),
    { stored: workbook.stored ?? false }
  )
}

// APPNOTE.TXT 4.3.7, 4.3.12 and 4.3.16: a local file header and the data of each file, then the
// central directory and its end
export function writeZip(files: [string, Uint8Array][], { stored = false } = {}): Uint8Array {
  let local: Uint8Array[] = []
  let central: Uint8Array[] = []
  let offset = 0
  for (let [name, contents] of files) {
    let encodedName = new TextEncoder().encode(name)
    let data = stored ? contents : new Uint8Array(deflateRawSync(contents))
    let crc = crc32(contents)
    let header = new DataView(new ArrayBuffer(30))
    header.setUint32(0, 0x04034b50, true)
    header.setUint16(4, 20, true)
    header.setUint16(6, 1 << 11, true)
    header.setUint16(8, stored ? 0 : 8, true)
    header.setUint32(14, crc, true)
    header.setUint32(18, data.length, true)
    header.setUint32(22, contents.length, true)
    header.setUint16(26, encodedName.length, true)
    local.push(new Uint8Array(header.buffer), encodedName, data)

    let entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(4, 20, true)
    entry.setUint16(6, 20, true)
    entry.setUint16(8, 1 << 11, true)
    entry.setUint16(10, stored ? 0 : 8, true)
    entry.setUint32(16, crc, true)
    entry.setUint32(20, data.length, true)
    entry.setUint32(24, contents.length, true)
    entry.setUint16(28, encodedName.length, true)
    entry.setUint32(42, offset, true)
    central.push(new Uint8Array(entry.buffer), encodedName)
    offset += 30 + encodedName.length + data.length
  }
  let size = central.reduce((total, part) => total + part.length, 0)
  let end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)

  let parts = [...local, ...central, new Uint8Array(end.buffer)]
  let result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (let part of parts) {
    result.set(part, at)
    at += part.length
  }
  return result
}

// A string of a cell, with the characters XML can't hold as `_xHHHH_`, as Excel writes them, also a
// carriage return, which XML would read as a line feed, and the underscore of text that would read as
// such an escape
function text(value: string) {
  let escaped = ''
  for (let [i, char] of [...value].entries()) {
    let code = char.codePointAt(0)!
    if (char === '_' && /^_x[0-9a-fA-F]{4}_/.test([...value].slice(i).join('')))
      escaped += '_x005F_'
    else if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      escaped += `_x${code.toString(16).toUpperCase().padStart(4, '0')}_`
    } else escaped += char
  }
  let preserve = escaped !== escaped.trim() ? ' xml:space="preserve"' : ''
  return `<t${preserve}>${escapeXml(escaped)}</t>`
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function columnName(column: number) {
  let name = ''
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  }
  return name
}
