# Santander Consumer Bank

**Verified** against the layout of a real export of a savings account, in Dutch, last saved by
Excel. The test export is made up in that layout.

One sheet, named after the account's IBAN, with the header on the first row and a transaction on
each row below it. The dates are numbers with the built-in date format 14, and the amounts plain
numbers, negative for a debit. A counterparty without a name is a space.

The export has no currency column. Santander Consumer Bank only offers regulated savings accounts
in Belgium, and Belgian law requires those to be in euro, so the preset gives `EUR`, which the
`currency` option overrides.

Open:

- The French export, and an export of several accounts, which may have a sheet per account. `read`
  reads every sheet with the header.
- The export has no balance.
