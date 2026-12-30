# MeDirect

**Verified** against the layout of a real export of a current account: the header, `,` as
delimiter, dates as `DD/MM/YYYY`, a decimal point without a thousands separator, UTF-8 with a byte
order mark, `\n` line endings and no line break after the last row. The sample is our own, in that
layout.

- The newest row comes first, and `Balance` is the account's balance after its row. The preset
  checks that the dates go back in time and that every row's balance is the balance below it plus
  its amount, and gives each statement the balance before the oldest row as `opening_balance` and
  the one after the newest as `closing_balance`. `read` calls the export `likely`, not `verified`:
  the oldest row's amount is what gives the opening balance, so nothing checks it.
- The export has no account column. The file name, `<account>_DD_MM_YYYY_HH_mm.csv`, starts with
  the account's Belgian number, which the preset turns into its IBAN. A renamed file needs the
  `account` option.
- The export has no currency column, and a MeDirect current account can be in EUR, USD, GBP, CHF or
  NOK, so it needs the `currency` option.
- `From / To` is the counterparty's name, empty for a trade on the linked securities account, such
  as `BUY/GS_<fund>`. `Description` of a transfer is the counterparty's name and `/`.

Open:

- Whether `Description` of a transfer with a communication has it after the `/`. The real export had
  none, so `Description` stays the description.
- A sale, a dividend or a fee, and the export of a savings account.

## Documentation

MeDirect publishes no description of its CSV export that we could find. The bank code 876 and the
BIC `MBWMBEBB` come from the National Bank of Belgium's
[list of bank identification codes](https://www.nbb.be/doc/be/be/protocol/grouped_list_current.pdf),
and the currencies from MeDirect's
[fee information document](https://www.medirect.be/wp-content/uploads/MeDirect-BE-Fee-InformationDocument-EN.pdf).
