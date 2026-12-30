import { parseError } from '@robinmalfait/bank-statement-core/testing'
import { read } from '@robinmalfait/bank-statements'
import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

// Checked against two real exports, of a current account and of a savings account. The sample
// file is made up in their layout.
describe('reads an export', () => {
  it('with the filters and the balance above the header', () => {
    let file = readFileSync(new URL('./samples/belfius.csv', import.meta.url))

    let { preamble, transactions } = parse(file, csv.options)

    expect(preamble).toContainEqual(['Laatste saldo', '1.234,56 EUR', ...Array(13).fill('')])
    expect(preamble).toContainEqual([
      'Datum/uur van het laatste saldo',
      '31/01/2026 10:00',
      ...Array(13).fill(''),
    ])
    expect(transactions.map(({ cells, ...transaction }) => transaction)).toEqual([
      {
        line: 14,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-30',
        value_date: '2026-01-30',
        amount: -4850,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Bakkerij Korenaar',
          account: null,
          bic: null,
          address: ['9000  Gent'],
        },
        description: CARD,
        communication: CARD,
        structured_communication: null,
      },
      {
        line: 15,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-28',
        value_date: '2026-01-28',
        amount: -35000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Lotte Peeters',
          account: 'BE71 0961 2345 6769',
          bic: 'GKCCBEBB',
          address: null,
        },
        description:
          'INSTANT OVERSCHRIJVING BELFIUS MOBILE NAAR             BE71 0961 2345 6769 Lotte Peeters Etentje                   REF. : 09054700AB280 VAL. 28-01',
        communication: 'Etentje',
        structured_communication: null,
      },
      {
        line: 16,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-26',
        value_date: '2026-01-26',
        amount: 845520,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Zonnebloem NV',
          account: 'BE62 5100 0754 7061',
          bic: 'GEBABEBB',
          address: ['Kerkstraat 1', '1000 Brussel'],
        },
        description:
          'STORTING VAN BE62 5100 0754 7061 Zonnebloem      NV /A/ 7HX0012-26-0000042 REF. :            7HX0012-26-0000042-2602600000000001 NAAR               BE14 0631 2345 6783 Pieter Maes                       REF. : 000354852 VAL. 26-01',
        communication: '/A/ 7HX0012-26-0000042',
        structured_communication: null,
      },
      {
        line: 17,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-15',
        value_date: '2026-01-15',
        amount: -96450,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Energie Vlaanderen',
          account: 'BE68 5390 0754 7034',
          bic: 'GKCCBEBB',
          address: ['Stationsstraat 10', '2800 Mechelen'],
        },
        description: DIRECT_DEBIT,
        communication: DIRECT_DEBIT,
        structured_communication: null,
      },
      {
        line: 18,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-12',
        value_date: '2026-01-10',
        amount: -12550,
        currency: 'EUR',
        balance: null,
        counterparty: { name: 'Cafe De Zon', account: null, bic: null, address: ['9000  Gent'] },
        description: CARD_BOOKED,
        communication: CARD_BOOKED,
        structured_communication: null,
      },
      {
        line: 19,
        account: 'BE14 0631 2345 6783',
        statement: '1',
        bank_reference: '3',
        booking_date: '2026-01-05',
        value_date: '2026-01-05',
        amount: -100000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Pieter Maes',
          account: 'BE78 0637 6543 2186',
          bic: 'GKCCBEBB',
          address: null,
        },
        description: STANDING_ORDER,
        communication: STANDING_ORDER,
        structured_communication: null,
      },
      {
        line: 20,
        account: 'BE14 0631 2345 6783',
        statement: '1',
        bank_reference: '2',
        booking_date: '2026-01-02',
        value_date: '2026-01-02',
        amount: -42170,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Water-link',
          account: 'BE68 5390 0754 7034',
          bic: 'GKCCBEBB',
          address: null,
        },
        description:
          'OVERSCHRIJVING BELFIUS MOBILE NAAR             BE68 5390 0754 7034 Water-link +++090/9337/55493+++           REF. : 0321548986Q285 VAL. 02-01',
        communication: '+++090/9337/55493+++',
        structured_communication: null,
      },
      {
        line: 21,
        account: 'BE14 0631 2345 6783',
        statement: '1',
        bank_reference: '1',
        booking_date: '2026-01-02',
        value_date: '2026-01-01',
        amount: 260,
        currency: 'EUR',
        balance: null,
        counterparty: { name: null, account: null, bic: null, address: ['9000 Gent'] },
        description: INTEREST,
        communication: INTEREST,
        structured_communication: null,
      },
    ])
  })

  describe('reads the balance above the header as the closing balance', () => {
    let file = readFileSync(new URL('./samples/belfius.csv', import.meta.url), 'latin1')

    it('with its date, without its time', () => {
      let { preset, statements } = read(file)

      expect(preset?.id).toBe('be/belfius/csv')
      expect(statements?.map((statement) => statement.closing_balance)).toEqual([
        { amount: 1234560, currency: 'EUR', date: '2026-01-31' },
      ])
    })

    it('at midnight', () => {
      let { statements } = read(file.replace(';31/01/2026 10:00', ';1/02/2026 00:00'))

      expect(statements?.[0].closing_balance?.date).toBe('2026-02-01')
    })

    it('below zero', () => {
      let { statements } = read(
        file
          .replace('Laatste saldo;1.234,56 EUR', 'Laatste saldo;-56,78 EUR')
          .replace(';31/01/2026 10:00', ';2/02/2026 23:59')
      )

      expect(statements?.[0].closing_balance).toEqual({
        amount: -56780,
        currency: 'EUR',
        date: '2026-02-02',
      })
    })

    it('as none when the file leaves it empty', () => {
      let { statements } = read(
        file
          .replace('Laatste saldo;1.234,56 EUR', 'Laatste saldo;')
          .replace(';31/01/2026 10:00', ';')
      )

      expect(statements?.[0].closing_balance).toBeNull()
    })

    it.each([
      [
        'Laatste saldo;1.234,56 EUR',
        'Laatste saldo;1.234,56',
        'Expected an amount and a currency after "Laatste saldo" above the header, got "1.234,56"',
      ],
      [
        'Laatste saldo;1.234,56 EUR',
        'Laatste saldo;1.234,5x EUR',
        'Expected an amount and a currency after "Laatste saldo" above the header, got "1.234,5x EUR"',
      ],
      [
        'Laatste saldo;1.234,56 EUR',
        'Laatste saldo;',
        'Expected an amount and a currency after "Laatste saldo" above the header, got ""',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 10:00:00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 10:00:00"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 24:00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 24:00"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 10:60',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 10:60"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 10-00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 10-00"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 +1:00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 +1:00"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026 ab:cd',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026 ab:cd"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/01/2026',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026"',
      ],
      [
        ';31/01/2026 10:00',
        ';31/02/2026 10:00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/02/2026 10:00"',
      ],
      [
        'Laatste saldo;1.234,56 EUR',
        'Laatste saldo;1.234,56 USD',
        'Expected the balance above the header in the currency of the rows, got USD',
      ],
    ])('and throws when %s is %s', (search, replace, message) => {
      expect(() => read(file.replace(search, replace))).toThrowError(parseError(message))
    })

    it('and throws when the rows have more than one account', () => {
      let rows = file.replace('BE14 0631 2345 6783;26/01/2026', 'BE68 5390 0754 7034;26/01/2026')

      expect(() => read(rows)).toThrowError(
        parseError('Expected one account with the balance above the header, got 2')
      )
    })

    it('and reads an export of only a header as no statements', () => {
      let header = file.indexOf('\n', file.indexOf('Rekening;Boekingsdatum'))
      let empty = file.slice(0, header + 1)

      expect(read(empty)).toMatchObject({ preset: { id: 'be/belfius/csv' }, statements: [] })
      expect(() =>
        read(empty.replace('Laatste saldo;1.234,56 EUR', 'Laatste saldo;1.234,56'))
      ).toThrowError(
        parseError(
          'Expected an amount and a currency after "Laatste saldo" above the header, got "1.234,56"'
        )
      )
    })
  })
})

const CARD =
  'BANCONTACT-AANKOOP - Bakkerij Korenaar - 9000 Gent  BE - 30/01/26 08:12 - CONTACTLOOS - KAART 6703 01XX    XXXX 1234 - Pieter Maes                               REF. : 0030123456789 VAL. 30-01'
const DIRECT_DEBIT =
  'UW EUROPESE DOMICILIERING O-123456/OCN VOOR Energie Vlaanderen    MEDEDELING: Voorschot januari 2026 klant 4021 - Pieter Maes  REFERTE SCHULDEISER: 5D1E8A0C3B7F4E2A9C6D1B8E7F0A3C5D  REF. : 08196AA012345 VAL. 15-01'
const CARD_BOOKED =
  'BANCONTACT - AANKOOP - Cafe De Zon - 9000        Gent BE - 10/01/26 21:40 - KAART 6703 01XX XXXX     1234 - Pieter Maes                                       REF. : 0030912345678 VAL. 10-01'
const STANDING_ORDER =
  'DOORLOPENDE BETALINGSOPDRACHT 12345678 NAAR            BE78 0637 6543 2186 Pieter Maes Sparen                   REF. : 08007AA000001 VAL. 05-01'
const INTEREST =
  'CREDITINTERESTEN                                       REF. : 0815411500001 VAL. 01-01'
