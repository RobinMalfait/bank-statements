import { ParseError } from '@robinmalfait/bank-statement-core'
import { describe, expect, it } from 'vitest'
import { read } from './saxo.ts'
import { ACCOUNT, writeSaxo, type Booking, type Event, type Fill } from './testing.ts'

// Made up, in the layout of a real detailed export: a buy in euros, a sale in dollars from a euro
// account with a commission credit, a deposit, a dividend, and the shares a corporate action booked
let events: Event[] = [
  {
    date: '2026-11-20',
    value_date: '2026-11-20',
    reference: null,
    type: 'Storting/opname',
    description: 'Storting',
    amount: '2500',
  },
  {
    date: '2026-12-01',
    value_date: '2026-12-03',
    reference: '6000000101',
    type: 'Transactie',
    description: 'Koop 10 @ 100.00 EUR',
    amount: '-1005.5',
  },
  {
    date: '2026-12-03',
    value_date: '2026-12-07',
    reference: '6000000102',
    type: 'Transactie',
    description: 'Verkoop 3 @ 210.125 USD',
    amount: '530.57',
  },
  {
    date: '2026-12-03',
    value_date: '2026-12-03',
    reference: null,
    type: 'Corporate action',
    description: 'Cashdividend',
    amount: '12.4',
  },
]

let fills: Fill[] = [
  {
    reference: '6000000101',
    order_id: '5100000001',
    trade_date: '2026-12-01',
    executed_at: '2026-12-01T08:06:12',
    event_type: 'Gekocht',
    quantity: '10',
    price: '100',
    name: 'Voorbeeld Bank NV',
    symbol: 'VBK:xbru',
    isin: 'BE0003565737',
    currency: 'EUR',
    type: 'Stock',
    venue: 'Euronext Brussels',
  },
  {
    reference: '6000000102',
    order_id: '5100000002',
    trade_date: '2026-12-03',
    executed_at: '2026-12-03T15:42:05',
    event_type: 'Verkocht',
    quantity: '-3',
    price: '210.125',
    name: 'Example Software Inc.',
    symbol: 'EXSW:xnas',
    isin: 'US5949181045',
    currency: 'USD',
    type: 'Stock',
    venue: 'NASDAQ',
  },
  {
    reference: '6000000103',
    corporate_action: '7000001',
    order_id: '0',
    trade_date: '2026-12-03',
    executed_at: '2026-12-03T00:00:00',
    event_type: 'Gekocht',
    quantity: '2',
    price: '0',
    name: 'Voorbeeld Bank NV Rights',
    symbol: 'VBKR:xbru',
    isin: 'BE0970000000',
    currency: 'EUR',
    type: 'Rights',
    venue: 'Euronext Brussels',
  },
]

let bookings: Booking[] = [
  {
    reference: '6000000101',
    label: 'Commissie',
    amount: '-2',
    conversion_cost: '0',
    rate: '1',
    date: '2026-12-01',
  },
  {
    reference: '6000000101',
    label: 'Aandeelbedrag',
    amount: '-1000',
    conversion_cost: '0',
    rate: '1',
    date: '2026-12-01',
  },
  {
    reference: '6000000101',
    label: 'Beurstaks 0.35%',
    amount: '-3.5',
    conversion_cost: '0',
    rate: '1',
    date: '2026-12-01',
  },
  {
    reference: '6000000102',
    label: 'Commissie',
    amount: '-12.86',
    conversion_cost: '-0.03',
    rate: '0.857143',
    date: '2026-12-03',
  },
  {
    reference: '6000000102',
    label: 'Commissiecreditering voor de klant',
    amount: '5',
    conversion_cost: '0',
    rate: '0.857143',
    date: '2026-12-03',
  },
  {
    reference: '6000000102',
    label: 'Aandeelbedrag',
    amount: '540.32',
    conversion_cost: '-1.35',
    rate: '0.857143',
    date: '2026-12-03',
  },
  {
    reference: '6000000102',
    label: 'Beurstaks 0.35%',
    amount: '-1.89',
    conversion_cost: '0',
    rate: '0.857143',
    date: '2026-12-03',
  },
  {
    reference: '6000000102',
    label: 'Beurstaks 0.12%',
    amount: '0',
    conversion_cost: '0',
    rate: '0.857143',
    date: '2026-12-03',
  },
  {
    reference: null,
    label: 'Corporate actions - Cash dividenden',
    amount: '12.4',
    conversion_cost: '0',
    rate: '1',
    date: '2026-12-03',
  },
]

it('reads the trades of a detailed export', () => {
  expect(read(writeSaxo({ events, fills, bookings }))).toEqual({
    broker: 'saxo',
    account: ACCOUNT,
    currency: 'EUR',
    trades: [
      {
        line: 2,
        reference: '6000000101',
        order_id: '5100000001',
        trade_date: '2026-12-01',
        value_date: '2026-12-03',
        executed_at: '2026-12-01T08:06:12',
        side: 'buy',
        quantity: '10',
        price: '100',
        instrument: {
          name: 'Voorbeeld Bank NV',
          isin: 'BE0003565737',
          symbol: 'VBK:xbru',
          type: 'Stock',
          currency: 'EUR',
        },
        venue: { name: 'Euronext Brussels', mic: 'XBRU' },
        booked_amount: -1000000,
        exchange_rate: '1',
        costs: [
          { label: 'Commissie', amount: 2000 },
          { label: 'Beurstaks 0.35%', amount: 3500 },
        ],
        conversion_cost: 0,
      },
      {
        line: 3,
        reference: '6000000102',
        order_id: '5100000002',
        trade_date: '2026-12-03',
        value_date: '2026-12-07',
        executed_at: '2026-12-03T15:42:05',
        side: 'sell',
        quantity: '3',
        // The XLSX reader writes 210.125 as `210.1250`
        price: '210.125',
        instrument: {
          name: 'Example Software Inc.',
          isin: 'US5949181045',
          symbol: 'EXSW:xnas',
          type: 'Stock',
          currency: 'USD',
        },
        venue: { name: 'NASDAQ', mic: 'XNAS' },
        booked_amount: 540320,
        exchange_rate: '0.857143',
        costs: [
          { label: 'Commissie', amount: 12860 },
          { label: 'Commissiecreditering voor de klant', amount: -5000 },
          { label: 'Beurstaks 0.35%', amount: 1890 },
        ],
        conversion_cost: 1380,
      },
    ],
    skipped: [
      {
        line: 2,
        kind: 'deposit_or_withdrawal',
        date: '2026-11-20',
        description: 'Storting',
        amount: 2500000,
      },
      {
        line: 5,
        kind: 'corporate_action',
        date: '2026-12-03',
        description: 'Cashdividend',
        amount: 12400,
      },
    ],
  })
})

it('reads a quantity and a price written as text in one spelling, and a symbol without a MIC', () => {
  let changed = fills.map((fill) =>
    fill.reference === '6000000101'
      ? { ...fill, quantity: "'010", price: "'0100.50", symbol: 'VBK:' }
      : fill
  )
  let [trade] = read(writeSaxo({ events, fills: changed, bookings })).trades
  expect([trade.quantity, trade.price, trade.venue.mic]).toEqual(['10', '100.5', null])
})

it("leaves out the bookings of a corporate action's row in _Transacties", () => {
  let changed = [
    ...bookings,
    {
      reference: '6000000103',
      label: 'Corporate Actions - Share Amount',
      amount: '0',
      conversion_cost: '0',
      rate: '1',
      date: '2026-12-03',
    },
  ]
  expect(read(writeSaxo({ events, fills, bookings: changed })).trades).toHaveLength(2)
})

describe('errors', () => {
  function error(input: Parameters<typeof writeSaxo>[0]) {
    try {
      read(writeSaxo(input))
    } catch (error) {
      if (!(error instanceof ParseError)) throw error
      return { message: error.message, location: error.location }
    }
    throw new Error('Expected a ParseError')
  }

  it("throws on Saxo's export without the trades", () => {
    expect(error({ events, fills, bookings, sheets: ['Transacties'] })).toEqual({
      message:
        'Expected the sheets "Transacties", "_Transacties", "Bookings" of Saxo\'s detailed export, without "_Transacties"',
      location: null,
    })
  })

  it("throws on bookings that don't add up to their trade", () => {
    let changed = events.map((event) =>
      event.reference === '6000000101' ? { ...event, amount: '-1005.4' } : event
    )
    expect(error({ events: changed, fills, bookings })).toEqual({
      message:
        'Expected the bookings of trade "6000000101" to add up to "-1005.4" in sheet "Transacties" on line 3',
      location: { type: 'line', line: 3 },
    })
  })

  it('throws on a sale with a positive quantity', () => {
    let changed = fills.map((fill) =>
      fill.reference === '6000000102' ? { ...fill, quantity: '3' } : fill
    )
    expect(error({ events, fills: changed, bookings })).toEqual({
      message: 'Expected a negative quantity, got "3" in sheet "_Transacties" on line 3',
      location: { type: 'line', line: 3 },
    })
  })

  it('throws on a trade event without its trade', () => {
    expect(error({ events, fills: fills.slice(1), bookings })).toEqual({
      message:
        'Expected a row of "_Transacties" with Transactie-ID "6000000101" in sheet "Transacties" on line 3',
      location: { type: 'line', line: 3 },
    })
  })

  it("throws on an event of a type it doesn't know", () => {
    let changed = [...events, { ...events[0], type: 'Overboeking' }]
    expect(error({ events: changed, fills, bookings })).toEqual({
      message: 'Expected a known type of event, got "Overboeking" in sheet "Transacties" on line 6',
      location: { type: 'line', line: 6 },
    })
  })

  it('throws on a price that is no number', () => {
    let changed = fills.map((fill) =>
      fill.reference === '6000000101' ? { ...fill, price: '1,5' } : fill
    )
    expect(error({ events, fills: changed, bookings })).toEqual({
      message:
        'Expected a decimal number, got "1,5" in column "Prijs" of sheet "_Transacties" on line 2',
      location: { type: 'line', line: 2 },
    })
  })

  it('throws on a column that is there twice', () => {
    expect(error({ events, fills, bookings, extra: { _Transacties: ['Prijs', '999'] } })).toEqual({
      message: 'Expected one column "Prijs" in sheet "_Transacties", got more on line 1',
      location: { type: 'line', line: 1 },
    })
  })

  it.each([
    ['a quantity of zero', { quantity: "'00" }, 'Expected a positive quantity, got "0"'],
    ['a negative zero', { quantity: "'-00.00" }, 'Expected a positive quantity, got "0"'],
  ])('throws on %s, written as text', (_, change, message) => {
    let changed = fills.map((fill) =>
      fill.reference === '6000000101' ? { ...fill, ...change } : fill
    )
    expect(error({ events, fills: changed, bookings })).toEqual({
      message: `${message} in sheet "_Transacties" on line 2`,
      location: { type: 'line', line: 2 },
    })
  })

  it.each(['0', '-1'])('throws on an exchange rate of %s', (rate) => {
    let changed = bookings.map((booking) =>
      booking.reference === '6000000101' && booking.label === 'Aandeelbedrag'
        ? { ...booking, rate }
        : booking
    )
    expect(error({ events, fills, bookings: changed })).toEqual({
      message: `Expected a positive exchange rate, got "${rate}" in sheet "Bookings" on line 3`,
      location: { type: 'line', line: 3 },
    })
  })

  it('throws on the share amount of a buy with the sign of a sale, where it is', () => {
    let changed = bookings.map((booking) =>
      booking.reference === '6000000101' && booking.label === 'Aandeelbedrag'
        ? { ...booking, amount: '1000' }
        : booking
    )
    let event = events.map((event) =>
      event.reference === '6000000101' ? { ...event, amount: '994.5' } : event
    )
    expect(error({ events: event, fills, bookings: changed })).toEqual({
      message:
        'Expected a negative "Aandeelbedrag" for a buy, got "1000" in sheet "Bookings" on line 3',
      location: { type: 'line', line: 3 },
    })
  })

  // Each amount is a safe integer, the largest one as text so the XLSX reader doesn't round it, but
  // -9007199254740.991 and the commission of -2 add up to one that isn't
  it('throws on bookings whose sum is too large to be exact', () => {
    let changed = bookings.map((booking) =>
      booking.reference === '6000000101' && booking.label === 'Aandeelbedrag'
        ? { ...booking, amount: "'-9007199254740.991" }
        : booking
    )
    expect(error({ events, fills, bookings: changed })).toEqual({
      message:
        'Expected the bookings of trade "6000000101" to add up exactly in sheet "Bookings" on line 3',
      location: { type: 'line', line: 3 },
    })
  })

  it('throws on a date and time that does not exist, quoting all of it', () => {
    let changed = fills.map((fill) =>
      fill.reference === '6000000101' ? { ...fill, executed_at: "'2026-02-31T08:06:12" } : fill
    )
    expect(error({ events, fills: changed, bookings })).toEqual({
      message:
        'Expected a date and time, got "2026-02-31T08:06:12" in column "Trade execution date" of sheet "_Transacties" on line 2',
      location: { type: 'line', line: 2 },
    })
  })

  it('throws on a file that is no XLSX file', () => {
    expect(() => read(new TextEncoder().encode('Transactiedatum;Bedrag'))).toThrow(ParseError)
  })
})
