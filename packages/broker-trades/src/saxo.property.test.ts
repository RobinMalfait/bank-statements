import { ParseError } from '@robinmalfait/bank-statement-core'
import { parseError } from '@robinmalfait/bank-statement-core/testing'
import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { read } from './saxo.ts'
import { writeSaxo, type Booking, type Event, type Fill } from './testing.ts'

// A decimal as a spreadsheet shows it, without zeros at the end of its decimals. Up to 12
// significant digits, which a double keeps exactly.
let decimal = fc
  .tuple(
    fc.integer({ min: 0, max: 99_999_999 }),
    fc.oneof(fc.constant(''), fc.stringMatching(/^[0-9]{0,3}[1-9]$/))
  )
  .map(([whole, decimals]) => (decimals === '' ? `${whole}` : `${whole}.${decimals}`))
let positive = decimal.filter((value) => value !== '0')

// Cents, written as Saxo writes an amount, and as thousandths for what `read` returns
let cents = fc.integer({ min: -9_999_999_99, max: 9_999_999_99 })
let written = (value: number) => {
  let sign = value < 0 ? '-' : ''
  let absolute = Math.abs(value)
  let whole = Math.floor(absolute / 100)
  let rest = absolute % 100
  if (rest === 0) return `${sign}${whole}`
  return `${sign}${whole}.${rest % 10 === 0 ? rest / 10 : String(rest).padStart(2, '0')}`
}

let trade = fc.record({
  side: fc.constantFrom<'buy' | 'sell'>('buy', 'sell'),
  quantity: positive,
  price: decimal,
  share: fc.integer({ min: 0, max: 9_999_999_99 }),
  costs: fc.array(
    fc.record({
      label: fc.constantFrom(
        'Commissie',
        'Beurstaks 0.35%',
        'Beurstaks 0.12%',
        'Commissiecreditering voor de klant'
      ),
      amount: cents.filter((value) => value !== 0),
      conversion: fc.integer({ min: 0, max: 99_99 }),
    }),
    { maxLength: 4 }
  ),
  conversion: fc.integer({ min: 0, max: 99_99 }),
  rate: positive,
  day: fc.integer({ min: 1, max: 28 }),
  settlement: fc.integer({ min: 0, max: 3 }),
  seconds: fc.integer({ min: 0, max: 86399 }),
})

type Model = typeof trade extends fc.Arbitrary<infer T> ? T : never

function exportOf(trades: Model[]) {
  let events: Event[] = []
  let fills: Fill[] = []
  let bookings: Booking[] = []
  trades.forEach((model, i) => {
    let reference = `${6000000000 + i}`
    let date = `2026-12-${String(model.day).padStart(2, '0')}`
    let valueDate = `2026-12-${String(model.day + model.settlement).padStart(2, '0')}`
    let time = [model.seconds / 3600, (model.seconds / 60) % 60, model.seconds % 60]
      .map((part) => String(Math.floor(part)).padStart(2, '0'))
      .join(':')
    let share = model.side === 'buy' ? -model.share : model.share
    let total = share - model.costs.reduce((sum, cost) => sum + cost.amount, 0)
    events.push({
      date,
      value_date: valueDate,
      reference,
      type: 'Transactie',
      description: `Koop ${model.quantity} @ ${model.price} EUR`,
      amount: written(total),
    })
    fills.push({
      reference,
      order_id: `${5100000000 + i}`,
      trade_date: date,
      executed_at: `${date}T${time}`,
      event_type: model.side === 'buy' ? 'Gekocht' : 'Verkocht',
      quantity: model.side === 'buy' ? model.quantity : `-${model.quantity}`,
      price: model.price,
      name: 'Voorbeeld NV',
      symbol: 'VBK:xams',
      isin: 'NL0000000001',
      currency: 'EUR',
      type: 'Etf',
      venue: 'Euronext Amsterdam',
    })
    bookings.push({
      reference,
      label: 'Aandeelbedrag',
      amount: written(share),
      conversion_cost: written(-model.conversion),
      rate: model.rate,
      date,
    })
    for (let cost of model.costs) {
      bookings.push({
        reference,
        label: cost.label,
        amount: written(-cost.amount),
        conversion_cost: written(-cost.conversion),
        rate: model.rate,
        date,
      })
    }
  })
  return { events, fills, bookings }
}

it('reads every trade exactly as it was written', async () => {
  await fc.assert(
    fc.property(fc.array(trade, { minLength: 1, maxLength: 5 }), (trades) => {
      let { trades: read_ } = read(writeSaxo(exportOf(trades)))
      expect(
        read_.map((trade) => ({
          side: trade.side,
          quantity: trade.quantity,
          price: trade.price,
          booked_amount: trade.booked_amount,
          exchange_rate: trade.exchange_rate,
          costs: trade.costs,
          conversion_cost: trade.conversion_cost,
          day: Number(trade.trade_date.slice(8)),
          settlement: Number(trade.value_date.slice(8)) - Number(trade.trade_date.slice(8)),
          seconds:
            Number(trade.executed_at.slice(11, 13)) * 3600 +
            Number(trade.executed_at.slice(14, 16)) * 60 +
            Number(trade.executed_at.slice(17)),
        }))
      ).toEqual(
        trades.map((model) => ({
          side: model.side,
          quantity: model.quantity,
          price: model.price,
          booked_amount: (model.side === 'buy' ? -model.share : model.share) * 10 || 0,
          exchange_rate: model.rate,
          costs: model.costs.map((cost) => ({ label: cost.label, amount: cost.amount * 10 })),
          conversion_cost:
            (model.conversion + model.costs.reduce((sum, cost) => sum + cost.conversion, 0)) * 10,
          day: model.day,
          settlement: model.settlement,
          seconds: model.seconds,
        }))
      )
    }),
    { numRuns: 200 }
  )
})

// A decimal in its one spelling, as `read` returns one
let canonical = /^(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/

it('either reads a changed cell into a trade that could be in a file, or says where it stopped', async () => {
  let base = exportOf([
    {
      side: 'buy',
      quantity: '10',
      price: '100',
      share: 100000,
      costs: [{ label: 'Commissie', amount: 200, conversion: 0 }],
      conversion: 0,
      rate: '1',
      day: 1,
      settlement: 2,
      seconds: 29172,
    },
    {
      side: 'sell',
      quantity: '3.5',
      price: '12.345',
      share: 4321,
      costs: [],
      conversion: 12,
      rate: '0.857143',
      day: 2,
      settlement: 2,
      seconds: 50000,
    },
  ])
  // An apostrophe writes a value as text, as Saxo writes some numbers
  let value = fc.oneof(
    fc.constantFrom(
      '',
      '0',
      '-0',
      '1',
      '-1',
      '1.5',
      '1,5',
      '-',
      '.',
      "'00",
      "'-00.00",
      "'01.50",
      'Gekocht',
      'Verkocht',
      'Transactie',
      'Aandeelbedrag',
      '6000000000',
      '6000000001',
      'x:',
      'x: '
    ),
    fc.string({ maxLength: 8 })
  )
  let sheet = fc.constantFrom('events', 'fills', 'bookings')
  await fc.assert(
    fc.property(sheet, fc.nat(), fc.nat(), value, (name, row, field, replacement) => {
      let changed = structuredClone(base)
      let rows = changed[name] as unknown as Record<string, unknown>[]
      let target = rows[row % rows.length]
      // The dates are numbers with a date format, which can't hold other text
      let keys = Object.keys(target).filter(
        (key) => !['date', 'value_date', 'trade_date', 'executed_at'].includes(key)
      )
      target[keys[field % keys.length]] = replacement
      try {
        for (let trade of read(writeSaxo(changed)).trades) {
          expect(trade.quantity).toMatch(canonical)
          expect(trade.quantity).not.toBe('0')
          expect(trade.price).toMatch(canonical)
          expect(trade.exchange_rate).toMatch(canonical)
          expect(trade.exchange_rate).not.toBe('0')
          expect(trade.venue.mic).not.toBe('')
          let amounts = [
            trade.booked_amount,
            trade.conversion_cost,
            ...trade.costs.map((c) => c.amount),
          ]
          for (let amount of amounts) {
            expect(Number.isSafeInteger(amount) && !Object.is(amount, -0)).toBe(true)
          }
        }
      } catch (error) {
        if (!(error instanceof ParseError)) throw error
        expect(error.message).toMatch(/^Expected /)
        expect(error).toEqual(parseError(error.message))
      }
    }),
    { numRuns: 500 }
  )
})
