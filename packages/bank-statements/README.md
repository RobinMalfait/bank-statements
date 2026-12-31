# Bank statements

`read` reads a bank statement export, detects its format and bank, and returns its statements in the shape every format shares. The package also has the presets, how specific banks use a format, and re-exports every parser and the core types.

```ts
import { read } from '@robinmalfait/bank-statements'

let detection = read(bytes, { name: 'export_BE57734001234535_20260115_0930.csv' })
detection.format // 'csv'
detection.preset?.id // 'be/kbc/csv'
detection.confidence // 'likely'
detection.statements // the shared statements, or null for an export without an account column
```

`read` takes the bytes of a file or its text. It reads a ZIP file as XLSX, tries MT940, CODA and CAMT by their `sniff`, then every CSV preset by its header, and else lets `guess` infer the columns of a CSV:

| Field        | What it holds                                                                                                                                                                                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`     | `'coda'`, `'camt'`, `'mt940'`, `'csv'` or `'xlsx'`                                                                                                                                                                                                                                                                          |
| `preset`     | The preset it read the file with, or `null`                                                                                                                                                                                                                                                                                 |
| `confidence` | `'verified'` when every statement adds up from its opening to its closing balance in one currency, the account's as well, or an MT942 report's totals count every entry, `'likely'` when a format or preset matched without balances to check or on a page of a CAMT statement, `'guess'` when `guess` inferred the columns |
| `checks`     | What verified it: `'balances'`, `'totals'`                                                                                                                                                                                                                                                                                  |
| `problems`   | Why a file with balances isn't verified, such as transactions in several currencies                                                                                                                                                                                                                                         |
| `parsed`     | The format parser's own result                                                                                                                                                                                                                                                                                              |
| `statements` | The shared statements                                                                                                                                                                                                                                                                                                       |

For a CSV export it also has `others`, the presets whose header matched as well, such as Fintro's for BNP Paribas Fortis's, `guess`, what `guess` inferred when no preset matched, and `needs`, which lists `'account'` or `'currency'` when the export has no column for it. Its `statements` are then `null` until the `account` or `currency` option gives them. A CSV export of only a header has no statements, because banks export that for a period without transactions, while a CODA, CAMT or MT940 file without a statement throws. The options `format` and `preset` read the file as one format or with one preset only, and `name` is the file name, which puts a preset whose file name matches it first when several match the header.

An XLSX export is read by its sheets. Each cell becomes the text a spreadsheet shows: a string as itself, a number as a decimal with a point and at most 15 significant digits, which drops the digits a double adds to an amount such as `12.340000000000003`, and a number with a date format as `2026-12-24`, or with its time as `2026-12-24T10:30:00`, and with a time-only format as `10:30:00`. A format with a digit placeholder, such as `#,##0.00 EUR`, is a number's, whatever letters it has. The first XLSX preset whose header is in the first 50 non-empty rows of a sheet reads every sheet with that header, through the CSV parser's `parseRows`, and its `parsed` lists those sheets with their tables. It has `needs` as a CSV export has. An XLSX file without a preset's header throws. An app that lets the user map its columns reads it with `readSheets(bytes)`, which gives each sheet's `name` and `rows`, every row filled with empty cells to the sheet's widest row, and a number with 3 decimals written with a fourth, such as `1.2340`, so `guessRows` doesn't read `1.234` as a thousand, and then guesses and reads a sheet with the CSV parser's `csv.guessRows` and `csv.parseRows`, and makes statements of it with `csv.toStatements`.

A file that no format reads, or one of a known format or bank that's broken, throws a `ParseError` with the location where it broke.

Presets are grouped by country, then bank, in `src/presets/<country>/<bank>/`, such as `be/kbc/`. Banks that serve many countries, such as Revolut and Wise, go in `src/presets/intl/`. Each bank folder has one file per format the bank exports, a README and, for most CSV presets, sample files for its tests in `samples/`.

```ts
import { parse } from '@robinmalfait/csv-parser'
import { presets } from '@robinmalfait/bank-statements'

let { transactions } = parse(bytes, presets.be.kbc.csv.options)
```

| Preset                      | Sure?                                           |
| --------------------------- | ----------------------------------------------- |
| `be/argenta/xlsx`           | verified against the layout of two exports      |
| `be/kbc/csv`                | verified against the header of an export        |
| `be/belfius/csv`            | verified against two exports                    |
| `be/bnp-paribas-fortis/csv` | unverified                                      |
| `be/fintro/csv`             | unverified, the same file as BNP Paribas Fortis |
| `be/ing/csv`                | unverified                                      |
| `be/keytrade/csv`           | unverified                                      |
| `be/medirect/csv`           | verified against the layout of an export        |
| `be/triodos/csv`            | unverified                                      |
| `be/crelan/csv`             | unverified                                      |
| `be/santander/xlsx`         | verified against the layout of an export        |
| `intl/bunq/mt940`           | unverified                                      |
| `intl/revolut/mt940`        | unverified                                      |
| `intl/wise/mt940`           | unverified                                      |

The CSV and XLSX presets are data, exported as `presets.be`, such as `presets.be.kbc.csv` and `presets.be.argenta.xlsx`, with `balances` for a bank that writes the account's balance, above the header as Belfius does or on every row as MeDirect does, an `account` for a bank that writes the account only in the file name, as MeDirect does, and a `currency` for an XLSX export without a currency column of a bank whose accounts all have one. The MT940 presets are a `parse` and a `toStatements` around those of `@robinmalfait/mt940-parser`, for how each bank's export differs from the specification and lays out `:86:`, exported as `presets.intl`, such as `presets.intl.bunq.mt940`. They throw on an MT942 report, which none of these banks is known to export.

Each preset's README says where its columns come from and what's still open. A real export, with
its names, account numbers and communications replaced, is what turns a preset into a verified one.
