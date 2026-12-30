# Bank statements

Parsers for bank statement exports, published as separate npm packages.

| Package                                                       | Format                                                                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [`@robinmalfait/coda-parser`](./packages/coda)                | Belgian CODA (`.cod`) statements, on npm as `coda-parser` up to 1.0.1                                 |
| [`@robinmalfait/bank-statement-core`](./packages/core)        | The shared types and helpers for amounts, dates, IBANs and references                                 |
| [`@robinmalfait/camt-parser`](./packages/camt)                | ISO 20022 CAMT.053 statements and CAMT.052 reports                                                    |
| [`@robinmalfait/csv-parser`](./packages/csv)                  | The CSV exports of banks                                                                              |
| [`@robinmalfait/mt940-parser`](./packages/mt940)              | SWIFT MT940 statements and MT942 interim reports                                                      |
| [`@robinmalfait/bank-statements`](./packages/bank-statements) | Reading any export with its format and bank detected, the presets of specific banks, and every parser |

This repository only holds bank statement formats, such as CODA, CAMT, MT940 and the CSV and XLSX exports of banks, and presets for how specific banks use them. Parsers for anything else belong elsewhere.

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

`pnpm inspect` in a parser's package reads the files as that format only. `--sniff` shows only the
format, the accounts and how many statements and transactions there are. It takes `--format`,
`--preset`, `--account` and `--currency` too, see [`scripts/inspect.ts`](./scripts/inspect.ts).

Every package has the same version and its own changelog, and they're released together. `pnpm -r
publish` publishes them after the packages they depend on, core first:

```sh
pnpm -r publish
git tag vx.y.z
```
