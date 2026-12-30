// Reads the files of a ZIP file, such as the parts of an XLSX file.
//
// Specification: APPNOTE.TXT, .ZIP File Format Specification, version 6.3.10:
// https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
//
// Section numbers, such as `4.3.12`, refer to it. The central directory at the end of the file lists
// every file, so a file is only found through it, and only read when it's asked for. ZIP64,
// encryption and files split over several disks aren't read, because spreadsheet exports don't
// need them.

import { ParseError, quote } from '@robinmalfait/bank-statement-core'
import { inflate } from './inflate.ts'

// Every runtime has `TextDecoder`, with UTF-8 as the WHATWG Encoding Standard maps it
declare class TextDecoder {
  constructor(label: 'utf-8', options: { fatal: boolean })
  decode(input: Uint8Array): string
}

const LOCAL_FILE_HEADER = 0x04034b50
const CENTRAL_FILE_HEADER = 0x02014b50
const END_OF_CENTRAL_DIRECTORY = 0x06054b50

const STORED = 0
const DEFLATED = 8

// 4.4.4: bit 0 of the general purpose bit flags
const ENCRYPTED = 1 << 0

// DEFLATE writes at least 2 bits for a copy of at most 258 bytes, so no data inflates to more than
// 1032 times its size, and a file that says it does is broken or a zip bomb
const MAX_RATIO = 1032

// Far more than any statement export, and below the longest string JavaScript can hold, which a
// part of an XLSX file becomes. It's also the most that all the files read from one ZIP file add up
// to.
const MAX_SIZE = 256 * 1024 * 1024

// `start` is where the data begins, after the local file header
type Entry = {
  method: number
  crc: number
  compressed: number
  size: number
  offset: number
  start: number
}

export type Zip = {
  // In the order of the central directory
  names: string[]
  // `null` when there's no file of that name
  read(name: string): Uint8Array | null
}

// Whether the bytes start as a ZIP file does: with a local file header, or with the end of the
// central directory of an empty one
export function isZip(bytes: Uint8Array) {
  let signature = uint32(bytes, 0)
  return signature === LOCAL_FILE_HEADER || signature === END_OF_CENTRAL_DIRECTORY
}

export function readZip(bytes: Uint8Array): Zip {
  let end = findEndOfCentralDirectory(bytes)

  // 4.3.16: number of this disk, number of the disk with the start of the central directory, the
  // entries on this disk and in total, the size of the central directory and its offset
  let disk = uint16(bytes, end + 4)
  let directoryDisk = uint16(bytes, end + 6)
  let count = uint16(bytes, end + 10)
  let directorySize = uint32(bytes, end + 12)
  let directoryOffset = uint32(bytes, end + 16)
  if (disk !== 0 || directoryDisk !== 0 || count !== uint16(bytes, end + 8)) {
    throw new ParseError('Expected a ZIP file on a single disk', null)
  }
  // 4.4.1.4: ZIP64 sets these to their largest value and keeps the real ones elsewhere
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new ParseError('Expected a ZIP file without ZIP64 extensions', null)
  }
  if (directoryOffset + directorySize > end) {
    throw new ParseError('Expected the central directory of the ZIP file before its end', null)
  }

  let entries = new Map<string, Entry>()
  let at = directoryOffset
  let directoryEnd = directoryOffset + directorySize
  for (let n = 0; n < count; n++) {
    // 4.3.12: the central file header is 46 bytes, then the name, the extra field and the comment
    if (at + 46 > directoryEnd || uint32(bytes, at) !== CENTRAL_FILE_HEADER) {
      throw new ParseError(`Expected ${count} files in the central directory, got ${n}`, null)
    }
    let flags = uint16(bytes, at + 8)
    let method = uint16(bytes, at + 10)
    let crc = uint32(bytes, at + 16)
    let compressed = uint32(bytes, at + 20)
    let size = uint32(bytes, at + 24)
    let nameLength = uint16(bytes, at + 28)
    let extraLength = uint16(bytes, at + 30)
    let commentLength = uint16(bytes, at + 32)
    let fileDisk = uint16(bytes, at + 34)
    let offset = uint32(bytes, at + 42)
    if (at + 46 + nameLength + extraLength + commentLength > directoryEnd) {
      throw new ParseError('Expected each file header within the central directory', null)
    }
    if (fileDisk !== 0) throw new ParseError('Expected a ZIP file on a single disk', null)

    // 4.4.4: a name is UTF-8 with bit 11 of the flags, and code page 437 without it, which is ASCII
    // for the names of the parts of a spreadsheet. Bytes that aren't valid UTF-8 become U+FFFD, and
    // match no part.
    let name = new TextDecoder('utf-8', { fatal: false }).decode(
      bytes.subarray(at + 46, at + 46 + nameLength)
    )
    if ((flags & ENCRYPTED) !== 0) {
      throw new ParseError(`Expected a ZIP file without encryption, got ${quote(name)}`, null)
    }
    if (method !== STORED && method !== DEFLATED) {
      throw new ParseError(
        `Expected a file that's stored or deflated, got method ${method} for ${quote(name)}`,
        null
      )
    }
    if (compressed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new ParseError('Expected a ZIP file without ZIP64 extensions', null)
    }
    // Two files of the same name could be read as one by us and as the other by another tool
    if (entries.has(name)) {
      throw new ParseError(`Expected one file named ${quote(name)}, got several`, null)
    }
    // 4.3.7: the local file header is 30 bytes, then the name and an extra field, whose lengths
    // can differ from those in the central directory
    if (offset + 30 > directoryOffset || uint32(bytes, offset) !== LOCAL_FILE_HEADER) {
      throw new ParseError(`Expected a local file header for ${quote(name)}`, null)
    }
    let start = offset + 30 + uint16(bytes, offset + 26) + uint16(bytes, offset + 28)
    if (start + compressed > directoryOffset) {
      throw new ParseError(`Expected the data of ${quote(name)} before the central directory`, null)
    }
    entries.set(name, { method, crc, compressed, size, offset, start })
    at += 46 + nameLength + extraLength + commentLength
  }

  // Files that share their data inflate it once for each of them, so a few kilobytes could become
  // gigabytes without any one file breaking the limits below
  let ordered = [...entries].sort(([, a], [, b]) => a.offset - b.offset)
  for (let i = 1; i < ordered.length; i++) {
    let [previousName, previous] = ordered[i - 1]
    let [name, entry] = ordered[i]
    if (previous.start + previous.compressed > entry.offset) {
      throw new ParseError(
        `Expected the files of the ZIP file not to overlap, got ${quote(previousName)} and ${quote(name)}`,
        null
      )
    }
  }

  // Each read inflates the file again, so a file read twice counts twice
  let total = 0
  return {
    names: [...entries.keys()],
    read(name) {
      let entry = entries.get(name)
      if (entry === undefined) return null
      if (total + entry.size > MAX_SIZE) {
        throw new ParseError(
          `Expected the files read from the ZIP file to be at most 256 MB together, got ${total + entry.size} bytes with ${quote(name)}`,
          null
        )
      }
      total += entry.size
      return extract(bytes, name, entry)
    },
  }
}

// 4.3.16: the end of central directory record is 22 bytes, followed by a comment of at most 65535
// bytes. Searched from the end, because the comment can hold its signature too.
function findEndOfCentralDirectory(bytes: Uint8Array) {
  for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 22 - 0xffff; at--) {
    if (
      uint32(bytes, at) === END_OF_CENTRAL_DIRECTORY &&
      at + 22 + uint16(bytes, at + 20) === bytes.length
    ) {
      return at
    }
  }
  throw new ParseError('Expected the end of the central directory of a ZIP file', null)
}

function extract(bytes: Uint8Array, name: string, entry: Entry) {
  let { method, crc, compressed, size, start } = entry

  let data = bytes.subarray(start, start + compressed)
  let contents: Uint8Array
  if (method === STORED) {
    if (compressed !== size) {
      throw new ParseError(
        `Expected the stored file ${quote(name)} to be as large as its data, got ${size} and ${compressed} bytes`,
        null
      )
    }
    contents = data
  } else {
    if (size > MAX_RATIO * compressed + MAX_RATIO) {
      throw new ParseError(
        `Expected ${quote(name)} to inflate to at most ${MAX_RATIO} times its size, got ${size} bytes from ${compressed}`,
        null
      )
    }
    try {
      contents = inflate(data, size)
    } catch (error) {
      if (!(error instanceof ParseError)) throw error
      throw new ParseError(`${error.message} in ${quote(name)}`, null, { cause: error })
    }
  }

  if (crc32(contents) !== crc) {
    throw new ParseError(`Expected the CRC-32 of ${quote(name)} to match its data`, null)
  }
  return contents
}

// 4.4.7: CRC-32 with the polynomial of ISO 3309 and ITU-T V.42, 0xEDB88320 in its reflected form,
// computed a byte at a time with a table of the CRC of every byte
let table: Uint32Array | null = null

function crc32(data: Uint8Array) {
  table ??= Uint32Array.from({ length: 256 }, (_, byte) => {
    let crc = byte
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    return crc
  })
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// Little-endian, as every number in a ZIP file is (4.4.1.1). `0` past the end, which no signature
// is.
function uint16(bytes: Uint8Array, at: number) {
  if (at < 0 || at + 2 > bytes.length) return 0
  return bytes[at] | (bytes[at + 1] << 8)
}

function uint32(bytes: Uint8Array, at: number) {
  if (at < 0 || at + 4 > bytes.length) return 0
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
}
