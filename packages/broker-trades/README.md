# Broker trades

Reads the trades of a broker's export, with each trade's instrument, quantity, price and costs, for an app that keeps holdings. A bank statement has cash movements; a broker's trades have units of an instrument at a price, which the shared `Statement` doesn't hold, so they're a package of their own.

```ts
import { saxo } from '@robinmalfait/broker-trades'

let { account, currency, trades, skipped } = saxo.read(bytes)
trades[0].side // 'buy'
trades[0].quantity // '10'
trades[0].price // '100.5'
trades[0].instrument.isin // 'BE0003565737'
trades[0].costs // [{ label: 'Commissie', amount: 2000 }, { label: 'Beurstaks 0.35%', amount: 3500 }]
```

`read` throws a `ParseError` on a file it can't read, with the line it stopped on in `location`, as the parsers of `@robinmalfait/bank-statements` do.

## Saxo

`saxo.read(bytes)` reads the detailed XLSX export of SaxoTraderGO's account statement in Dutch, with the sheets `Transacties`, `_Transacties` and `Bookings`. **Verified** against the layout of one real export, last saved by Excel. The test exports are made up in that layout.

One trade is a row of `_Transacties` with its bookings in `Bookings` and its event in `Transacties`, which share its `Transactie-ID`:

| Field             | What it holds                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line`            | The trade's line in `_Transacties`                                                                                                                                                                                |
| `reference`       | `Transactie-ID`, unique per trade                                                                                                                                                                                 |
| `order_id`        | `Order-ID`, which the trades of one order share                                                                                                                                                                   |
| `trade_date`      | `Aangepaste transactiedatum`                                                                                                                                                                                      |
| `value_date`      | The event's `Valutadatum`                                                                                                                                                                                         |
| `executed_at`     | `Trade execution date`, such as `2026-12-01T08:06:12`, without a timezone, as the export has none                                                                                                                 |
| `side`            | `'buy'` for `Gekocht`, `'sell'` for `Verkocht`                                                                                                                                                                    |
| `quantity`        | `Traded Quantity` as a decimal, without its sign: a sale's is negative in the export                                                                                                                              |
| `price`           | `Prijs` as a decimal, in the instrument's currency                                                                                                                                                                |
| `instrument`      | `Instrument`, `Instrument ISIN`, `Instrumentsymbool`, `Type` as Saxo writes it (`Stock`, `Etf`, `Etc`, `Etn`, `Rights`) and `Instrumentvaluta`                                                                    |
| `venue`           | `Uitwisselingsbeschrijving`, and the MIC from the symbol after its colon: `xbru` in `KBC:xbru` is `XBRU`                                                                                                          |
| `booked_amount`   | The booking `Aandeelbedrag`, in thousandths of the account's currency, negative for a buy                                                                                                                         |
| `exchange_rate`   | That booking's `Omrekeningskoers`                                                                                                                                                                                 |
| `costs`           | Every other booking that isn't 0, under its `Amount Type`, such as `Commissie` or `Beurstaks 0.35%`, as what it charged: a credit such as `Commissiecreditering voor de klant` is negative                        |
| `conversion_cost` | The sum of the bookings' `Conversion cost`, as what it charged. It's in the exchange rate, so it's already in `booked_amount` and `costs`: in the real export, `Aandeelbedrag` is the traded value times the rate |

Quantities, prices and exchange rates are decimal strings in one spelling, without zeros before their digits or at the end of their decimals, because a quantity can be a fraction and a price can have more decimals than an amount. Amounts are whole thousandths of the account's currency, as in the other packages.

The bookings of each trade add up exactly to the amount of its event in `Transacties`, or `read` throws, as it does on a column it reads that is there twice. Every other event of `Transacties`, a corporate action such as a dividend, a deposit or withdrawal, or a cash amount, is in `skipped` with its line, `kind`, date, `Acties` and amount. A corporate action that books shares, such as a capital increase, also has a row in `_Transacties`, which isn't a trade and is left out, because its event is in `skipped`.

Open:

- The times of `Trade execution date` look like UTC: in the real export, trades on Euronext in December are at 08:06, before its opening at 09:00 in Brussels, and one on the New York Stock Exchange in June is at 13:30, its opening at 09:30 in New York. `executed_at` stays as written until Saxo says.
- Fractional quantities: the real export has none.
- The export in other languages, and the simpler export with only `Transacties`, which writes a trade's quantity and price only in the text of `Acties`. `read` throws on it.
- The dividends, withholding taxes and other cash in `Bookings`.
