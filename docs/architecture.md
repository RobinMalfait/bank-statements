# Architecture

```
packages/coda             @robinmalfait/coda-parser: Belgian CODA statements, read and written
packages/camt             @robinmalfait/camt-parser: ISO 20022 CAMT statements and reports, read only
                          for now
packages/csv              @robinmalfait/csv-parser: CSV exports, with the columns given or guessed
packages/mt940            @robinmalfait/mt940-parser: SWIFT MT940 statements and MT942 interim
                          reports
packages/bank-statements  @robinmalfait/bank-statements: everything in one package: the presets,
                          every parser, and `read`, which reads any export
packages/broker-trades    @robinmalfait/broker-trades: the trades of broker exports, such as Saxo's
packages/core             @robinmalfait/bank-statement-core: the shared types and helpers
scripts/inspect.ts        pnpm inspect: detects the format and the preset of real files
```

The packages are released together, with the same version, one tag (`v1.1.0`) and a changelog
each. The CODA parser was on npm as `coda-parser` up to 1.0.1, from before the rename. The
repository holds bank statement formats and how banks use them, and the trades of broker exports.
Parsers for anything else belong elsewhere.

## Packages depend in one direction

`core` depends on nothing. A format parser depends on `core` only. `bank-statements` depends on the
format parsers and `core`. `broker-trades` depends on `bank-statements`, for its XLSX reader, and
`core`. So a parser can be used on its own, and installing
`@robinmalfait/coda-parser` doesn't pull in CAMT.

`bank-statements` is the one package to install for bank statements. It re-exports every parser of
bank statements, such as
`import { coda, camt } from '@robinmalfait/bank-statements'`, and the core types, and has `read`,
which detects the format and the bank of a file. It depends on the other packages instead of
bundling their code, so an app that also installs `coda-parser` gets one copy of it. `read` tries
every format, so an app that uses it ships every parser. An option that takes the formats to try,
so a bundler leaves out the others, waits until an app needs a smaller bundle.

The packages have no runtime dependencies outside this repository. CAMT's XML is read with a small
reader of our own in `packages/core/src/xml.ts`, published as `@robinmalfait/bank-statement-core/xml`,
because the parsers can't rely on the browser's `DOMParser` and only need elements, attributes and
text. An XLSX file is a ZIP file of XML parts: `bank-statements` unpacks it with a ZIP reader
and a DEFLATE decoder of our own, in `zip.ts` and `inflate.ts`, and reads the parts with the same
XML reader, in `xlsx.ts`. `DecompressionStream`, which every runtime has, only decompresses
asynchronously, and `read` is synchronous.

- **A format parser** reads one format the way its specification describes it, and nothing else. It
  keeps every field the specification has, in its own types, and throws on what the specification
  doesn't allow. It doesn't know about banks.
- **A preset** knows how one bank uses a format: the columns of its CSV export, or a quirk on top of
  a standard format. A fix that only one bank needs goes in its preset, not in the parser. Presets
  live in `packages/bank-statements/src/presets/<country>/<bank>/`, such as `be/kbc/`, grouped by
  country because ING Belgium and ING Netherlands export different files. Banks that serve many
  countries, like Revolut and Wise, go in `intl/`. A CSV preset is data, a `Preset` with the header
  and the options for `csv-parser`. A bank that writes the account's balance, above the header as
  Belfius does or on every row as MeDirect does, adds `balances`, which gives each statement its
  opening and closing balance from there. A bank that writes the account only in the file name, as
  MeDirect does, adds an `account` that reads it from there. An XLSX preset is data too, an
  `XlsxPreset` with the header and the options for `csv-parser`'s `parseRows`, which reads a
  sheet's rows as a CSV file's. An MT940 preset is code, an
  `MT940Preset` with a `parse` and `toStatements` that wrap the MT940 parser's.
- **Detection** works out the format and the bank of a file, parses it with the best match, and says
  how sure it is: `verified` when the balances add up in one currency, or when the totals of an MT942
  report, which has no balances, count every entry in it, `likely` when a preset matched without
  balances that prove every entry is there, and `guess` when it inferred the columns of an unknown CSV. It's `read` in
  `bank-statements`, which also works out the encoding, and reads an XLSX file by its sheets: its
  cells become text as a spreadsheet shows them, so an XLSX preset maps them as a CSV preset maps
  a CSV file's. `read` throws on an XLSX file without a preset's header, rather than guess it, as
  an app maps such a file by hand: `readSheets` gives its sheets as rows, which the CSV parser's
  `guessRows` and `parseRows` read as `guess` and `parse` read a CSV file.

## Shared types keep everything

The shared `Statement` and `Transaction` types come with `core`. Every format parser maps its own
result to them, so an app handles every format and bank the same way. A field means the same thing
in every format, named after its ISO 20022 concept in snake_case, and is `null` when the file
doesn't carry it. A field joins the shared types once two formats carry it. Everything else stays
reachable through `source`, the parser's own typed record, so nothing a parser reads is lost.

The shared transactions are the booked ones, which add up from the opening balance to the closing
balance, so an app can book them as they are. Pending entries stay in `source`. A value that has a
written form and an electronic one, such as an IBAN or an ISO 11649 creditor reference, is in the
electronic one: `BE68539007547034`, not `BE68 5390 0754 7034`.

## Amounts

An amount is a whole number of thousandths of its currency, as a `number`: `-9680` is -9.68.
Floats can't represent most decimal fractions, so `0.1 + 0.2` would be `0.30000000000000004`.

- Thousandths, rather than each currency's minor unit, because no currency has more than 3 decimals
  in ISO 4217, and CODA writes 3 for every currency. So every currency is exact without a table of
  minor units, and an amount reads the same in every format.
- A `number` rather than a `bigint`, because statements fit and JSON can carry it: a whole number is
  exact up to 9 007 199 254 740 991, and CODA's largest amount, 15 digits, is below that. A format
  that allows longer amounts throws on one that isn't a safe integer instead of rounding it.
- Zero is `0`, never `-0`, so a debit is `0 - amount` instead of `-amount`. `-0` compares equal to
  `0` with `===`, but not with `Object.is` or a test's `toEqual`, so a zero debit would read
  differently from the same zero in another format.
- Rates, percentages and quantities are regular decimal numbers, since they aren't money.
- A trade's quantity, price and exchange rate in `broker-trades` are decimal strings, such as
  `'12.345'`, because a quantity can be a fraction and a price can have more decimals than an
  amount, and a holding adds up many of them.

## Dates

A calendar date is a `'YYYY-MM-DD'` string. A date with a time is `'YYYY-MM-DDTHH:mm'`, and keeps
its offset only when the file has one: CODA doesn't specify a timezone, so none is made up. Unknown
dates are `null`, also when a file writes them as zeros or nines.

A statement's `created_at` is a calendar date in every format, the day as the file writes it,
because CODA only has the date. CAMT's time and offset stay in `source`.

## Errors

A parser throws core's `ParseError` that says what it expected, what it found, and where: the line
of a text format or the element of an XML one, such as
`Expected a number, got "00000000000X000" on line 3`. Its `location` says the same as data,
`{ type: 'line', line: 3 }` or `{ type: 'element', path: 'Document/BkToCstmrStmt/Stmt[1]' }`, so an
app can point at it without reading the English message, or `null` when nothing in the file points
at the problem. The error quotes only the zone it couldn't read, with core's `quote`, which cuts it
to 40 characters: a whole record or `:86:` field is someone's payments, and the line already says
where it is. A file that doesn't add up, like totals that don't match its movements, throws too. A
parser never returns incomplete or wrong data instead.

Every parser package exports `ParseError` too, so an app can tell the two apart with `instanceof`
without depending on core. Code that adds where an error happened to it, such as its line, only
wraps a `ParseError`, and lets any other error through.

Any other error is a bug in the parser, or a mistake by the caller, such as an empty `account` option,
which throws a plain `Error`. The property tests that feed parsers random input require a
`ParseError` whose location is the one its message names, with `parseError` from core's
`./testing`.

## Tests and benchmarks

Tests sit next to the code they test (`index.test.ts`), and property tests in `*.property.test.ts`.
They take expected values from the specification and real files, never from the parser itself.
Generators write files from the specification's positions, so a wrong offset in the parser can't
also be in the test. Sample files live in `src/samples/` of a parser's package, and in `samples/` of
a preset's folder. They're made up, or real exports whose names, account numbers and communications
were replaced by hand. A script that does this is planned.

A test that a parser reads a hostile file in linear time compares sizes instead of milliseconds:
`growth` from core's `./testing`, which isn't published, says how many times longer an input 4 times
as large takes, about 4 when linear and 16 when quadratic. A fixed limit in milliseconds fails on a
slow or busy CI runner.

Benchmarks (`*.bench.ts`) run with `pnpm bench` in a parser's package, on real samples and on a year
of statements for a busy account.

## Tooling

A pnpm workspace. The root holds what every package shares: Prettier, TypeScript, Vitest, the
`devEngines` that pin pnpm, Node and Bun, and `tsconfig.base.json`, which each package's
`tsconfig.json` extends. `pnpm test`, `pnpm typecheck` and `pnpm build` run in every package that
has them. `pnpm test` also runs the
tests in `scripts/`.

`pnpm inspect` in the root detects the format and the preset of real files, and shows the parser's
own result next to the shared statements, or with `--sniff` only the format, the accounts and
how many statements and transactions there are. It detects them with `read`, and says in words why
`read` picked them. The `pnpm inspect` of `camt`, `csv` and `mt940` runs the same script with
`--format`. `coda` has its
own `scripts/inspect.ts`, which shows what the CODA parser read as a tree.

A package's `tsconfig.build.json` only has the `ESNext` lib and no `types`, so the published code
can't use Node or DOM APIs by accident and works everywhere. Builds bundle each package with Bun and
write its types with `tsc`.

A package that others in the workspace import points its `exports` at its `src/` files, and its
`publishConfig.exports` at `dist/`, which pnpm swaps in when it publishes. Tests and type checks then
read each other's source directly, without building first.

## Releasing

Releases are manual, and every package gets the same version, also one that didn't change, so an
app never has to work out which versions go together. Bump the version of each package and update
each `CHANGELOG.md` in the [Keep a Changelog](https://keepachangelog.com) format. Once that's on
main, push the tag:

```sh
git tag vx.y.z
git push origin vx.y.z
```

The tag starts the [Release workflow](../.github/workflows/release.yml), which publishes with npm
trusted publishing: GitHub Actions proves to npm which repository and workflow is publishing, so no
npm token is stored anywhere. It fails unless the tag is `v` and the version of every package, and
the tagged commit is on main. It runs the format check, type checks, tests and build, then publishes
the packages after the packages they depend on, so core comes first. Each package is packed with
`pnpm pack`, which swaps `workspace:^` for the version and applies its `publishConfig`, and
published with `npm publish`, which does the OIDC exchange. A version npm already has is skipped, so
a run that failed halfway can run again from the Actions tab, with the tag as its input.

Each package needs a trusted publisher on npmjs.com: GitHub Actions, the repository
`RobinMalfait/bank-statements`, exactly as cased, the workflow `release.yml`, no environment, and
`npm publish` allowed. npm 11.15 or later adds it from a terminal, with an account that has 2FA:

```sh
for package in bank-statement-core coda-parser camt-parser csv-parser mt940-parser bank-statements broker-trades; do
  npm trust github @robinmalfait/$package --repository RobinMalfait/bank-statements --file release.yml --allow-publish --yes
done
```

npm doesn't check these values when they're saved, so a typo only shows when a publish fails, and a
trusted publisher can't be edited, only deleted and added again. A new trusted publisher expires
after two days unless a publish goes through it, and a run that skips every package doesn't count,
so add it just before the release that uses it. A new package has to exist on npm before it can have
one, so its first version is published by hand with `pnpm publish` from its folder.

`pnpm -r publish` from a maintainer's machine still works too. Each package's `prepublishOnly` runs
its type check, tests and build first. The tags `v1.0.0` and `v1.0.1` are from before the monorepo,
when `coda-parser` was the only package.
