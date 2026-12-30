import { isValidIban, ParseError } from '@robinmalfait/bank-statement-core'
import { parseError } from '@robinmalfait/bank-statement-core/testing'
import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { read } from '../../../read.ts'

const HEADER = 'Date,Value Date,From / To,Description,Amount,Balance'
const NAME = '876123456782_15_01_2026_09_30.csv'

let row = fc.record({
  cents: fc.integer({ min: -(10 ** 8), max: 10 ** 8 }),
  day: fc.integer({ min: 1, max: 28 }),
  name: fc.constantFrom('', 'JANSSENS AN', 'PEETERS BART'),
})
let rows = fc
  .array(row, { minLength: 1, maxLength: 20 })
  .map((input) => [...input].sort((a, z) => a.day - z.day))
let opening = fc.integer({ min: -(10 ** 8), max: 10 ** 9 })

function money(cents: number) {
  let sign = cents < 0 ? '-' : ''
  let abs = Math.abs(cents)
  return `${sign}${Math.trunc(abs / 100)}.${`${abs % 100}`.padStart(2, '0')}`
}

// The rows oldest first, as `rows` sorts them, with the balance after each, as MeDirect writes them:
// newest first
function lines(start: number, input: { cents: number; day: number; name: string }[]) {
  let balance = start
  let written = input.map(({ cents, day, name }) => {
    balance += cents
    let date = `${`${day}`.padStart(2, '0')}/03/2026`
    let description = name === '' ? 'BUY/GS_EXAMPLE FUND' : `${name} /`
    return { balance, cells: [date, date, name, description, money(cents)] }
  })
  return written.reverse()
}

// With a byte order mark and no line break after the last row
function file(written: { balance: number; cells: string[] }[]) {
  let rows = written.map(({ balance, cells }) => [...cells, money(balance)].join(','))
  return `\uFEFF${[HEADER, ...rows].join('\n')}`
}

it('reads every row, with the balance before the oldest row and after the newest', () => {
  fc.assert(
    fc.property(opening, rows, (start, input) => {
      let detection = read(file(lines(start, input)), { name: NAME, currency: 'EUR' })

      let total = input.reduce((sum, { cents }) => sum + cents, start)
      expect(detection).toMatchObject({ preset: { id: 'be/medirect/csv' }, confidence: 'likely' })
      let [statement] = detection.statements!
      expect(statement.opening_balance?.amount).toBe(start * 10)
      expect(statement.closing_balance?.amount).toBe(total * 10)
      expect(statement.transactions.map(({ amount }) => amount)).toEqual(
        input.map(({ cents }) => cents * 10).reverse()
      )
    })
  )
})

it('throws with the line of a balance that is off', () => {
  fc.assert(
    fc.property(
      opening,
      rows.filter((input) => input.length >= 2),
      fc.nat(),
      fc.integer({ min: 1, max: 10 ** 6 }),
      (start, input, at, off) => {
        let written = lines(start, input)
        let index = at % written.length
        written[index].balance += off

        let error: unknown
        try {
          read(file(written), { name: NAME, currency: 'EUR' })
        } catch (caught) {
          error = caught
        }
        expect(error).toBeInstanceOf(ParseError)
        expect(error).toEqual(parseError((error as ParseError).message))
        // The row whose balance is off is on line `index + 2`, and the row above it compares its
        // own balance with it
        let { location } = error as ParseError
        // Line 1 is the header, which has no balance
        let candidates = [index + 1, index + 2].filter((line) => line > 1)
        expect(location?.type === 'line' && candidates.includes(location.line)).toBe(true)
      }
    )
  )
})

// A Belgian account number ends in the remainder of its first 10 digits divided by 97, or 97 when
// that remainder is 0. Core's IBAN check, written apart from the preset, checks the rest.
it('takes the IBAN of every Belgian account number in the file name, and nothing else', () => {
  let file = `${HEADER}\n05/03/2026,05/03/2026,,BUY/GS_EXAMPLE FUND,-1.00,0.00`
  fc.assert(
    fc.property(
      fc.nat({ max: 9_999_999_999 }),
      fc.boolean(),
      fc.nat({ max: 98 }),
      (first, right, other) => {
        let remainder = first % 97 === 0 ? 97 : first % 97
        // Any other 2 digits
        let check = right ? remainder : other >= remainder ? other + 1 : other
        let number = `${`${first}`.padStart(10, '0')}${`${check}`.padStart(2, '0')}`
        let detection = read(file, { name: `${number}_05_03_2026_10_00.csv`, currency: 'EUR' })

        if (!right) {
          expect(detection).toMatchObject({ statements: null, needs: ['account'] })
          return
        }
        let iban = detection.statements![0].account.iban!
        expect(isValidIban(iban)).toBe(true)
        expect(iban.slice(0, 2)).toBe('BE')
        expect(iban.slice(4)).toBe(number)
      }
    ),
    {
      examples: [
        [0, true, 0],
        [97, true, 0],
        [9_999_999_999, true, 0],
      ],
    }
  )
})
