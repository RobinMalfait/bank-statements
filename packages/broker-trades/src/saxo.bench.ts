import { bench, do_not_optimize, run } from 'mitata'
import { read } from './saxo.ts'
import { writeSaxo, type Booking, type Event, type Fill } from './testing.ts'

// Roughly a year of trades for an active investor, in the layout of Saxo's detailed export: 1000
// trades, each with its event and 3 bookings
let events: Event[] = []
let fills: Fill[] = []
let bookings: Booking[] = []
for (let i = 0; i < 1000; i++) {
  let reference = `${6000000000 + i}`
  let date = `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`
  events.push({
    date,
    value_date: date,
    reference,
    type: 'Transactie',
    description: `Koop ${i % 50} @ 100.00 EUR`,
    amount: `-${1005.5 + i}`,
  })
  fills.push({
    reference,
    order_id: `${5100000000 + i}`,
    trade_date: date,
    executed_at: `${date}T08:06:12`,
    event_type: 'Gekocht',
    quantity: `${(i % 50) + 1}`,
    price: '100.25',
    name: 'Voorbeeld NV',
    symbol: 'VBK:xbru',
    isin: 'BE0003565737',
    currency: 'EUR',
    type: 'Stock',
    venue: 'Euronext Brussels',
  })
  for (let [label, amount] of [
    ['Aandeelbedrag', `-${1000 + i}`],
    ['Commissie', '-2'],
    ['Beurstaks 0.35%', '-3.5'],
  ]) {
    bookings.push({ reference, label, amount, conversion_cost: '0', rate: '1', date })
  }
}
let bytes = writeSaxo({ events, fills, bookings })

bench('saxo.read: a year of trades', () => do_not_optimize(read(bytes)))

await run()
