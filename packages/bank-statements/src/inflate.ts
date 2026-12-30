// Decompresses DEFLATE data, the compression of the files in a ZIP file.
//
// Specification: RFC 1951, DEFLATE Compressed Data Format Specification version 1.3:
// https://www.rfc-editor.org/rfc/rfc1951
//
// It decodes the way zlib's `puff.c` does, one bit at a time, which is short enough to check
// against the specification. Section numbers, such as `3.2.7`, refer to RFC 1951.
//
// `DecompressionStream` does the same in every runtime, but only asynchronously, and `read` is
// synchronous.

import { ParseError } from '@robinmalfait/bank-statement-core'

// 3.2.5: the base length and the extra bits of the length codes 257 to 285
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
]
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]

// 3.2.5: the base distance and the extra bits of the distance codes 0 to 29
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
]
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]

// 3.2.7: the order in which the code lengths of the code length alphabet are written
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

const MAX_BITS = 15
const END_OF_BLOCK = 256

// A canonical Huffman code (3.2.2): how many codes have each length, and the symbols in the order
// of their codes
type Huffman = { count: Uint16Array; symbol: Uint16Array }

// 3.2.6: the fixed codes. Literals and lengths 0 to 143 have 8 bits, 144 to 255 have 9, 256 to 279
// have 7 and 280 to 287 have 8. The 30 distance codes have 5 bits.
let fixed: { lengths: Huffman; distances: Huffman } | null = null

// The data inflates to exactly `size` bytes, as the ZIP file says it does, so the output is
// allocated once, and a file that claims a small size can't inflate to more.
export function inflate(input: Uint8Array, size: number): Uint8Array {
  let output = new Uint8Array(size)
  let written = 0
  let position = 0
  let buffer = 0
  let available = 0

  function bits(needed: number) {
    let value = buffer
    while (available < needed) {
      if (position >= input.length) throw new ParseError('Expected more DEFLATE data', null)
      value |= input[position++] << available
      available += 8
    }
    buffer = value >>> needed
    available -= needed
    return value & ((1 << needed) - 1)
  }

  function decode({ count, symbol }: Huffman) {
    let code = 0
    let first = 0
    let index = 0
    for (let length = 1; length <= MAX_BITS; length++) {
      // Huffman codes are written starting with their most significant bit (3.1.1)
      code |= bits(1)
      let n = count[length]
      if (code - n < first) return symbol[index + (code - first)]
      index += n
      first = (first + n) << 1
      code <<= 1
    }
    throw new ParseError('Expected a valid Huffman code in the DEFLATE data', null)
  }

  function write(byte: number) {
    if (written >= size) {
      throw new ParseError(`Expected the DEFLATE data to inflate to ${size} bytes, got more`, null)
    }
    output[written++] = byte
  }

  // 3.2.3: each block starts with BFINAL, 1 bit, then BTYPE, 2 bits
  let last = 0
  while (last === 0) {
    last = bits(1)
    let type = bits(2)
    if (type === 0) {
      stored()
    } else if (type === 1) {
      fixed ??= fixedCodes()
      codes(fixed.lengths, fixed.distances)
    } else if (type === 2) {
      let { lengths, distances } = dynamicCodes()
      codes(lengths, distances)
    } else {
      throw new ParseError('Expected a DEFLATE block of type 0, 1 or 2, got 3', null)
    }
  }

  if (written !== size) {
    throw new ParseError(
      `Expected the DEFLATE data to inflate to ${size} bytes, got ${written}`,
      null
    )
  }
  return output

  // 3.2.4: a stored block starts at the next byte, with LEN and its one's complement NLEN, each 2
  // bytes, followed by LEN bytes
  function stored() {
    buffer = 0
    available = 0
    if (position + 4 > input.length) throw new ParseError('Expected more DEFLATE data', null)
    let length = input[position] | (input[position + 1] << 8)
    let complement = input[position + 2] | (input[position + 3] << 8)
    position += 4
    if (length !== (~complement & 0xffff)) {
      throw new ParseError('Expected the length of a stored DEFLATE block and its complement', null)
    }
    if (position + length > input.length) throw new ParseError('Expected more DEFLATE data', null)
    if (written + length > size) {
      throw new ParseError(`Expected the DEFLATE data to inflate to ${size} bytes, got more`, null)
    }
    output.set(input.subarray(position, position + length), written)
    position += length
    written += length
  }

  // 3.2.5: a literal byte, the end of the block, or a length followed by a distance back into what
  // was written, of which the bytes are copied. The copy may overlap what it writes.
  function codes(lengths: Huffman, distances: Huffman) {
    while (true) {
      let symbol = decode(lengths)
      if (symbol < END_OF_BLOCK) {
        write(symbol)
        continue
      }
      if (symbol === END_OF_BLOCK) return

      symbol -= 257
      // Codes 286 and 287 take part in the fixed code, but don't occur in the data
      if (symbol >= LENGTH_BASE.length) {
        throw new ParseError(`Expected a length code up to 285, got ${symbol + 257}`, null)
      }
      let length = LENGTH_BASE[symbol] + bits(LENGTH_EXTRA[symbol])

      let code = decode(distances)
      // As codes 286 and 287, distance codes 30 and 31 don't occur in the data
      if (code >= DISTANCE_BASE.length) {
        throw new ParseError(`Expected a distance code up to 29, got ${code}`, null)
      }
      let distance = DISTANCE_BASE[code] + bits(DISTANCE_EXTRA[code])
      if (distance > written) {
        throw new ParseError(
          `Expected a distance of at most ${written} bytes back, got ${distance}`,
          null
        )
      }
      for (let i = 0; i < length; i++) write(output[written - distance])
    }
  }

  // 3.2.7: HLIT, HDIST and HCLEN, then the code lengths of the code length alphabet, and with
  // those, the code lengths of the literal/length and the distance alphabets
  function dynamicCodes() {
    let literals = bits(5) + 257
    let distances = bits(5) + 1
    let codeLengths = bits(4) + 4
    // 3.2.7: HDIST allows 32 distance codes, of which 30 and 31 throw only when they occur
    if (literals > 286) {
      throw new ParseError(`Expected at most 286 literal and length codes, got ${literals}`, null)
    }

    let lengths = new Uint8Array(19)
    for (let i = 0; i < codeLengths; i++) lengths[CODE_LENGTH_ORDER[i]] = bits(3)
    let lengthCode = huffman(lengths)
    if (lengthCode.incomplete) {
      throw new ParseError('Expected a complete code for the code lengths', null)
    }

    let all = new Uint8Array(literals + distances)
    let i = 0
    while (i < all.length) {
      let symbol = decode(lengthCode)
      if (symbol < 16) {
        all[i++] = symbol
        continue
      }

      // 16: the previous length 3 to 6 times, 17: a zero 3 to 10 times, 18: 11 to 138 times. A
      // repeat may cross from the literal/length lengths into the distance lengths.
      let value = 0
      let times: number
      if (symbol === 16) {
        if (i === 0) throw new ParseError('Expected a code length before a repeat of it', null)
        value = all[i - 1]
        times = 3 + bits(2)
      } else if (symbol === 17) {
        times = 3 + bits(3)
      } else {
        times = 11 + bits(7)
      }
      if (i + times > all.length) {
        throw new ParseError(`Expected at most ${all.length} code lengths, got ${i + times}`, null)
      }
      all.fill(value, i, i + times)
      i += times
    }

    if (all[END_OF_BLOCK] === 0) {
      throw new ParseError('Expected a code for the end of a DEFLATE block', null)
    }

    let codes = [huffman(all.subarray(0, literals)), huffman(all.subarray(literals))]
    // Only a code without symbols, or of one symbol of 1 bit, may be incomplete, as zlib writes the
    // distance code of a block without distances, or with one distance
    for (let { incomplete, count, symbols } of codes) {
      if (incomplete && symbols !== 0 && !(symbols === 1 && count[1] === 1)) {
        throw new ParseError('Expected a complete Huffman code in the DEFLATE data', null)
      }
    }
    return { lengths: codes[0], distances: codes[1] }
  }
}

// 3.2.2: the codes of each length follow those of the length before, in the order of their symbols
function huffman(lengths: Uint8Array): Huffman & { incomplete: boolean; symbols: number } {
  let count = new Uint16Array(MAX_BITS + 1)
  for (let length of lengths) count[length]++
  let symbols = lengths.length - count[0]
  count[0] = 0

  // Each length doubles the codes left. Fewer codes than left is an incomplete code, more is one
  // that's oversubscribed, which can't be decoded.
  let left = 1
  for (let length = 1; length <= MAX_BITS; length++) {
    left = (left << 1) - count[length]
    if (left < 0) throw new ParseError('Expected a Huffman code that isn’t oversubscribed', null)
  }

  let offsets = new Uint16Array(MAX_BITS + 2)
  for (let length = 1; length <= MAX_BITS; length++) {
    offsets[length + 1] = offsets[length] + count[length]
  }
  let symbol = new Uint16Array(lengths.length)
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] !== 0) symbol[offsets[lengths[i]]++] = i
  }
  return { count, symbol, incomplete: left > 0, symbols }
}

function fixedCodes() {
  let lengths = new Uint8Array(288)
  lengths.fill(8, 0, 144)
  lengths.fill(9, 144, 256)
  lengths.fill(7, 256, 280)
  lengths.fill(8, 280, 288)
  let distances = new Uint8Array(30).fill(5)
  return {
    lengths: huffman(lengths),
    // 30 codes of 5 bits leave those of 30 and 31 unused
    distances: huffman(distances),
  }
}
