import { ParseError } from '@robinmalfait/bank-statement-core'
import { growth } from '@robinmalfait/bank-statement-core/testing'
import * as fc from 'fast-check'
import { constants, deflateRawSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { inflate } from './inflate.ts'
import { writeZip } from './testing.ts'
import { readZip } from './zip.ts'

// Text that repeats, as XML does, so DEFLATE copies from what it wrote before, also overlapping
// copies of a run, as well as bytes without any pattern
let data = fc.oneof(
  fc.uint8Array({ maxLength: 2000 }),
  fc
    .array(fc.constantFrom('<c r="A1">', '<v>12.5</v>', '</c>', 'aaaaaaaa', '€', '\n', 'x'), {
      maxLength: 400,
    })
    .map((parts) => new TextEncoder().encode(parts.join(''))),
  fc
    .tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 70000 }))
    .map(([byte, length]) => new Uint8Array(length).fill(byte)),
  // A block that comes back after a gap of random bytes, so every distance code occurs, up to the
  // window of 32 KB
  fc
    .tuple(
      fc.uint8Array({ minLength: 3, maxLength: 300 }),
      fc.integer({ min: 0, max: 33000 }),
      fc.integer({ min: 0, max: 2 ** 31 })
    )
    .map(([block, gap, seed]) => {
      let filler = new Uint8Array(gap)
      for (let i = 0; i < gap; i++) {
        seed = (seed * 1103515245 + 12345) % 2 ** 31
        filler[i] = seed >>> 16
      }
      return new Uint8Array([...block, ...filler, ...block])
    })
)

// Each level and strategy makes zlib write other blocks: stored ones at level 0, the fixed codes
// with Z_FIXED, and dynamic ones otherwise
let settings = fc.record({
  level: fc.integer({ min: 0, max: 9 }),
  strategy: fc.constantFrom(
    constants.Z_DEFAULT_STRATEGY,
    constants.Z_FIXED,
    constants.Z_HUFFMAN_ONLY,
    constants.Z_RLE,
    constants.Z_FILTERED
  ),
})

it('inflates what zlib deflates', async () => {
  await fc.assert(
    fc.property(data, settings, (input, options) => {
      let compressed = new Uint8Array(deflateRawSync(input, options))
      expect(inflate(compressed, input.length)).toEqual(input)
    })
  )
})

it('either inflates broken DEFLATE data or throws an error that says what it expected', async () => {
  await fc.assert(
    fc.property(
      data,
      settings,
      fc.nat(),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: -2, max: 2 }),
      (input, options, at, byte, difference) => {
        let compressed = new Uint8Array(deflateRawSync(input, options))
        if (compressed.length > 0) compressed[at % compressed.length] = byte
        try {
          inflate(compressed, Math.max(0, input.length + difference))
        } catch (error) {
          expect(error).toBeInstanceOf(ParseError)
          expect((error as ParseError).message).toMatch(/^Expected /)
        }
      }
    )
  )
})

it('throws on data that inflates to more or less than the ZIP file says', () => {
  let input = new TextEncoder().encode('<v>12.5</v>'.repeat(100))
  let compressed = new Uint8Array(deflateRawSync(input))

  expect(() => inflate(compressed, input.length - 1)).toThrow(
    `Expected the DEFLATE data to inflate to ${input.length - 1} bytes, got more`
  )
  expect(() => inflate(compressed, input.length + 1)).toThrow(
    `Expected the DEFLATE data to inflate to ${input.length + 1} bytes, got ${input.length}`
  )
})

it('inflates in linear time', () => {
  let input = (size: number) => {
    let text = new TextEncoder().encode(
      '<row r="1"><c r="A1" t="s"><v>12</v></c></row>'.repeat(size)
    )
    return { compressed: new Uint8Array(deflateRawSync(text)), size: text.length }
  }
  expect(growth(input, ({ compressed, size }) => inflate(compressed, size), 2000)).toBeLessThan(8)
})

let name = fc.stringMatching(/^[a-z_\[\]]{1,8}(\/[a-z.]{1,8}){0,2}$/)
let files = fc.uniqueArray(fc.tuple(name, data), { selector: ([name]) => name, maxLength: 5 })

it('reads back every file of a ZIP file, stored or deflated', async () => {
  await fc.assert(
    fc.property(files, fc.boolean(), (files, stored) => {
      let zip = readZip(writeZip(files, { stored }))

      expect(zip.names).toEqual(files.map(([name]) => name))
      for (let [name, contents] of files) expect(zip.read(name)).toEqual(contents)
      expect(zip.read('missing')).toBeNull()
    })
  )
})

// The CRC-32 of each file catches a change to its data, which DEFLATE alone may not
it('either reads a ZIP file with one byte changed the same, or throws an error that says what it expected', async () => {
  await fc.assert(
    fc.property(
      files,
      fc.boolean(),
      fc.nat(),
      fc.integer({ min: 0, max: 255 }),
      (files, stored, at, byte) => {
        let bytes = writeZip(files, { stored })
        let changed = bytes.slice()
        changed[at % changed.length] = byte
        try {
          let zip = readZip(changed)
          for (let [name, contents] of files) {
            let read = zip.read(name)
            if (read !== null) expect(read).toEqual(contents)
          }
        } catch (error) {
          expect(error).toBeInstanceOf(ParseError)
          expect((error as ParseError).message).toMatch(/^Expected /)
        }
      }
    )
  )
})

it('throws on a file header outside the central directory that the end record gives', () => {
  let bytes = writeZip([['a', new Uint8Array(10)]])
  // The size of the central directory in the end record
  new DataView(bytes.buffer).setUint32(bytes.length - 22 + 12, 0, true)
  expect(() => readZip(bytes)).toThrow('Expected 1 files in the central directory, got 0')
})

it('throws on a file that claims to inflate to more than DEFLATE can', () => {
  let bytes = writeZip([['big', new Uint8Array(100)]])
  let view = new DataView(bytes.buffer)
  // The size of the file in the central directory, which starts after its local header and data
  let central = bytes.length - 22 - 46 - 3
  view.setUint32(central + 24, 200_000_000, true)

  expect(() => readZip(bytes).read('big')).toThrow(
    /^Expected "big" to inflate to at most 1032 times its size/
  )
})

it('throws on files that share their data, which would inflate it once for each of them', () => {
  let bytes = writeZip([
    ['a', new Uint8Array(1000)],
    ['b', new Uint8Array(1000)],
  ])
  let view = new DataView(bytes.buffer)
  // The offset of the local header of "b" in the central directory, after the one of "a"
  let central = bytes.length - 22 - 2 * (46 + 1)
  view.setUint32(central + 46 + 1 + 42, 0, true)

  expect(() => readZip(bytes)).toThrow('Expected the files of the ZIP file not to overlap')
})

// DEFLATE data written bit by bit, for blocks that zlib doesn't write. Numbers go in from their
// lowest bit, and Huffman codes from their highest (RFC 1951 3.1.1).
function bits() {
  let bytes: number[] = []
  let count = 0
  let push = (bit: number) => {
    if (count % 8 === 0) bytes.push(0)
    bytes[bytes.length - 1] |= bit << (count % 8)
    count++
  }
  return {
    number(value: number, length: number) {
      for (let i = 0; i < length; i++) push((value >>> i) & 1)
    },
    code(value: number, length: number) {
      for (let i = length - 1; i >= 0; i--) push((value >>> i) & 1)
    },
    bytes: () => new Uint8Array(bytes),
  }
}

// A ZIP file of one deflated file "a" with this data, of the size and CRC-32 it claims
function deflatedZip(data: Uint8Array, size: number, crc: number) {
  let bytes = writeZip([['a', data]], { stored: true })
  let view = new DataView(bytes.buffer)
  let central = bytes.length - 22 - 46 - 1
  view.setUint16(central + 10, 8, true)
  view.setUint32(central + 16, crc, true)
  view.setUint32(central + 24, size, true)
  return readZip(bytes)
}

// A file that claims to be small can hold one block that inflates to far more, as a block has no
// length of its own. Its size limits the work, not only the memory, so the decoder stops at the
// first byte too many, inside the block: one that went on would reach the code after it, which
// no block may have.
it('stops inflating at the size the file claims, within a block', () => {
  let block = bits()
  // 3.2.3 and 3.2.6: the last block, with the fixed codes
  block.number(1, 1)
  block.number(1, 2)
  // A literal zero, then a copy of 258 bytes from 1 back, length code 285 and distance code 0, and
  // then length code 286
  block.code(0b00110000, 8)
  block.code(0b11000101, 8)
  block.code(0, 5)
  block.code(0b11000110, 8)

  expect(() => deflatedZip(block.bytes(), 1, 0).read('a')).toThrow(
    'Expected the DEFLATE data to inflate to 1 bytes, got more in "a"'
  )
  expect(() => deflatedZip(block.bytes(), 259, 0).read('a')).toThrow(
    'Expected a length code up to 285, got 286 in "a"'
  )
})

it('throws on files read from one ZIP file that are larger than 256 MB together', () => {
  let size = 64 * 1024 * 1024
  let zip = readZip(writeZip([['a', new Uint8Array(size)]], { stored: true }))
  for (let i = 0; i < 4; i++) expect(zip.read('a')!.length).toBe(size)
  expect(() => zip.read('a')).toThrow(
    `Expected the files read from the ZIP file to be at most 256 MB together, got ${5 * size} bytes with "a"`
  )
})

// 3.2.2: 256 codes of 1 bit are more than 1 bit can tell apart. A decoder that builds a table for
// them anyway spends millions of steps on each block of 42 bytes.
it('throws on a Huffman code that is oversubscribed, before building a table for it', () => {
  let block = bits()
  // 3.2.7: the last block, with dynamic codes, of 257 literal and length codes and 1 distance code,
  // and all 19 code length codes, of which 1 and 15 have 1 bit
  block.number(1, 1)
  block.number(2, 2)
  block.number(0, 5)
  block.number(0, 5)
  block.number(15, 4)
  for (let i = 0; i < 17; i++) block.number(0, 3)
  block.number(1, 3)
  block.number(1, 3)
  // Literal 0 has 15 bits, the 255 others and the end of the block 1 bit, and so does the distance
  block.code(1, 1)
  for (let i = 0; i < 256; i++) block.code(0, 1)
  block.code(0, 1)

  expect(() => deflatedZip(block.bytes(), 0, 0).read('a')).toThrow(
    'Expected a Huffman code that isn’t oversubscribed in "a"'
  )
})
