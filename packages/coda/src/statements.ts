import {
  isValidCreditorReference,
  isValidIban,
  normalizeIban,
  type Account,
  type Address,
  type Balance,
  type Communication,
  ParseError,
  type Statement as SharedStatement,
  type Transaction,
} from '@robinmalfait/bank-statement-core'
import { parseStructuredCommunication } from '@robinmalfait/bank-statement-core/be'
import type { Movement, Statement } from './index.ts'

// Whether the code "separate application" (5.1) names one. Banks choose its digits freely, but blank
// or zeros mean the file is an ordinary statement, also when the zone is shifted by a blank.
export function namesSeparateApplication(code: string) {
  let trimmed = code.trim()
  for (let i = 0; i < trimmed.length; i++) if (trimmed[i] !== '0') return true
  return false
}

// Maps parsed statements to the shape every parser in `@robinmalfait/bank-statement-core` shares.
// The top-level movements are the transactions, because they add up to the new balance. Their details
// are a breakdown that's already included in their amount.
export function toStatements(statements: Statement[]): SharedStatement<Statement, Movement>[] {
  return statements.map((statement) => {
    let { header, account, balance } = statement
    let currency = account.currency
    if (currency === '') {
      throw new ParseError(`Expected the currency of account ${account.number}, got a blank`, null)
    }

    // A separate application (see 7.2.1) has two balances of zero, which aren't the balance of the
    // account
    let hasBalances =
      !namesSeparateApplication(header.external_application_code) ||
      balance.old.balance !== 0 ||
      (balance.new !== null && balance.new.balance !== 0)

    return {
      account: {
        number: account.number,
        // Account structures 0, 2 and 3 (see 7.5)
        iban:
          account.type === 0
            ? toBelgianIban(account.number)
            : account.type === 2 || account.type === 3
              ? toIban(account.number)
              : null,
        bic: header.account.bic || null,
        currency,
      },
      // The sequence number of the statement on paper, as CAMT's `LglSeqNb`
      sequence: isZeros(balance.old.sequence_number.trim())
        ? null
        : balance.old.sequence_number.trim(),
      created_at: header.date,
      opening_balance: hasBalances
        ? toBalance(balance.old.balance, currency, balance.old.date)
        : null,
      closing_balance:
        hasBalances && balance.new !== null
          ? toBalance(balance.new.balance, currency, balance.new.date)
          : null,
      transactions: statement.movements.map((movement) => toTransaction(movement, currency)),
      source: statement,
    }
  })
}

function toTransaction(movement: Movement, currency: string): Transaction<Movement> {
  let { communication, counterparty } = movement
  let directDebit =
    communication.type === 'structured' && communication.code === 127 ? communication : null
  let original =
    communication.type === 'structured' && communication.code === 105 ? communication : null

  let address: Address | null = null
  let counterpartyName = counterparty.name
  let ultimate: string | null = null
  let fromBank: string[] = []
  for (let { communication } of movement.information) {
    if (communication.type !== 'structured') continue
    switch (communication.code) {
      case 1: {
        let lines = [communication.address, communication.locality].filter((line) => line !== '')
        if (lines.length > 0) address = { lines, country: null }
        counterpartyName ||= communication.name
        break
      }

      case 2: {
        if (communication.value !== '') fromBank.push(communication.value)
        break
      }

      // The counterparty of a debit is the creditor (008), of a credit the debtor (009)
      case 8:
      case 9: {
        if (communication.code === (movement.amount < 0 ? 8 : 9)) {
          ultimate ||= communication.name || null
        }
        break
      }
    }
  }

  // A card payment or its refund (113) names no counterparty, but its terminal is the shop's. An ATM
  // (transaction type 1) isn't the other side of a withdrawal, and a POS credit (114) is the shop's
  // own sale, at its own terminal.
  if (
    communication.type === 'structured' &&
    communication.code === 113 &&
    communication.transaction_type !== 1
  ) {
    counterpartyName ||= communication.identification_terminal.name
  }

  let account: Account | null = null
  if (counterparty.account.number !== '') {
    account = {
      number: counterparty.account.number,
      iban: toIban(counterparty.account.number),
      bic: movement.bic || null,
      currency: counterparty.account.currency || null,
    }
  }

  return {
    amount: movement.amount,
    currency,
    status: 'booked',
    booking_date: movement.entry_date,
    value_date: movement.value_date,
    bank_reference: movement.reference_number || null,

    // Customer reference (see 7.8): the EndToEndReference of a simple transaction or of the details
    // of a globalisation, and the PaymentInformationIdentification of the globalisation itself
    end_to_end_id: movement.details.length === 0 ? movement.customer_reference || null : null,

    mandate_id: directDebit?.mandate_reference || null,
    creditor_id: directDebit?.creditor_identification_code || null,
    code: {
      iso: null,
      // Febelfin's CAMT files write the same code, without CODA's type, with the issuer `BBA`
      proprietary: {
        issuer: 'BBA',
        code:
          movement.transaction_code.family +
          movement.transaction_code.transaction +
          movement.transaction_code.category,
      },
    },
    purpose: movement.purpose || null,
    category_purpose: movement.category_purpose || null,
    // In data record 2.2, or in the SEPA direct debit (127) when that's blank
    return:
      movement.r_transaction_type === '' && directDebit !== null
        ? toReturn(`${directDebit.type_of_r_transaction}`, directDebit.reason)
        : toReturn(movement.r_transaction_type, movement.r_reason),
    instructed_amount:
      original !== null && original.currency !== '' && original.currency !== currency
        ? {
            // The gross amount is unsigned, it has the sign of the movement
            amount:
              movement.amount < 0
                ? 0 - original.gross_amount_original_currency
                : original.gross_amount_original_currency,
            currency: original.currency,
            rate: original.rate || null,
          }
        : null,
    counterparty: {
      name: counterpartyName || null,
      account,
      address,
      ultimate,
    },
    communication: toCommunication(movement.communication),
    // What the bank writes besides the communication: communication 002 in an information record
    additional_information: fromBank.length > 0 ? fromBank.join('\n') : null,
    details: movement.details.map((detail) => toTransaction(detail, currency)),
    source: movement,
  }
}

function toCommunication(communication: Movement['communication']): Communication | null {
  switch (communication.type) {
    case 'unstructured':
      return communication.value === ''
        ? null
        : { type: 'unstructured', value: communication.value }

    case 'unknown':
      return { type: 'unknown', value: communication.code + communication.value }

    case 'structured': {
      switch (communication.code) {
        // ISO 11649 structured creditor reference, in its electronic form without spaces
        case 100: {
          let reference = normalizeIban(communication.value)
          return isValidCreditorReference(reference)
            ? { type: 'structured', scheme: 'RF', reference }
            : { type: 'unknown', value: communication.value }
        }

        // Belgian structured communication, `+++…+++`
        case 101:
        case 102: {
          let reference = parseStructuredCommunication(communication.value)
          return reference !== null
            ? { type: 'structured', scheme: 'BE', reference }
            : { type: 'unknown', value: communication.value }
        }

        case 127: {
          return communication.communication === ''
            ? null
            : { type: 'unstructured', value: communication.communication }
        }

        // The other structured communications describe the transaction, such as the card payment
        // or the securities, and stay in `source`
        default:
          return null
      }
    }

    default: {
      communication satisfies never
      throw new Error(`Unexpected communication: ${JSON.stringify(communication)}`)
    }
  }
}

// Type of R-transaction and the ISO reason return code, in data record 2.2
function toReturn(type: string, reason: string): Transaction['return'] {
  let returnType = R_TRANSACTION_TYPES[type]
  if (returnType === undefined) return null
  return { type: returnType, reason: reason || null }
}

const R_TRANSACTION_TYPES: Record<string, NonNullable<Transaction['return']>['type']> = {
  1: 'reject',
  2: 'return',
  3: 'refund',
  4: 'reversal',
  5: 'cancellation',
}

// A balance without a date can't be checked against the balances of other statements
function toBalance(amount: number, currency: string, date: string | null): Balance | null {
  return date === null ? null : { amount, currency, date }
}

// The specification doesn't tell which account structure the counterparty uses, so any account that
// passes the IBAN check is one
function toIban(number: string) {
  let iban = normalizeIban(number)
  return isValidIban(iban) ? iban : null
}

// A Belgian account number is 10 digits followed by 2 check digits: the remainder of the 10 digits
// divided by 97, or 97 when that's 0. Its IBAN is `BE`, 2 check digits and the 12 digits, so it says
// nothing the account number doesn't, but apps match accounts by IBAN.
function toBelgianIban(number: string) {
  if (number.length !== 12) return null
  for (let i = 0; i < number.length; i++) {
    let char = number.charCodeAt(i)
    if (char < ZERO || char > NINE) return null
  }
  let digits = Number(number)
  if ((Math.floor(digits / 100) % 97 || 97) !== digits % 100) return null

  // ISO 7064 MOD 97-10: the check digits are 98 minus the remainder of the account number followed by
  // `BE` as 1114 and `00` in place of the check digits
  let check = 98 - (((digits % 97) * 1_000_000 + 111_400) % 97)
  return `BE${check < 10 ? '0' : ''}${check}${number}`
}

const ZERO = 0x30
const NINE = 0x39

function isZeros(value: string) {
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '0') return false
  }
  return true
}
