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

- `guessRows` and `guessRowsLayout`, which guess rows that are already split, such as a sheet's, as `guess` and `guessLayout` guess a file, with `RowGiven`, `RowGuess` and `RowLayout`

## [1.2.0] - 2026-12-30

### Added

- `parseRows` reads rows that are already split, such as those of a spreadsheet, as `parse` reads a file, with `RowOptions`, the options without a `delimiter`
- `guess` takes what an app knows of a file, the `delimiter`, the `header` line and the lines to `skip`, as `Given`, and gives them back in `options`
- `guessLayout`, the delimiter and the header line of a file, also when `guess` can't find its columns

### Changed

- An `indicator` needs only the value of a credit or of a debit, for a file of only one of them, as the `Indicator` type. Code that reads `credit` or `debit` from one gets `string | undefined`

### Fixed

- `guess` finds the header below lines that are padded with delimiters to its width, as Belfius's filters are

## [1.1.3] - 2026-12-29

### Added

- `readRows`, which splits a file into its rows the way `parse` does, with the line each starts on
- A column in `columns` can be its position, counted from 0, for a header without a name for it or with the same name twice
- The `header` option, the line the header starts on, or `null` for a file without one
- `guess` reads a file without a header, and a column without a name, by its values, and refers to them by position. It gives the header's line when the header isn't on the first line or a column is a position. In a file with a header, a column without a name is never the amount
- An amount whose direction is in another column, `{ value, indicator: { column, credit, debit } }`, which `guess` gives an amount without a minus next to a column of `Debit` and `Credit`
- The `skip` option, the lines of rows to leave out, such as a total that's no transaction

## [1.1.2] - 2026-12-29

### Changed

- No changes. Released at the version of every package in this repository

## [1.1.1] - 2026-12-27

### Changed

- No changes. Released at the version of every package in this repository

## [1.1.0] - 2026-12-27

### Added

- `parse` for the CSV exports of banks with the columns given, `guess` for the columns of an unknown export, `decode`, and `toStatements`. The first release, at the version of every package in this repository

[unreleased]: https://github.com/RobinMalfait/bank-statements/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.3...v1.2.0
[1.1.3]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/RobinMalfait/bank-statements/releases/tag/v1.1.0
