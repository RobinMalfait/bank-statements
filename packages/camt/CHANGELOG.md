# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2026-12-31

### Changed

- No changes. Released at the version of every package in this repository

## [1.3.0] - 2026-12-31

### Changed

- No changes. Released at the version of every package in this repository

## [1.2.0] - 2026-12-30

### Changed

- No changes. Released at the version of every package in this repository

## [1.1.3] - 2026-12-29

### Changed

- No changes. Released at the version of every package in this repository

## [1.1.2] - 2026-12-29

### Changed

- No changes. Released at the version of every package in this repository

## [1.1.1] - 2026-12-27

### Fixed

- Read a party's account with a proxy (`Prxy`) instead of an `Id`, as version 09 allows, or with neither, in every version, instead of throwing on the whole file. `toStatements` gives such a counterparty no account, and `parse` returns the proxy as `proxy`

## [1.1.0] - 2026-12-27

### Added

- `parse` for ISO 20022 camt.053 statements and camt.052 reports from version 02 to 08, `toStatements` and `sniff`. The first release, at the version of every package in this repository

[unreleased]: https://github.com/RobinMalfait/bank-statements/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.3...v1.2.0
[1.1.3]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/RobinMalfait/bank-statements/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/RobinMalfait/bank-statements/releases/tag/v1.1.0
