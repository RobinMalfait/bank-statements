# Argenta

**Verified** against the layout of two real exports from Argenta's online banking in Dutch, of a
current account and of a savings account, both last saved by Excel. The test exports are made up
in that layout.

One sheet, `Verrichtingen`, with the header on the first row and a transaction on each row below
it. The dates are numbers with the format `dd-mm-yyyy`, so the XLSX reader reads them as dates, and
the amounts are numbers with the format `#,##0.00`, negative for a debit. Excel stores some amounts
as the nearest double, which the reader rounds back. A counterparty without an account has no cell
in `Rekening tegenpartij`. `Mededeling` holds the free communication, or the structured one as
`+++…+++`.

`Verrichtingsdatum`, the day of the operation, such as a card payment, stays in `cells`. Every
other column has a field.

Open:

- The French export, and the CSV export.
- Whether Argenta's own download is laid out the same before Excel saves it, such as with inline
  strings instead of shared ones. The XLSX reader reads both.
- The export has no balance.
