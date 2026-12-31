# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2026-12-31

### Changed

- No changes. Released at the version of every package in this repository

## [1.3.0] - 2026-12-31

### Added

- `readSheets`, the sheets of an XLSX file as rows filled to each sheet's widest row, for an app that maps the columns of one without a preset with the CSV parser's `guessRows` and `parseRows`

## [1.2.0] - 2026-12-30

### Added

- A preset for MeDirect's CSV export, `be/medirect/csv`, which takes the account from the file name and the balances from the rows, through the new `account` and `balances` of a CSV `Preset`
- `read` reads XLSX exports, with the format `xlsx`, and `XlsxPreset`, a preset for the sheets of a bank's spreadsheet export, read by the CSV parser's `parseRows`
- The presets `be/argenta/xlsx` and `be/santander/xlsx`

### Changed

- `closingBalance(table)` of a CSV `Preset` is now `balances(table, statements)`, which gives each statement an opening and a closing balance, so Belfius's and MeDirect's presets read their balances the same way

### Fixed

- `read` reads the balance above the header of a real Belfius export, whose time has no seconds

## [1.1.3] - 2026-12-29

### Added

- `read` reads a CSV export without a header, through `guess`
- `read` reads a CSV export whose amounts have no sign, next to a column of `Debit` and `Credit`, through `guess`

## [1.1.2] - 2026-12-29

### Added

- `read` gives a Belfius export the balance above its header as `closing_balance`, through the new `closingBalance` of a CSV `Preset`

## [1.1.1] - 2026-12-27

### Fixed

- `read` reads a CAMT counterparty's account with a proxy (`Prxy`) or without an `Id`, through `@robinmalfait/camt-parser` 1.1.1

## [1.1.0] - 2026-12-27

### Added

- `read`, which detects the format and the bank of an export and says how sure it is, the CSV and MT940 presets of Belgian and international banks, and every parser. The first release, at the version of every package in this repository

[unreleased]: https://github.com/RobinMalfait/bank-statements/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.3...v1.2.0
[1.1.3]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/RobinMalfait/bank-statements/releases/tag/v1.1.0
