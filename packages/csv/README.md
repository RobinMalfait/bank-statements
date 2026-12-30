# CSV parser

Reads the CSV exports of bank statements, with the columns given or guessed.

```ts
import { guess, parse } from '@robinmalfait/csv-parser'

let { transactions } = parse(bytes, {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: 'Bedrag', currency: 'Munt' },
})
transactions[0].amount // -8450, in thousandths: -8.45
transactions[0].booking_date // '2026-01-14'
```

`parse` takes the bytes of a file or its text. Bytes are read as UTF-8 when they're valid UTF-8, and
as Windows-1252 otherwise, which older Belgian exports use. A byte order mark is left out.

The file is read as [RFC 4180](https://github.com/RobinMalfait/bank-statements/blob/main/packages/csv/resources/rfc4180.txt) describes it, with any of
`;`, `,`, tab or `|` as delimiter, and lines ending in CRLF, LF or a CR alone, as KBC exports them.
A file whose first line ends with a CR alone has to end every line that way. The header is the
first row that has every column `columns` names, unless the `header` option gives its line, so the lines some banks write above it end up in
`preamble`. Every field of a row is in its `cells`, also those of columns that `columns` doesn't name.

The parser throws instead of guessing: on a date or an amount it can't read, a row with a different
number of fields than the header, or a quote where RFC 4180 doesn't allow one. The error says the
column and the line, such as `Expected a date like DD/MM/YYYY, got "30/02/2026" in column "Datum" on line 2`.

## Rows

`readRows` splits a file into its rows the way `parse` does, each with the 1-based line it starts on,
for an app that shows the file, such as a screen where the user picks the columns. It takes the text
or the bytes and a delimiter, and throws the same errors on a broken quote or line end. A third
argument reads only the first rows.

```ts
let rows = readRows(bytes, ';', 20)
rows[0] // { line: 1, cells: ['Datum', 'Bedrag', 'Omschrijving'] }
```

`parseRows` reads rows that are already split, such as the rows of a spreadsheet, the way `parse`
reads a file, with the same options except the `delimiter`. Each row's `line` is the line its
errors name, and the one `header` and `skip` refer to.

```ts
let table = parseRows(
  [
    { line: 1, cells: ['Datum', 'Bedrag'] },
    { line: 2, cells: ['2026-12-24', '-12.5'] },
  ],
  {
    decimal: '.',
    date: { order: 'YMD', separator: '-' },
    columns: { booking_date: 'Datum', amount: 'Bedrag' },
  }
)
table.transactions[0].amount // -12500
```

## Columns

| Column                     | Value                                                                       |
| -------------------------- | --------------------------------------------------------------------------- |
| `booking_date`             | required, a date in the `date` format                                       |
| `amount`                   | required, one signed amount, `{ credit, debit }`, or `{ value, indicator }` |
| `value_date`               | a date in the `date` format                                                 |
| `currency`                 | an ISO 4217 code                                                            |
| `balance`                  | an amount, the balance the bank writes on each row                          |
| `account`                  | the account's own number, as written                                        |
| `statement`                | the number of the statement the row is on                                   |
| `bank_reference`           | the bank's number for the transaction                                       |
| `counterparty_name`        | text                                                                        |
| `counterparty_account`     | the counterparty's account number, as written                               |
| `counterparty_bic`         | text                                                                        |
| `counterparty_address`     | a list of columns, one per line of the address                              |
| `description`              | the bank's own description of the transaction                               |
| `communication`            | the free communication                                                      |
| `structured_communication` | a structured reference, such as `+++090/9337/55493+++` or an `RF`           |

With `{ credit, debit }`, each row fills one of the two. A debit is money that went out, whether
it's written with a minus or without.

With `{ value, indicator: { column, credit, debit } }`, the amount is in `value` and its direction in
`indicator.column`, as the values `credit` and `debit` it has there, such as `Bij` and `Af`. Any other
value throws, also one in another case, so a direction that isn't one of the two is never read as
money in. A debit is money that went out, with or without a minus, and a credit with a minus throws.
A file of only debits, or only credits, can give just that value, such as `{ column: 'Af/Bij',
debit: 'Af' }`, and then every other value throws.

```ts
let amount = { value: 'Bedrag', indicator: { column: 'Af/Bij', credit: 'Bij', debit: 'Af' } }
```

A column is its name in the header, or its position counted from 0, for a header that has no name
for it or the same name twice. A position counts in the header row, which is still the first row
with every name that `columns` has, or the first row of the file when every column is a position,
unless `header` gives its line.
An error names such a column by its position counted from 1, as `in column 3 on line 2`.

```ts
parse(bytes, { ...options, columns: { booking_date: 'Datum', amount: 'Bedrag', description: 2 } })
```

`header` gives the line the header starts on, counted from 1, with every row above it in
`preamble`. `null` says the file has no header: every row from the first line is a transaction,
every column has to be a position, every row has as many fields as the first one that isn't blank
or skipped, and `header` in the result is empty.

```ts
parse(bytes, { ...options, header: null, columns: { booking_date: 0, amount: 1, description: 2 } })
```

`skip` lists the lines of rows to leave out, such as a total that's no transaction, as the line each
row starts on, which `readRows` gives. `parse` still throws on every other row it can't read, and on
a skipped row whose quotes or line ends are broken, as it can't tell where such a row ends. A line
that starts no row below the header throws as well, as it was meant for another file.

```ts
parse(bytes, { ...options, skip: [14] })
```

## Statements

`toStatements` maps the rows to the `Statement` and `Transaction` types of
`@robinmalfait/bank-statement-core`, so a CSV export reads like any other format. It makes one
statement per account, with its transactions in the order of the file, and every row is still in its
transaction's `source`. Rows of one IBAN are one account, also when some write it with spaces and
others without.

```ts
let statements = toStatements(parse(bytes, options), { currency: 'EUR' })
```

`account` and `currency` in the second argument are for exports without those columns, and only
count for rows without a value of their own. A row without either throws, and so does an empty
account or a currency that isn't an ISO 4217 code.

- Account numbers keep how they're written in `number`, and get an `iban` when they're a valid IBAN.
- A structured communication becomes `{ type: 'structured', scheme: 'BE' }` for `+++…+++`, or
  `scheme: 'RF'` for an ISO 11649 creditor reference, also when a bank writes it in the column of the
  free communication. There, a Belgian one has to be written with `+++` or `***`, because 1 in 97 of
  any 12 digits pass its check. A value in the column of structured communications that neither
  reads becomes `{ type: 'unknown' }`, and a row without a communication gets `null`.
- CSV exports have no opening or closing balance, so those are `null`. The balance some banks write
  on each row stays in `source`, because it isn't known yet whether it's the balance before or after
  the row.

## Guessing the columns

`guess` works out the options of a file without a preset: the delimiter, the header, the decimal
mark, the date format and which column holds what. It reads the column names in Dutch, French,
English and German, and checks them against the values in the first 200 rows. A column whose name
it doesn't know gets a role from its values: dates, amounts, currency codes, or the longest text as
the description.

```ts
let { options, assumed } = guess(bytes)
let { transactions } = parse(bytes, options)
```

`assumed` lists the settings no value settled, such as `'date'` when no day is above 12 or no year
has 4 digits, or `'decimal'` when every amount is a whole number or has 3 decimals, like `1.500`.
Where several fit, they're the Belgian defaults, DMY and a decimal comma. An app should let the user
confirm them. Only the
columns of amounts, and those whose name it doesn't know, settle the decimal mark, so a reference
like `12.34` doesn't. In a file with a header, a column without a name never settles it.

A column without a name gets its role from its values only, and is referred to by its position. In a
file with a header, it's never the amount, because it could as well be a balance or a fee, so the
user maps it by its position. Every column of a file without a header, whose first row holds a date,
is read by its values and its position too. Such a file has to start
with its rows, after blank lines at most, because `parse` reads every row of a file without a
header: one with other lines above its rows throws. So does a header with an amount where it names
the amount, such as the first transaction without its date, or with a date that doesn't exist, such
as `31/02/2026`, where it names the date. A column whose name another column has
is left out, because the name says what it holds, such as a balance, but not which of the two to
read. When the header isn't on the first line, or a column is a position, `guess` gives the line of
the header in `header`, so `parse` reads the header it guessed.

The booking date and the amount come from columns that fill every row, because `parse` requires
them. An amount without a minus or a plus next to a column of `Debit` and `Credit`, `D` and `C` or `Af`
and `Bij` takes its direction from that column, as `{ value, indicator }`, when the column writes
each direction one way, on every row, zeros too. A column named after both, such as `Debit/Credit`,
comes first. One named as a reference or another field, other than the description, or whose name
another column has, even one named after both, is never it.

`guess` throws rather than guess wrong money: on a column named as the amount whose values
aren't amounts or that has a blank, instead of taking another column's numbers, and on an amount
whose sign doesn't agree with a column of `Debit` and `Credit` next to it, such as a debit without
a minus in a column that also has a minus, or a value that isn't a direction in a column named
after both, such as `Debit/Credit`. It checks those in the first 200 rows, which it reads. A column named only
`Amount` comes before one with a longer name, such as `Fee amount`.

An app can give `guess` what it already knows, such as what the user picked on a mapping screen:
the `delimiter`, the `header` line or `null`, and the lines to `skip`, as in `Options`. `guess` takes
them as they are and gives them back in `options`, so `parse` reads the rows `guess` looked at. A
file with a total below its rows, which has no date or no direction, can't be guessed as a whole,
but can once the user skips that line. A header it's given is the header, even when it looks like
a row, and a line to skip has to start a row below the header, as `parse` requires.

```ts
let { options } = guess(bytes, { delimiter: ';', skip: [7] })
```

`guessLayout` gives only the `delimiter` and the `header` line, which `guess` works out first. It
reads a file whose columns `guess` can't find, such as one with an amount without a name, so an app
can still show its rows with `readRows` and let the user map the columns. It takes the same
`given`. Besides a file it can't read as CSV, such as a quote that's never closed, it throws only on
a file with fewer than two columns, a header it can't find, rows of a file without a header below
other lines, or a line to skip that starts no row below the header.

```ts
let layout = guessLayout(bytes)
let rows = readRows(bytes, layout.delimiter)
```

`guessRows` and `guessRowsLayout` do the same for rows that are already split, such as the rows of
a sheet, which `parseRows` reads. They take `header` and `skip`, and give the options without a
`delimiter`, so `parseRows(rows, guessRows(rows).options)` reads the rows `guessRows` looked at. A
guess of the rows of a file is the guess of the file with its delimiter. Rows are read as they are,
so a sheet's rows that end at their last value have to be filled to the header's width first, as
`parseRows` needs too, and a line without a row, such as an empty one a sheet leaves out, can't be
skipped.

```ts
let { options } = guessRows(rows, { skip: [7] })
let { transactions } = parseRows(rows, options)
```

## Specification

[RFC 4180](https://github.com/RobinMalfait/bank-statements/blob/main/packages/csv/resources/rfc4180.txt), from the [RFC Editor](https://www.rfc-editor.org/rfc/rfc4180),
whose distribution is unlimited. It describes CSV with a comma and CRLF. Bank exports also use `;`,
tab or `|`, and LF or CR, which the parser reads the same way. Banks don't publish the columns of
their exports, so those are in the presets of `@robinmalfait/bank-statements`, each with where its
columns come from.
