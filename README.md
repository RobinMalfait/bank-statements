# Bank statements

Parsers for bank statement and broker exports, published as separate npm packages.

| Package                                                       | Format                                                                                                                                                     |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@robinmalfait/coda-parser`](./packages/coda)                | Belgian CODA (`.cod`) statements, read and written, on npm as `coda-parser` up to 1.0.1                                                                    |
| [`@robinmalfait/bank-statement-core`](./packages/core)        | The shared types and helpers for amounts, dates, IBANs and references, Belgium's structured communications in `/be`, and XML reading and writing in `/xml` |
| [`@robinmalfait/camt-parser`](./packages/camt)                | ISO 20022 CAMT.053 statements and CAMT.052 reports                                                                                                         |
| [`@robinmalfait/csv-parser`](./packages/csv)                  | The CSV exports of banks, with the columns given or guessed, and rows that are already split, such as a spreadsheet's                                      |
| [`@robinmalfait/mt940-parser`](./packages/mt940)              | SWIFT MT940 statements and MT942 interim reports                                                                                                           |
| [`@robinmalfait/bank-statements`](./packages/bank-statements) | Reading any export with its format and bank detected, XLSX ones only with a bank's preset, the presets of specific banks, every parser and the core types  |
| [`@robinmalfait/broker-trades`](./packages/broker-trades)     | The trades of broker exports, with their instrument, quantity, price and costs: Saxo's detailed account statement                                          |

This repository holds bank statement formats, such as CODA, CAMT, MT940 and the CSV and XLSX exports of banks, presets for how specific banks use them, and the trades of broker exports. Parsers for anything else belong elsewhere.

## Development

How the code is written is in [principles](./docs/principles.md), and how the packages fit together
in [architecture](./docs/architecture.md).

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm format

# Detect the format and bank of real files, and show what each parser read
pnpm inspect path/to/file.csv path/to/other.xml
pnpm inspect path/to/file.csv --sniff
pnpm --silent inspect path/to/file.csv --json
```

`--sniff` shows the format, the preset and how sure `read` is, and only the accounts and how many
statements and transactions there are instead of what was parsed. `pnpm inspect` takes `--format`,
`--preset`, `--account` and `--currency` too, see [`scripts/inspect.ts`](./scripts/inspect.ts). In
`camt`, `csv` or `mt940` it reads the files as that format only. In `coda` it runs the package's own
script, which shows what the CODA parser read as a tree and only takes `--json`.

Every package has the same version and its own changelog, and they're released together. `pnpm -r
publish` publishes them after the packages they depend on, core first:

```sh
pnpm -r publish
git tag vx.y.z
```
