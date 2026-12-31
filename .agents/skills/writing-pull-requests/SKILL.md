---
name: writing-pull-requests
description: "Writes pull request titles and descriptions for this repository. Use when opening a pull request here, editing an open PR's title or description, or pushing changes to an open PR that make its description wrong, including release PRs."
---

# Writing pull requests

## Title

The title is a plain sentence in the imperative with no type prefix such as `feat:`, no package scope, and no final period. For a change to the packages, it says what someone using them can do now: "Read the trades of a Saxo export", "Give the sheets of an XLSX file, for one without a preset". For docs, tests, CI or tooling, it names the change: "Make the README's packages match what they export", "Publish from GitHub Actions when a tag is pushed". A release PR is titled "Release x.y.z".

## Description

Write every description in these two sections, with the AI-assistant line last when your GitHub instructions require one:

```
## For humans

{Why we want this, in a few plain sentences.}

## For AI

{The behavior to check and the facts the diff can't show.}

{AI-assistant line, if your GitHub instructions require one}
```

- For humans says why the change is needed. For a change to the packages, that is what someone using them couldn't do or got wrong before, and what they can do now. Name a function when it is the point; leave out how it works.
- For AI holds what a reviewer must check: rules, edge cases, limits, what stays the same, and facts the diff can't show, such as how a real export is laid out. Leave out a recap of the diff file by file. For a small change, one sentence per section is enough.
- Leave out lists of decisions to approve or veto, and open questions: by the time a PR opens, every decision is made, and open questions belong in the thread before it.
- Leave out test logs and commands you ran. One sentence of evidence the diff can't show is fine, only for a check you ran, such as a regression test that fails on `main` before a fix, or what could not be tested and why.
- Never quote a real export in a PR, because PRs are public: no real names, account numbers, IBANs, communications or amounts. Use made-up values.
- When a push makes the description wrong, rewrite the parts it changes so the description matches the current PR, instead of adding an update note.

Example:

```
## For humans

`read` throws on an XLSX file without a preset's header, so an app couldn't show such a file's rows or map its columns by hand, as it can for a CSV file. `readSheets(bytes)` gives each sheet's rows, ready for the CSV parser's `guessRows` and `parseRows`.

## For AI

`readSheets(bytes)` returns each sheet's `name` and `rows`. A sheet ends a row at its last value, so every row gets empty cells up to the sheet's widest row. Those cells count against the reader's existing budget for a sheet's size, so one value far to the right can't fill millions of cells. A number with 3 decimals gets a fourth, `1.2340`, because `guessRows` could read `1.234` as a thousand. `read` and its presets don't change.
```

## Release PRs

A release PR uses the same two sections. For humans says in a sentence or two what the release brings, gives the new version and why it is a major, minor or patch release, and ends with the steps to run after merging, as [docs/architecture.md](../../../docs/architecture.md) describes them. For example: "1.3.0 adds `guessRows` to the CSV parser and `readSheets` to bank-statements. Both only add API, so this is a minor release." For AI has one bullet per new or changed package with its changes and their PR numbers, such as "`@robinmalfait/csv-parser`: `guessRows` and `guessRowsLayout` guess the columns of rows that are already split (#149).", and one bullet for all packages that don't change, released at the shared version.
