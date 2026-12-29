import { parseError } from '@robinmalfait/bank-statement-core/testing'
import { read } from '@robinmalfait/bank-statements'
import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export in Windows-1252, with the filters and the balance above the header', () => {
    let file = readFileSync(new URL('./samples/belfius.csv', import.meta.url))

    let { preamble, transactions } = parse(file, csv.options)

    expect(preamble).toContainEqual(['Laatste saldo', '1.234,56 EUR'])
    expect(preamble).toContainEqual(['Datum/uur van het laatste saldo', '31/01/2026 10:00:00'])
    expect(transactions.map(({ cells, ...transaction }) => transaction)).toEqual([
      {
        line: 14,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-28',
        value_date: '2026-01-27',
        amount: -8400,
        currency: 'EUR',
        balance: null,
        counterparty: { name: 'Café Zoë', account: null, bic: null, address: ['9000 Gent'] },
        description:
          'DEBITMASTERCARD-BETALING 27/01 Café Zoë Gent BE 8,40 EUR KAART NR 1234 5678 9012 3456 - Pieter Maes REF. : 0101A1A100003 VAL. 27-01',
        communication: null,
        structured_communication: null,
      },
      {
        line: 15,
        account: 'BE14 0631 2345 6783',
        statement: '00001',
        bank_reference: '12',
        booking_date: '2026-01-26',
        value_date: '2026-01-26',
        amount: 2345670,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Zonnebloem NV',
          account: 'BE62 5100 0754 7061',
          bic: 'GEBABEBB',
          address: ['Kerkstraat 1', '1000        BRUSSEL'],
        },
        description:
          'STORTING VAN BE62 5100 0754 7061 Zonnebloem NV NAAR                  BE14 0631 2345 6783 Loon januari REF. : 00354852 VAL. 26-01',
        communication: 'Loon januari',
        structured_communication: null,
      },
      {
        line: 16,
        account: 'BE14 0631 2345 6783',
        statement: '00001',
        bank_reference: '3',
        booking_date: '2026-01-05',
        value_date: '2026-01-05',
        amount: -1120000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Energie Vlaanderen',
          account: 'BE71 0961 2345 6769',
          bic: 'GKCCBEBB',
          address: null,
        },
        description:
          'OVERSCHRIJVING BELFIUS MOBILE NAAR Energie Vlaanderen +++090/9337/55493+++ REF. : 0321548986Q285 VAL. 05-01',
        communication: '+++090/9337/55493+++',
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

    it('below zero', () => {
      let { statements } = read(
        file
          .replace('Laatste saldo;1.234,56 EUR', 'Laatste saldo;-56,78 EUR')
          .replace(';31/01/2026 10:00:00', ';2/02/2026 23:59:59')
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
          .replace(';31/01/2026 10:00:00', ';')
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
        ';31/01/2026 10:00:00',
        ';31/01/2026',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/01/2026"',
      ],
      [
        ';31/01/2026 10:00:00',
        ';31/02/2026 10:00:00',
        'Expected a date and a time after "Datum/uur van het laatste saldo" above the header, got "31/02/2026 10:00:00"',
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
  })
})
