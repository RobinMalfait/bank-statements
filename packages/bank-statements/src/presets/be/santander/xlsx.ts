import type { XlsxPreset } from '../../types.ts'

export const xlsx: XlsxPreset = {
  id: 'be/santander/xlsx',
  bank: { name: 'Santander Consumer Bank', country: 'BE', bic: ['BSCHBEBB'] },
  format: 'xlsx',
  match: {
    headers: [
      [
        'SPAARREKENING',
        'BOEKHOUDKUNDIGE DATUM',
        'VALUTADATUM',
        'BESCHRIJVING',
        'BEDRAG',
        'TEGENPARTIJ',
        'REKENINGNUMMER',
        'COMMUNICATIE',
        'REFERENTIE',
      ],
    ],
  },
  options: {
    // The dates are dates and the amounts numbers, which the XLSX reader writes like this
    decimal: '.',
    date: { order: 'YMD', separator: '-' },
    columns: {
      account: 'SPAARREKENING',
      booking_date: 'BOEKHOUDKUNDIGE DATUM',
      value_date: 'VALUTADATUM',
      description: 'BESCHRIJVING',
      amount: 'BEDRAG',
      counterparty_name: 'TEGENPARTIJ',
      counterparty_account: 'REKENINGNUMMER',
      communication: 'COMMUNICATIE',
      bank_reference: 'REFERENTIE',
    },
  },
  // The export has no currency column. Santander Consumer Bank only has regulated savings accounts
  // in Belgium, which Belgian law requires to be in euro.
  currency: 'EUR',
}
