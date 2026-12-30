# Belfius

**Verified** against two real exports in Dutch, of a current account and of a savings account:
`;` as delimiter, a decimal comma, whole amounts without one (`600`), dates as `D/MM/YYYY`, with or
without a leading zero on the day, and CRLF. Every line has the 15 fields of the header, so the
lines above it end in a row of `;`. The sample file is made up in their layout.

Above the header come nine lines with the filters used for the export, `Laatste saldo` and
`Datum/uur van het laatste saldo`, and an empty line. `Laatste saldo` is the balance at the time of
the export, `1.234,56 EUR`: `read` makes it the statement's `closing_balance`, with the day of
`31/01/2026 10:00`. Its time stays in `preamble`. With both lines empty there's no balance, and with
the rows of several accounts `read` throws, as the file doesn't say whose balance it is.

The rows come newest first. `Rekeninguittrekselnummer` and `Transactienummer` are empty on the
newest ones, which aren't on a statement yet. `Mededelingen` repeats `Transactie` for card payments,
direct debits and standing orders, and has only the communication for transfers.

Open:

- The encoding. Both exports had only ASCII, so Windows-1252 isn't confirmed.
- Whether `Bedrag` writes a thousands separator, as `Laatste saldo` does. Neither export had an
  amount of 1.000 or more.
- Whether `Landcode` is the country of the counterparty's address or of its account. It stays in
  `cells`.
- The French and English headers.

## Documentation

Belfius publishes no description of the columns. Its [help page on exporting](<https://www.belfius.be/webapps/nl/selfcare/belfius/rekeningen/saldo-historiek/Hoe-kan-ik-mijn-historiek-in-Belfius-Direct-Net-exporteren-naar-een-CSV-bestand-(Excel)>) only says the export is CSV or TXT, and that its file name holds the account number, the date, the time and a sequence number.
