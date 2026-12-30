import type { XlsxPreset } from '../../types.ts'

export const xlsx: XlsxPreset = {
  id: 'be/argenta/xlsx',
  bank: { name: 'Argenta', country: 'BE', bic: ['ARSPBE22'] },
  format: 'xlsx',
  match: {
    headers: [
      [
        'Rekening',
        'Boekdatum',
        'Valutadatum',
        'Referentie',
        'Beschrijving',
        'Bedrag',
        'Munt',
        'Verrichtingsdatum',
        'Rekening tegenpartij',
        'Naam tegenpartij',
        'Mededeling',
      ],
    ],
  },
  options: {
    // The dates are dates and the amounts numbers, which the XLSX reader writes like this
    decimal: '.',
    date: { order: 'YMD', separator: '-' },
    columns: {
      account: 'Rekening',
      booking_date: 'Boekdatum',
      value_date: 'Valutadatum',
      bank_reference: 'Referentie',
      description: 'Beschrijving',
      amount: 'Bedrag',
      currency: 'Munt',
      counterparty_account: 'Rekening tegenpartij',
      counterparty_name: 'Naam tegenpartij',
      // Holds the structured communication as well, as `+++…+++`
      communication: 'Mededeling',
    },
  },
}
