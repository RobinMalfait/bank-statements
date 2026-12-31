// Writes Saxo's detailed export for the tests, in the layout of a real one last saved by Excel: three
// sheets with the header on the first row, the dates as numbers with a date format, the amounts as
// plain numbers, and some column names padded with no-break spaces. Only the tests use it.

import { writeXlsx, type Cell } from '@robinmalfait/bank-statements/testing'

export type Event = {
  date: string
  value_date: string
  // `null` for an event that isn't a trade
  reference: string | null
  type: 'Transactie' | 'Corporate action' | 'Storting/opname' | 'Cashbedrag' | string
  description: string
  amount: string
  currency?: string
  account?: string
}

export type Fill = {
  reference: string
  corporate_action?: string
  order_id: string
  trade_date: string
  // `YYYY-MM-DDTHH:MM:SS`
  executed_at: string
  event_type: string
  quantity: string
  price: string
  name: string
  symbol: string
  isin: string
  currency: string
  type: string
  venue: string
  account?: string
}

export type Booking = {
  reference: string | null
  label: string
  amount: string
  conversion_cost: string
  rate: string
  date: string
  account?: string
}

export const ACCOUNT = '98765/4321098EUR'

const NBSP = '\u00a0'

// Styles: 0 and 1 have no number format, 2 is `dd-mmm-yyyy` and 3 is `dd-mmm-yyyy hh:mm:ss`
const STYLES = [0, 0, 164, 165]
const FORMATS = [
  { id: 164, code: 'dd\\-mmm\\-yyyy' },
  { id: 165, code: 'dd\\-mmm\\-yyyy\\ hh:mm:ss' },
]

let text = (value: string): Cell => ({ t: 's', value, s: 1 })
// A value that isn't a plain number is text, as a spreadsheet keeps it, and so is one after an
// apostrophe, as Excel writes a number as text
let number = (value: string): Cell =>
  value.startsWith("'")
    ? { t: 's', value: value.slice(1), s: 1 }
    : /^-?\d+(\.\d+)?$/.test(value)
      ? { value, s: 1 }
      : { t: 's', value, s: 1 }
let day = (value: string): Cell => ({ value: `${serial(value)}`, s: 2 })
let moment = (value: string): Cell => {
  if (value.startsWith("'")) return text(value.slice(1))
  let [hours, minutes, seconds] = value.slice(11).split(':').map(Number)
  let fraction = (hours * 3600 + minutes * 60 + seconds) / 86400
  return { value: `${serial(value.slice(0, 10)) + fraction}`, s: 3 }
}
let optional = (value: string | null | undefined): Cell => (value ? text(value) : text(''))

// Days since 1899-12-30, as a spreadsheet counts them
function serial(value: string) {
  let [year, month, date] = value.split('-').map(Number)
  return (Date.UTC(year, month - 1, date) - Date.UTC(1899, 11, 30)) / 86400000
}

export function writeSaxo({
  events,
  fills,
  bookings,
  sheets = ['Transacties', '_Transacties', 'Bookings'],
  extra = {},
}: {
  events: Event[]
  fills: Fill[]
  bookings: Booking[]
  sheets?: string[]
  // A column added at the end of a sheet, with the same value on every row
  extra?: Record<string, [name: string, value: string]>
}) {
  let all = {
    Transacties: [
      [
        'Gebruikersnaam',
        'Transactiedatum',
        'Valutadatum',
        'Rekening-ID',
        'Transactie-ID',
        ' Positie-ID',
        'Transactietype',
        'Acties',
        'Boekingsbedrag',
        'Valuta',
        'Omrekeningskoers',
        'Conversion cost',
        'Totale kosten',
      ].map(text),
      ...events.map((event) => [
        number('12345678'),
        day(event.date),
        day(event.value_date),
        text(event.account ?? ACCOUNT),
        optional(event.reference),
        text(''),
        text(event.type),
        text(event.description),
        number(event.amount),
        text(event.currency ?? 'EUR'),
        number('1'),
        number('0'),
        number('0'),
      ]),
    ],
    _Transacties: [
      [
        'Rekening-ID',
        'Transactie-ID',
        `Bk Record Id${NBSP}${NBSP}`,
        `Booking Id${NBSP}`,
        'Corporate action-Id',
        'Acties',
        'Order-ID',
        'Aangepaste transactiedatum',
        'Trade execution date',
        `Trade Event Type${NBSP}${NBSP}`,
        'Trade Type',
        `Traded Quantity${NBSP}`,
        'Prijs',
        'Verhandelde waarde',
        'Spreadkosten',
        'Instrument',
        'Instrumentsymbool',
        'Instrument ISIN',
        'Instrumentvaluta',
        'Type',
        'Uitwisselingsbeschrijving',
      ].map(text),
      ...fills.map((fill) => [
        text(fill.account ?? ACCOUNT),
        text(fill.reference),
        text(fill.corporate_action ? '' : '5000000001'),
        text(''),
        optional(fill.corporate_action),
        text(`Koop ${fill.quantity} @ ${fill.price} ${fill.currency}`),
        text(fill.order_id),
        day(fill.trade_date),
        moment(fill.executed_at),
        text(fill.event_type),
        text('Limit'),
        number(fill.quantity),
        number(fill.price),
        number('0'),
        number('0'),
        text(fill.name),
        text(fill.symbol),
        optional(fill.isin),
        text(fill.currency),
        text(fill.type),
        text(fill.venue),
      ]),
    ],
    Bookings: [
      [
        'Rekening-ID',
        'Transactie-ID',
        'Bk Record Id',
        'Booking Id',
        'Corporate action-Id',
        'Amount Type',
        'Amount Type Id',
        'Boekingsbedrag',
        'Conversion cost',
        'Omrekeningskoers',
        'Boekingsdatum',
      ].map(text),
      ...bookings.map((booking) => [
        text(booking.account ?? ACCOUNT),
        optional(booking.reference),
        text('5000000001'),
        text('60000000001'),
        text(booking.reference ? '' : '7000001'),
        text(booking.label),
        number('1'),
        number(booking.amount),
        number(booking.conversion_cost),
        number(booking.rate),
        day(booking.date),
      ]),
    ],
  }

  for (let [name, [column, value]] of Object.entries(extra)) {
    all[name as keyof typeof all].forEach((row, i) =>
      row.push(i === 0 ? text(column) : number(value))
    )
  }

  return writeXlsx({
    sheets: sheets.map((name) => ({ name, rows: all[name as keyof typeof all] ?? [[text('A')]] })),
    formats: FORMATS,
    styles: STYLES,
  })
}
