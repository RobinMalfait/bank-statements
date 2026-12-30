// ISO 20022 Bank-to-Customer Statement (camt.053) and Bank-to-Customer Account Report (camt.052),
// from version 02 to version 08 and later. A report has the elements of a statement, with `Rpt`
// for `Stmt` and `Report` for `Statement` in their names, and its balances are optional.
//
// Specifications:
// - Message definitions and schemas: https://www.iso20022.org/iso-20022-message-definitions
// - Febelfin, the Belgian subset of camt.053.001.02 (version 2.1):
//   https://febelfin.be/en/publications/2023/febelfin-banking-standards-for-online-banking
//
// Elements are read by their name, whatever their namespace, because the versions differ in their
// namespace and some banks leave it out. Where a later version changed an element, both forms are
// read. Element names in comments are those of the schemas, such as `Ntry/BkTxCd/Prtry`.

import { isoDate, quote } from '@robinmalfait/bank-statement-core'
import {
  elementError,
  localName,
  read as readXml,
  toElement,
  type Element,
  type Tape,
} from '@robinmalfait/bank-statement-core/xml'

export type Message = ReturnType<typeof parse>
export type GroupHeader = Message['group_header']
export type Statement = ReturnType<typeof readStatement>
/** A camt.052 report, with the same fields as a statement */
export type Report = Statement
export type Balance = Statement['balances'][number]
export type Entry = Statement['entries'][number]
export type TransactionDetails = Entry['details'][number]['transactions'][number]

export type Amount = {
  /** Whole number in thousandths, e.g.: `8850` is 8.85 */
  value: number
  /** ISO 4217 currency code */
  currency: string
}

/** A code from an ISO 20022 external code list, or a proprietary one */
export type Code = { type: 'code'; value: string } | { type: 'proprietary'; value: string }

export type CreditDebit = 'CRDT' | 'DBIT'

export type Party =
  ReturnType<typeof readPartyIdentification> | ReturnType<typeof readFinancialInstitution>

const MESSAGE_PREFIX = 'urn:iso:std:iso:20022:tech:xsd:'

/** An element no reader looked at, kept whole, with the path to it */
export type Unread = { path: string; element: Element }
export type { Element } from '@robinmalfait/bank-statement-core/xml'

// An element, by its index in the tape
type Node = number

// Whether a text looks like a camt.053 or camt.052 message: its first two elements are `Document`
// and `BkToCstmrStmt` or `BkToCstmrAcctRpt`, with or without a prefix or a namespace, within the
// first 4 KB. Before them it allows only white space, the XML declaration, processing instructions
// and comments, so a document type declaration, which `parse` refuses, doesn't look like one either.
export function sniff(text: string) {
  let head = text.slice(0, SNIFF_LENGTH)
  let names: string[] = []
  let i = head.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0

  while (names.length < 2) {
    while (isWhiteSpace(head.charCodeAt(i))) i += 1
    if (head.charCodeAt(i) !== LESS_THAN) return false

    // [15] Comment and [16] PI, which includes the XML declaration
    let close = head.startsWith('<!--', i)
      ? '-->'
      : head.charCodeAt(i + 1) === QUESTION_MARK
        ? '?>'
        : null
    if (close !== null) {
      // After the `<!--` or `<?`, so `<!-->` doesn't close itself
      let end = head.indexOf(close, i + (close === '-->' ? 4 : 2))
      if (end === -1) return false
      i = end + close.length
      continue
    }

    // [40] STag, up to the end of its name
    let start = i + 1
    let end = start
    while (end < head.length && !isNameEnd(head.charCodeAt(end))) end += 1
    if (end === head.length || end === start) return false

    let name = head.slice(start, end)
    names.push(name.slice(name.indexOf(':') + 1))

    // An attribute value may contain a `>`
    i = end
    while (i < head.length && head.charCodeAt(i) !== GREATER_THAN) {
      let quote = head.charCodeAt(i)
      if (quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE) {
        i = head.indexOf(String.fromCharCode(quote), i + 1)
        if (i === -1) return false
      }
      i += 1
    }
    if (i === head.length) return false

    // [44] EmptyElemTag: an empty Document, BkToCstmrStmt or BkToCstmrAcctRpt has no statements
    if (head.charCodeAt(i - 1) === SLASH) return false
    i += 1
  }

  return (
    names[0] === 'Document' && (names[1] === 'BkToCstmrStmt' || names[1] === 'BkToCstmrAcctRpt')
  )
}

const SNIFF_LENGTH = 4096

function isWhiteSpace(code: number) {
  return code === SPACE || code === TAB || code === LINE_BREAK || code === CARRIAGE_RETURN
}

function isNameEnd(code: number) {
  return isWhiteSpace(code) || code === GREATER_THAN || code === SLASH
}

export function parse(xml: string) {
  tape = readXml(xml)
  flags = new Uint8Array(tape.count)
  positions = new Uint32Array(tape.count)
  try {
    return readMessage(tape.root)
  } finally {
    // So the tape of this file can be garbage collected
    tape = EMPTY
    flags = new Uint8Array(0)
    positions = new Uint32Array(0)
  }
}

function readMessage(document: Node) {
  let root = localName(tape, document)
  if (root !== 'Document') throw elementError(`Expected a Document, got ${root}`, path(document))

  let statement = optional(document, 'BkToCstmrStmt', (node) => node)
  let report = optional(document, 'BkToCstmrAcctRpt', (node) => node)
  if ((statement === null) === (report === null)) {
    throw elementError(`Expected either a BkToCstmrStmt or a BkToCstmrAcctRpt`, path(document))
  }
  let type = statement !== null ? ('statement' as const) : ('report' as const)
  let message = (statement ?? report)!
  let expected = statement !== null ? 'camt.053' : 'camt.052'

  // The namespace says which message and version this is, e.g.
  // `urn:iso:std:iso:20022:tech:xsd:camt.053.001.02`
  let namespace = tape.namespaces[tape.namespace[document]]
  let version = namespace?.startsWith(MESSAGE_PREFIX)
    ? namespace.slice(MESSAGE_PREFIX.length)
    : null
  if (version !== null && !version.startsWith(`${expected}.`)) {
    throw elementError(`Expected a ${expected} message, got ${version}`, path(document))
  }

  let group_header = required(message, 'GrpHdr', readGroupHeader)
  let name = statement !== null ? 'Stmt' : 'Rpt'
  let records = all(message, name, (node) =>
    readStatement(node, type, isPaginated(group_header.pagination))
  )
  if (records.length === 0) throw elementError(`Expected a ${name}`, path(message))

  // Version 08 and later
  let supplementary_data = all(message, 'SplmtryData', readSupplementaryData)
  return type === 'statement'
    ? {
        type,
        version,
        group_header,
        statements: records,
        supplementary_data,
        unread: unread(document),
      }
    : {
        type,
        version,
        group_header,
        reports: records,
        supplementary_data,
        unread: unread(document),
      }
}

function readGroupHeader(node: Node) {
  return {
    message_id: required(node, 'MsgId', text),
    created_at: required(node, 'CreDtTm', dateTime),
    recipient: optional(node, 'MsgRcpt', readPartyIdentification),
    pagination: optional(node, 'MsgPgntn', readPagination),
    additional_information: optional(node, 'AddtlInf', text),
  }
}

function readPagination(node: Node) {
  return {
    page: required(node, 'PgNb', digits),
    last: required(node, 'LastPgInd', boolean),
  }
}

// One page of more, whose entries are only part of what a summary may count
function isPaginated(pagination: ReturnType<typeof readPagination> | null) {
  return pagination !== null && (Number(pagination.page) !== 1 || !pagination.last)
}

function readStatement(node: Node, type: 'statement' | 'report', paginatedMessage: boolean) {
  let report = type === 'report'
  let statement = {
    id: required(node, 'Id', text),
    // Version 03 and later
    pagination: optional(node, report ? 'RptPgntn' : 'StmtPgntn', readPagination),
    electronic_sequence: optional(node, 'ElctrncSeqNb', digits),
    legal_sequence: optional(node, 'LglSeqNb', digits),
    // Required up to version 07
    created_at: optional(node, 'CreDtTm', dateTime),
    period: optional(node, 'FrToDt', readPeriod),
    copy_duplicate: optional(node, 'CpyDplctInd', (node) =>
      oneOf(node, ['CODU', 'COPY', 'DUPL'] as const)
    ),
    reporting_source: optional(node, 'RptgSrc', code),
    account: required(node, 'Acct', readStatementAccount),
    related_account: optional(node, 'RltdAcct', readAccount),
    balances: all(node, 'Bal', readBalance),
    summary: optional(node, 'TxsSummry', readSummary),
    entries: all(node, 'Ntry', readEntry),
    additional_information: optional(node, report ? 'AddtlRptInf' : 'AddtlStmtInf', text),
    unread: unread(node),
  }

  // A report may leave its balances out, a statement always has one
  if (!report && statement.balances.length === 0) {
    throw elementError(`Expected a Bal`, path(node))
  }
  // Banks differ on whether the summary of a page counts the page or the whole statement, so it's
  // only checked when the entries are all there
  if (statement.summary && !paginatedMessage && !isPaginated(statement.pagination)) {
    checkSummary(statement.summary, statement.entries, `${path(node)}/TxsSummry`)
  }

  return statement
}

function readPeriod(node: Node) {
  return {
    from: required(node, 'FrDtTm', dateTime),
    to: required(node, 'ToDtTm', dateTime),
  }
}

// CashAccount20 and later
//
// From version 09 on (CashAccount40), an account can have a proxy instead of an Id, such as a
// phone number, as long as it has one of the two. Banks send that in older versions too, and
// sometimes an account with neither, so both are read in every version. See section 6.1.1.3 of
// https://www.iso20022.org/sites/default/files/2020-12/ISO20022_MDRPart2_BankToCustomerCashManagement_2020_2021_v1_ForSEGReview.pdf
function readAccount(node: Node) {
  return {
    id: optional(node, 'Id', readAccountIdentification),
    // ProxyAccountIdentification1
    proxy: optional(node, 'Prxy', (node) => ({
      type: optional(node, 'Tp', code),
      id: required(node, 'Id', text),
    })),
    type: optional(node, 'Tp', code),
    currency: optional(node, 'Ccy', currency),
    name: optional(node, 'Nm', text),
    owner: optional(node, 'Ownr', readPartyIdentification),
    servicer: optional(node, 'Svcr', readFinancialInstitution),
  }
}

// The account a statement is about, which needs its Id
function readStatementAccount(node: Node) {
  let { id, ...account } = readAccount(node)
  if (id === null) throw elementError(`Expected Id`, path(node))
  return { id, ...account }
}

// AccountIdentification4Choice
function readAccountIdentification(node: Node) {
  let iban = optional(node, 'IBAN', text)
  let other = optional(node, 'Othr', (node) => ({
    type: 'other' as const,
    id: required(node, 'Id', text),
    scheme: optional(node, 'SchmeNm', code),
    issuer: optional(node, 'Issr', text),
  }))

  if (iban !== null && other === null) return { type: 'iban' as const, iban }
  if (other !== null && iban === null) return other
  throw elementError(`Expected either an IBAN or an Othr`, path(node))
}

// PartyIdentification32 and later
function readPartyIdentification(node: Node) {
  return {
    type: 'party' as const,
    name: optional(node, 'Nm', text),
    postal_address: optional(node, 'PstlAdr', readPostalAddress),
    id: optional(node, 'Id', (node) => {
      let organisation = optional(node, 'OrgId', (node) => ({
        type: 'organisation' as const,
        // Up to version 04 the BIC or BEI, from version 05 on any BIC
        bic: optional(node, 'BICOrBEI', text) ?? optional(node, 'AnyBIC', text),
        lei: optional(node, 'LEI', text),
        other: all(node, 'Othr', readGenericIdentification),
      }))
      let person = optional(node, 'PrvtId', (node) => ({
        type: 'person' as const,
        birth: optional(node, 'DtAndPlcOfBirth', (node) => ({
          date: required(node, 'BirthDt', date),
          province: optional(node, 'PrvcOfBirth', text),
          city: required(node, 'CityOfBirth', text),
          country: required(node, 'CtryOfBirth', country),
        })),
        other: all(node, 'Othr', readGenericIdentification),
      }))

      if (organisation && !person) return organisation
      if (person && !organisation) return person
      throw elementError(`Expected either an OrgId or a PrvtId`, path(node))
    }),
    country_of_residence: optional(node, 'CtryOfRes', country),
  }
}

function readGenericIdentification(node: Node) {
  return {
    id: required(node, 'Id', text),
    scheme: optional(node, 'SchmeNm', code),
    issuer: optional(node, 'Issr', text),
  }
}

// PostalAddress6 and later
function readPostalAddress(node: Node) {
  return {
    type: optional(node, 'AdrTp', (node) =>
      // A code up to version 07, a choice of a code or a proprietary one from version 08 on
      tape.firstChild[node] !== -1 ? code(node) : { type: 'code' as const, value: text(node) }
    ),
    department: optional(node, 'Dept', text),
    sub_department: optional(node, 'SubDept', text),
    street_name: optional(node, 'StrtNm', text),
    building_number: optional(node, 'BldgNb', text),
    building_name: optional(node, 'BldgNm', text),
    floor: optional(node, 'Flr', text),
    post_box: optional(node, 'PstBx', text),
    room: optional(node, 'Room', text),
    post_code: optional(node, 'PstCd', text),
    town_name: optional(node, 'TwnNm', text),
    town_location_name: optional(node, 'TwnLctnNm', text),
    district_name: optional(node, 'DstrctNm', text),
    country_sub_division: optional(node, 'CtrySubDvsn', text),
    country: optional(node, 'Ctry', country),
    address_lines: all(node, 'AdrLine', text),
  }
}

// BranchAndFinancialInstitutionIdentification4 and later
function readFinancialInstitution(node: Node) {
  let institution = required(node, 'FinInstnId', (node) => node)
  return {
    type: 'agent' as const,
    // BIC up to version 04, BICFI from version 05 on
    bic: optional(institution, 'BIC', text) ?? optional(institution, 'BICFI', text),
    clearing_system_member: optional(institution, 'ClrSysMmbId', (node) => ({
      clearing_system: optional(node, 'ClrSysId', code),
      member_id: required(node, 'MmbId', text),
    })),
    lei: optional(institution, 'LEI', text),
    name: optional(institution, 'Nm', text),
    postal_address: optional(institution, 'PstlAdr', readPostalAddress),
    other: optional(institution, 'Othr', readGenericIdentification),
    branch: optional(node, 'BrnchId', (node) => ({
      id: optional(node, 'Id', text),
      name: optional(node, 'Nm', text),
      postal_address: optional(node, 'PstlAdr', readPostalAddress),
    })),
  }
}

// Party40Choice from version 08 on, before that always a party
function readParty(node: Node): Party {
  let party = optional(node, 'Pty', readPartyIdentification)
  let agent = optional(node, 'Agt', readFinancialInstitution)
  if (party && agent) throw elementError(`Expected either a Pty or an Agt`, path(node))
  return agent ?? party ?? readPartyIdentification(node)
}

// CashBalance3 and later
function readBalance(node: Node) {
  return {
    type: required(node, 'Tp', (node) => ({
      // OPBD, CLBD, … in BalanceType12Code
      code: required(node, 'CdOrPrtry', code),
      sub_type: optional(node, 'SubTp', code),
    })),
    // Once up to version 07, any number of times from version 08 on
    credit_lines: all(node, 'CdtLine', (node) => ({
      included: required(node, 'Incl', boolean),
      type: optional(node, 'Tp', code),
      amount: optional(node, 'Amt', amount),
    })),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    date: required(node, 'Dt', dateOrDateTime),
    availability: all(node, 'Avlbty', readAvailability),
  }
}

// TotalTransactions2 and later
function readSummary(node: Node) {
  let count = (node: Node) => optional(node, 'NbOfNtries', number)
  let sum = (node: Node) => optional(node, 'Sum', decimalAmount)
  let totals = (node: Node) => ({ count: count(node), sum: sum(node) })

  // TtlNetNtryAmt and CdtDbtInd up to version 03, TtlNetNtry from version 04 on. TtlNetNtryAmt is a
  // DecimalNumber, which can be negative, and its CdtDbtInd is optional: a negative amount with
  // one would say it twice, or contradict it.
  let net = (node: Node) =>
    optional(node, 'TtlNetNtry', (node) => ({
      amount: required(node, 'Amt', decimalAmount),
      credit_debit: required(node, 'CdtDbtInd', creditDebit),
    })) ??
    optional(node, 'TtlNetNtryAmt', (amount) => {
      let credit_debit = optional(node, 'CdtDbtInd', creditDebit)
      return {
        amount: credit_debit === null ? signedDecimalAmount(amount) : decimalAmount(amount),
        credit_debit,
      }
    })

  return {
    total: optional(node, 'TtlNtries', (node) => ({
      count: count(node),
      sum: sum(node),
      net: net(node),
    })),
    credits: optional(node, 'TtlCdtNtries', totals),
    debits: optional(node, 'TtlDbtNtries', totals),
    per_bank_transaction_code: all(node, 'TtlNtriesPerBkTxCd', (node) => ({
      count: count(node),
      sum: sum(node),
      net: net(node),
      // Version 04 and later
      credits: optional(node, 'CdtNtries', totals),
      debits: optional(node, 'DbtNtries', totals),
      forecast: optional(node, 'FcstInd', boolean),
      bank_transaction_code: required(node, 'BkTxCd', readBankTransactionCode),
      date: optional(node, 'Dt', dateOrDateTime),
    })),
  }
}

type ReadEntry = ReturnType<typeof readEntry>
type Totals = {
  count: number | null
  sum: number | null
  net?: { amount: number; credit_debit: CreditDebit | null } | null
}

// The summary counts the entries of this statement, without regard to their currency. The entries
// are tallied once, by bank transaction code as well, so a summary of many groups is checked in
// linear time, also when they repeat a code.
function checkSummary(summary: ReturnType<typeof readSummary>, entries: ReadEntry[], path: string) {
  let all = newTallies()
  let byCode = new Map<string, Tallies>()
  let groups = summary.per_bank_transaction_code
  for (let entry of entries) {
    addEntry(all, entry)
    if (groups.length > 0) {
      for (let key of codeKeys(entry.bank_transaction_code)) {
        let tallies = byCode.get(key)
        if (tallies === undefined) byCode.set(key, (tallies = newTallies()))
        addEntry(tallies, entry)
      }
    }
  }

  checkTotals(summary.total, all, `${path}/TtlNtries`)
  checkTotals(summary.credits, only(all.credits), `${path}/TtlCdtNtries`)
  checkTotals(summary.debits, only(all.debits), `${path}/TtlDbtNtries`)

  // A forecast counts entries that aren't in the statement yet, and the date of a group doesn't say
  // whether it's the booking date or the value date of its entries, so those groups stay unchecked
  groups.forEach((group, i) => {
    if (group.forecast === true || group.date !== null) return
    let found = byCode.get(codeKey(group.bank_transaction_code)) ?? newTallies()
    let groupPath = `${path}/TtlNtriesPerBkTxCd[${i + 1}]`
    checkTotals(group, found, groupPath)
    checkTotals(group.credits, only(found.credits), `${groupPath}/CdtNtries`)
    checkTotals(group.debits, only(found.debits), `${groupPath}/DbtNtries`)
  })
}

// How many entries there are and what they add up to. The sum is `null` past the safe integers,
// where it would be rounded and could match a wrong total.
type Tally = { count: number; sum: number | null }
type Tallies = { all: Tally; credits: Tally; debits: Tally }

function newTallies(): Tallies {
  return { all: { count: 0, sum: 0 }, credits: { count: 0, sum: 0 }, debits: { count: 0, sum: 0 } }
}

function addEntry(tallies: Tallies, entry: ReadEntry) {
  for (let tally of [
    tallies.all,
    entry.credit_debit === 'CRDT' ? tallies.credits : tallies.debits,
  ]) {
    tally.count += 1
    if (tally.sum !== null) {
      tally.sum += entry.amount.value
      if (!Number.isSafeInteger(tally.sum)) tally.sum = null
    }
  }
}

// The tallies of only the credits or only the debits
function only(tally: Tally): Tallies {
  return { all: tally, credits: tally, debits: tally }
}

function checkTotals(totals: Totals | null, tallies: Tallies, path: string) {
  if (totals === null) return

  let sum = (tally: Tally) => {
    if (tally.sum === null) {
      throw elementError(`Expected entries that add up to a smaller amount`, path)
    }
    return tally.sum
  }

  if (totals.count !== null && totals.count !== tallies.all.count) {
    throw elementError(
      `Expected ${tallies.all.count} entries, got ${totals.count}`,
      `${path}/NbOfNtries`
    )
  }
  if (totals.sum !== null) {
    let expected = sum(tallies.all)
    if (totals.sum !== expected) {
      throw elementError(
        `Expected a sum of ${formatAmount(expected)}, got ${formatAmount(totals.sum)}`,
        `${path}/Sum`
      )
    }
  }
  if (totals.net) {
    let { amount, credit_debit } = totals.net
    let expected = sum(tallies.credits) - sum(tallies.debits)
    let found = credit_debit === 'DBIT' ? 0 - amount : amount
    if (found !== expected) {
      throw elementError(
        `Expected a net amount of ${formatAmount(expected)}, got ${formatAmount(found)}`,
        path
      )
    }
  }
}

// An entry is in a group when it has the codes of the group: the domain, the proprietary code, or
// both. So an entry is tallied under each of those.
function codeKeys({ domain, proprietary }: ReadEntry['bank_transaction_code']) {
  let keys = []
  if (domain !== null) keys.push(codeKey({ domain, proprietary: null }))
  if (proprietary !== null) keys.push(codeKey({ domain: null, proprietary }))
  if (domain !== null && proprietary !== null) keys.push(codeKey({ domain, proprietary }))
  return keys
}

function codeKey({ domain, proprietary }: ReadEntry['bank_transaction_code']) {
  return JSON.stringify([
    domain && [domain.code, domain.family.code, domain.family.sub_family],
    proprietary && [proprietary.code, proprietary.issuer],
  ])
}

// ReportEntry2 and later
function readEntry(node: Node) {
  return {
    reference: optional(node, 'NtryRef', text),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    reversal: optional(node, 'RvslInd', boolean),
    // EntryStatus2Code up to version 07: BOOK, PDNG or INFO. From version 08 on a choice of an
    // external code or a proprietary one.
    status: required(node, 'Sts', (node) =>
      tape.firstChild[node] !== -1
        ? code(node)
        : { type: 'code' as const, value: oneOf(node, ['BOOK', 'PDNG', 'INFO'] as const) }
    ),
    booking_date: optional(node, 'BookgDt', dateOrDateTime),
    value_date: optional(node, 'ValDt', dateOrDateTime),
    account_servicer_reference: optional(node, 'AcctSvcrRef', text),
    availability: all(node, 'Avlbty', readAvailability),
    bank_transaction_code: required(node, 'BkTxCd', readBankTransactionCode),
    commission_waiver: optional(node, 'ComssnWvrInd', boolean),
    additional_information_indicator: optional(node, 'AddtlInfInd', (node) => ({
      message_name: optional(node, 'MsgNmId', text),
      message_id: optional(node, 'MsgId', text),
    })),
    amount_details: optional(node, 'AmtDtls', readAmountDetails),
    charges: readCharges(node),
    technical_input_channel: optional(node, 'TechInptChanl', code),
    interest: readInterest(node),
    // Version 03 and later
    card_transaction: optional(node, 'CardTx', readCardEntry),
    details: all(node, 'NtryDtls', (node) => ({
      batch: optional(node, 'Btch', readBatch),
      transactions: all(node, 'TxDtls', readTransactionDetails),
    })),
    additional_information: optional(node, 'AddtlNtryInf', text),
    unread: unread(node),
  }
}

// BankTransactionCodeStructure4
//
// Febelfin: the Belgian code, as in CODA, is the proprietary code with the issuer `BBA`. Its
// family is in positions 1 and 2, its transaction in 3 and 4, and its category in 5 to 7.
function readBankTransactionCode(node: Node) {
  let code = {
    domain: optional(node, 'Domn', (node) => ({
      code: required(node, 'Cd', text),
      family: required(node, 'Fmly', (node) => ({
        code: required(node, 'Cd', text),
        sub_family: required(node, 'SubFmlyCd', text),
      })),
    })),
    proprietary: optional(node, 'Prtry', (node) => ({
      code: required(node, 'Cd', text),
      issuer: optional(node, 'Issr', text),
    })),
  }

  // Either one of them is present, or both
  if (!code.domain && !code.proprietary)
    throw elementError(`Expected a Domn or a Prtry`, path(node))
  return code
}

function readBatch(node: Node) {
  return {
    message_id: optional(node, 'MsgId', text),
    payment_information_id: optional(node, 'PmtInfId', text),
    number_of_transactions: optional(node, 'NbOfTxs', number),
    total_amount: optional(node, 'TtlAmt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
  }
}

// EntryTransaction2 and later
function readTransactionDetails(node: Node) {
  return {
    references: optional(node, 'Refs', (node) => ({
      message_id: optional(node, 'MsgId', text),
      account_servicer_reference: optional(node, 'AcctSvcrRef', text),
      payment_information_id: optional(node, 'PmtInfId', text),
      instruction_id: optional(node, 'InstrId', text),
      end_to_end_id: optional(node, 'EndToEndId', text),
      // Version 07 and later
      uetr: optional(node, 'UETR', text),
      transaction_id: optional(node, 'TxId', text),
      mandate_id: optional(node, 'MndtId', text),
      cheque_number: optional(node, 'ChqNb', text),
      clearing_system_reference: optional(node, 'ClrSysRef', text),
      account_owner_transaction_id: optional(node, 'AcctOwnrTxId', text),
      account_servicer_transaction_id: optional(node, 'AcctSvcrTxId', text),
      market_infrastructure_transaction_id: optional(node, 'MktInfrstrctrTxId', text),
      processing_id: optional(node, 'PrcgId', text),
      // Once up to version 07, any number of times from version 08 on
      proprietary: all(node, 'Prtry', (node) => ({
        type: required(node, 'Tp', text),
        reference: required(node, 'Ref', text),
      })),
    })),
    // Version 03 and later
    amount: optional(node, 'Amt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
    amount_details: optional(node, 'AmtDtls', readAmountDetails),
    bank_transaction_code: optional(node, 'BkTxCd', readBankTransactionCode),
    charges: readCharges(node),
    interest: readInterest(node),
    related_parties: optional(node, 'RltdPties', (node) => ({
      initiating_party: optional(node, 'InitgPty', readParty),
      debtor: optional(node, 'Dbtr', readParty),
      debtor_account: optional(node, 'DbtrAcct', readAccount),
      ultimate_debtor: optional(node, 'UltmtDbtr', readParty),
      creditor: optional(node, 'Cdtr', readParty),
      creditor_account: optional(node, 'CdtrAcct', readAccount),
      ultimate_creditor: optional(node, 'UltmtCdtr', readParty),
      trading_party: optional(node, 'TradgPty', readParty),
    })),
    related_agents: optional(node, 'RltdAgts', (node) => ({
      instructing_agent: optional(node, 'InstgAgt', readFinancialInstitution),
      instructed_agent: optional(node, 'InstdAgt', readFinancialInstitution),
      debtor_agent: optional(node, 'DbtrAgt', readFinancialInstitution),
      creditor_agent: optional(node, 'CdtrAgt', readFinancialInstitution),
      intermediary_agent_1: optional(node, 'IntrmyAgt1', readFinancialInstitution),
      intermediary_agent_2: optional(node, 'IntrmyAgt2', readFinancialInstitution),
      intermediary_agent_3: optional(node, 'IntrmyAgt3', readFinancialInstitution),
      receiving_agent: optional(node, 'RcvgAgt', readFinancialInstitution),
      delivering_agent: optional(node, 'DlvrgAgt', readFinancialInstitution),
      issuing_agent: optional(node, 'IssgAgt', readFinancialInstitution),
      settlement_place: optional(node, 'SttlmPlc', readFinancialInstitution),
    })),
    local_instrument: optional(node, 'LclInstrm', code),
    purpose: optional(node, 'Purp', code),
    remittance_information: optional(node, 'RmtInf', (node) => ({
      unstructured: all(node, 'Ustrd', text),
      structured: all(node, 'Strd', readStructuredRemittance),
    })),
    related_remittance_information: all(node, 'RltdRmtInf', readRemittanceLocation),
    related_dates: optional(node, 'RltdDts', (node) => ({
      acceptance: optional(node, 'AccptncDtTm', dateTime),
      trade_activity_contractual_settlement: optional(node, 'TradActvtyCtrctlSttlmDt', date),
      trade: optional(node, 'TradDt', date),
      interbank_settlement: optional(node, 'IntrBkSttlmDt', date),
      start: optional(node, 'StartDt', date),
      end: optional(node, 'EndDt', date),
      transaction: optional(node, 'TxDtTm', dateTime),
    })),
    tax: optional(node, 'Tax', readTax),
    return_information: optional(node, 'RtrInf', (node) => ({
      original_bank_transaction_code: optional(node, 'OrgnlBkTxCd', readBankTransactionCode),
      originator: optional(node, 'Orgtr', readPartyIdentification),
      reason: optional(node, 'Rsn', code),
      additional_information: all(node, 'AddtlInf', text),
    })),
    // Version 08 and later
    cash_deposits: all(node, 'CshDpst', (node) => ({
      note_denomination: required(node, 'NoteDnmtn', amount),
      number_of_notes: required(node, 'NbOfNotes', digits),
      amount: required(node, 'Amt', amount),
    })),
    // Version 03 and later
    card_transaction: optional(node, 'CardTx', readCardTransaction),
    additional_information: optional(node, 'AddtlTxInf', text),
    // Version 08 and later
    supplementary_data: all(node, 'SplmtryData', readSupplementaryData),
    unread: unread(node),
  }
}

// StructuredRemittanceInformation7 and later
//
// Febelfin: the Belgian structured communication is the creditor reference with the issuer `BBA`,
// and an ISO 11649 creditor reference (`RF…`) has the issuer `ISO`.
function readStructuredRemittance(node: Node) {
  return {
    referred_documents: all(node, 'RfrdDocInf', (node) => ({
      type: optional(node, 'Tp', (node) => ({
        code: required(node, 'CdOrPrtry', code),
        issuer: optional(node, 'Issr', text),
      })),
      number: optional(node, 'Nb', text),
      related_date: optional(node, 'RltdDt', date),
    })),
    creditor_reference: optional(node, 'CdtrRefInf', (node) => ({
      type: optional(node, 'Tp', (node) => ({
        // SCOR, … in DocumentType3Code
        code: required(node, 'CdOrPrtry', code),
        issuer: optional(node, 'Issr', text),
      })),
      reference: optional(node, 'Ref', text),
    })),
    invoicer: optional(node, 'Invcr', readPartyIdentification),
    invoicee: optional(node, 'Invcee', readPartyIdentification),
    additional_information: all(node, 'AddtlRmtInf', text),
  }
}

// AmountAndCurrencyExchange3
function readAmountDetails(node: Node) {
  let exchange = (node: Node) => ({
    source_currency: required(node, 'SrcCcy', currency),
    target_currency: optional(node, 'TrgtCcy', currency),
    unit_currency: optional(node, 'UnitCcy', currency),
    exchange_rate: required(node, 'XchgRate', rate),
    contract_id: optional(node, 'CtrctId', text),
    quotation_date: optional(node, 'QtnDt', dateTime),
  })
  let details = (node: Node) => ({
    amount: required(node, 'Amt', amount),
    currency_exchange: optional(node, 'CcyXchg', exchange),
  })

  return {
    instructed: optional(node, 'InstdAmt', details),
    transaction: optional(node, 'TxAmt', details),
    counter_value: optional(node, 'CntrValAmt', details),
    announced_posting: optional(node, 'AnncdPstngAmt', details),
    proprietary: all(node, 'PrtryAmt', (node) => ({
      type: required(node, 'Tp', text),
      amount: required(node, 'Amt', amount),
      currency_exchange: optional(node, 'CcyXchg', exchange),
    })),
  }
}

// Up to version 07 every Chrgs is a charge, from version 08 on a Chrgs has a total and a record
// for each charge.
function readCharges(node: Node) {
  // Only a charge up to version 07 has its own total
  let record = (node: Node) => ({
    total: optional(node, 'TtlChrgsAndTaxAmt', amount),
    amount: required(node, 'Amt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
    included: optional(node, 'ChrgInclInd', boolean),
    // ChargeType2Choice and later
    type: optional(node, 'Tp', (node) => {
      let value = optional(node, 'Cd', text)
      let proprietary = optional(node, 'Prtry', (node) => ({
        type: 'proprietary' as const,
        id: required(node, 'Id', text),
        issuer: optional(node, 'Issr', text),
      }))
      if (value !== null && proprietary === null) return { type: 'code' as const, value }
      if (proprietary !== null && value === null) return proprietary
      throw elementError(`Expected either a Cd or a Prtry`, path(node))
    }),
    rate: optional(node, 'Rate', rate),
    bearer: optional(node, 'Br', (node) => oneOf(node, ['DEBT', 'CRED', 'SHAR', 'SLEV'] as const)),
    agent:
      optional(node, 'Agt', readFinancialInstitution) ??
      optional(node, 'Pty', readFinancialInstitution),
    tax: optional(node, 'Tax', (node) => ({
      id: optional(node, 'Id', text),
      rate: optional(node, 'Rate', rate),
      amount: optional(node, 'Amt', amount),
    })),
  })

  let charges = all(node, 'Chrgs', (node) => node)
  if (charges.length === 0) return null

  if (charges.some((charges) => child(charges, 'Amt') === -1)) {
    if (charges.length > 1) throw elementError(`Expected one Chrgs`, path(node))
    return {
      total: optional(charges[0], 'TtlChrgsAndTaxAmt', amount),
      records: all(charges[0], 'Rcrd', record),
    }
  }

  return { total: null, records: charges.map(record) }
}

// Up to version 07 every Intrst is an interest, from version 08 on an Intrst has a total and a
// record for each interest.
function readInterest(node: Node) {
  let record = (node: Node) => ({
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    type: optional(node, 'Tp', code),
    // RateType4Choice
    rates: all(node, 'Rate', (node) =>
      required(node, 'Tp', (node) => {
        let percentage = optional(node, 'Pctg', rate)
        let other = optional(node, 'Othr', text)
        if (percentage !== null && other === null) {
          return { type: 'percentage' as const, value: percentage }
        }
        if (other !== null && percentage === null) return { type: 'other' as const, value: other }
        throw elementError(`Expected either a Pctg or an Othr`, path(node))
      })
    ),
    period: optional(node, 'FrToDt', readPeriod),
    reason: optional(node, 'Rsn', text),
  })

  let interest = all(node, 'Intrst', (node) => node)
  if (interest.length === 0) return null

  if (interest.some((interest) => child(interest, 'Amt') === -1)) {
    if (interest.length > 1) throw elementError(`Expected one Intrst`, path(node))
    return {
      total: optional(interest[0], 'TtlIntrstAndTaxAmt', amount),
      records: all(interest[0], 'Rcrd', record),
    }
  }

  return { total: null, records: interest.map(record) }
}

// TaxInformation3 and later
function readTax(node: Node) {
  return {
    // AdmstnZn up to version 07, AdmstnZone from version 08 on
    administration_zone: optional(node, 'AdmstnZn', text) ?? optional(node, 'AdmstnZone', text),
    reference_number: optional(node, 'RefNb', text),
    method: optional(node, 'Mtd', text),
    total_taxable_base: optional(node, 'TtlTaxblBaseAmt', amount),
    total: optional(node, 'TtlTaxAmt', amount),
    date: optional(node, 'Dt', date),
    sequence_number: optional(node, 'SeqNb', digits),
    records: all(node, 'Rcrd', (node) => ({
      type: optional(node, 'Tp', text),
      category: optional(node, 'Ctgy', text),
      category_details: optional(node, 'CtgyDtls', text),
      debtor_status: optional(node, 'DbtrSts', text),
      certificate_id: optional(node, 'CertId', text),
      forms_code: optional(node, 'FrmsCd', text),
      amount: optional(node, 'TaxAmt', (node) => ({
        rate: optional(node, 'Rate', rate),
        taxable_base: optional(node, 'TaxblBaseAmt', amount),
        total: optional(node, 'TtlAmt', amount),
      })),
      additional_information: optional(node, 'AddtlInf', text),
    })),
  }
}

// CashBalanceAvailability2 up to version 07, CashAvailability1 from version 08 on
function readAvailability(node: Node) {
  return {
    date: required(node, 'Dt', (node) => {
      let days = optional(node, 'NbOfDays', signedDigits)
      let actual = optional(node, 'ActlDt', date)
      if (days !== null && actual === null) return { type: 'days' as const, days }
      if (actual !== null && days === null) return { type: 'date' as const, date: actual }
      throw elementError(`Expected either a NbOfDays or an ActlDt`, path(node))
    }),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
  }
}

// RemittanceLocation2 up to version 07, with one location in its own elements, and
// RemittanceLocation7 from version 08 on, with any number of RmtLctnDtls
function readRemittanceLocation(node: Node) {
  let method = (node: Node) =>
    oneOf(node, ['FAXI', 'EDIC', 'URID', 'EMAL', 'POST', 'SMSM'] as const)
  let postal = (node: Node) => ({
    name: required(node, 'Nm', text),
    address: required(node, 'Adr', readPostalAddress),
  })

  let locations: {
    method: ReturnType<typeof method> | null
    electronic_address: string | null
    postal_address: ReturnType<typeof postal> | null
  }[] = all(node, 'RmtLctnDtls', (node) => ({
    method: required(node, 'Mtd', method),
    electronic_address: optional(node, 'ElctrncAdr', text),
    postal_address: optional(node, 'PstlAdr', postal),
  }))

  let location = {
    method: optional(node, 'RmtLctnMtd', method),
    electronic_address: optional(node, 'RmtLctnElctrncAdr', text),
    postal_address: optional(node, 'RmtLctnPstlAdr', postal),
  }
  if (location.method || location.electronic_address || location.postal_address) {
    locations.push(location)
  }

  return { id: optional(node, 'RmtId', text), locations }
}

// SupplementaryData1: its envelope may hold anything, so it stays an element
function readSupplementaryData(node: Node) {
  let envelope = required(node, 'Envlp', (node) => node)
  flags[envelope] |= KEPT
  return { place_and_name: optional(node, 'PlcAndNm', text), envelope: toElement(tape, envelope) }
}

// CardEntry1 and later, in an entry
function readCardEntry(node: Node) {
  return {
    card: optional(node, 'Card', readPaymentCard),
    point_of_interaction: optional(node, 'POI', readPointOfInteraction),
    aggregated_entry: optional(node, 'AggtdNtry', readCardAggregated),
    // Version 04 and later
    prepaid_account: optional(node, 'PrePdAcct', readAccount),
  }
}

// CardTransaction1 and later, in the transaction details
function readCardTransaction(node: Node) {
  return {
    card: optional(node, 'Card', readPaymentCard),
    point_of_interaction: optional(node, 'POI', readPointOfInteraction),
    transaction: optional(node, 'Tx', (node) => {
      let aggregated = optional(node, 'Aggtd', readCardAggregated)
      let individual = optional(node, 'Indv', (node) => ({
        type: 'individual' as const,
        additional_service: optional(node, 'AddtlSvc', text),
        transaction_category: optional(node, 'TxCtgy', text),
        sale_reconciliation_id: optional(node, 'SaleRcncltnId', text),
        sale_reference_number: optional(node, 'SaleRefNb', text),
        re_presentment_reason: optional(node, 'RePresntmntRsn', text),
        sequence_number: optional(node, 'SeqNb', text),
        transaction_id: optional(node, 'TxId', (node) => ({
          date_time: required(node, 'TxDtTm', dateTime),
          reference: required(node, 'TxRef', text),
        })),
        validation_date: optional(node, 'VldtnDt', date),
        validation_sequence_number: optional(node, 'VldtnSeqNb', text),
      }))
      if (aggregated && !individual) return aggregated
      if (individual && !aggregated) return individual
      throw elementError(`Expected either an Aggtd or an Indv`, path(node))
    }),
    // Version 04 and later
    prepaid_account: optional(node, 'PrePdAcct', readAccount),
  }
}

// PaymentCard4 and earlier. The track data and the security code stay unread.
function readPaymentCard(node: Node) {
  return {
    plain: optional(node, 'PlainCardData', (node) => ({
      pan: required(node, 'PAN', digits),
      sequence_number: optional(node, 'CardSeqNb', digits),
      effective: optional(node, 'FctvDt', yearMonth),
      expiry: required(node, 'XpryDt', yearMonth),
      service_code: optional(node, 'SvcCd', digits),
    })),
    country: optional(node, 'CardCtryCd', digits),
    brand: optional(node, 'CardBrnd', (node) => ({
      id: required(node, 'Id', text),
      scheme: optional(node, 'SchmeNm', text),
      issuer: optional(node, 'Issr', text),
    })),
    additional_data: optional(node, 'AddtlCardData', text),
  }
}

// PointOfInteraction1. Its capabilities and components stay unread.
function readPointOfInteraction(node: Node) {
  return {
    id: required(node, 'Id', (node) => ({
      id: required(node, 'Id', text),
      type: optional(node, 'Tp', text),
      issuer: optional(node, 'Issr', text),
      short_name: optional(node, 'ShrtNm', text),
    })),
    system_name: optional(node, 'SysNm', text),
    group_id: optional(node, 'GrpId', text),
  }
}

// CardAggregated1 and later
function readCardAggregated(node: Node) {
  return {
    type: 'aggregated' as const,
    additional_service: optional(node, 'AddtlSvc', text),
    transaction_category: optional(node, 'TxCtgy', text),
    sale_reconciliation_id: optional(node, 'SaleRcncltnId', text),
    sequence_number_range: optional(node, 'SeqNbRg', (node) => ({
      first: optional(node, 'FrstTx', text),
      last: optional(node, 'LastTx', text),
    })),
    // DateOrDateTimePeriod1Choice
    transaction_dates: optional(node, 'TxDtRg', (node) => {
      let dates = optional(node, 'Dt', (node) => ({
        type: 'date' as const,
        from: required(node, 'FrDt', date),
        to: required(node, 'ToDt', date),
      }))
      let times = optional(node, 'DtTm', (node) => ({
        type: 'date_time' as const,
        from: required(node, 'FrDtTm', dateTime),
        to: required(node, 'ToDtTm', dateTime),
      }))
      if (dates && !times) return dates
      if (times && !dates) return times
      throw elementError(`Expected either a Dt or a DtTm`, path(node))
    }),
  }
}

// Reading elements

// The tape of the file `parse` reads
const EMPTY = readXml('<Document/>')
let tape: Tape = EMPTY

// Per element, whether a reader looked at it, and whether the result keeps it whole: those of a
// record with its own `unread`, and supplementary data. Anything else ends up in the `unread` of its
// record, so an element no reader knows isn't lost.
let flags = new Uint8Array(0)
const VISITED = 1
const KEPT = 2

// Per element, its position among the elements of its name when a reader read all of them, `0`
// when a reader read the only one. Its path has it, such as `Ntry[14]`.
let positions = new Uint32Array(0)

// The path of an element for errors, such as `Expected an amount, got "12,50" in
// Document/BkToCstmrStmt/Stmt[1]/Ntry[14]/Amt`. Only an error or an unread element needs it, so
// it's worked out from the parents then.
function path(node: Node): string {
  let parent = tape.parent[node]
  if (parent === -1) return localName(tape, node)
  let position = positions[node]
  return `${path(parent)}/${localName(tape, node)}${position === 0 ? '' : `[${position}]`}`
}

function child(node: Node, name: string): Node {
  let found = -1
  for (let child = tape.firstChild[node]; child !== -1; child = tape.nextSibling[child]) {
    if (localName(tape, child) !== name) continue
    if (found !== -1) throw elementError(`Expected one ${name}`, path(node))
    found = child
  }
  if (found !== -1) {
    flags[found] |= VISITED
    positions[found] = 0
  }
  return found
}

function optional<T>(node: Node, name: string, read: (node: Node) => T): T | null {
  let found = child(node, name)
  return found === -1 ? null : read(found)
}

function required<T>(node: Node, name: string, read: (node: Node) => T): T {
  let found = child(node, name)
  if (found === -1) throw elementError(`Expected ${name}`, path(node))
  return read(found)
}

function all<T>(node: Node, name: string, read: (node: Node) => T): T[] {
  let result: T[] = []
  for (let child = tape.firstChild[node]; child !== -1; child = tape.nextSibling[child]) {
    if (localName(tape, child) !== name) continue
    flags[child] |= VISITED
    positions[child] = result.length + 1
    result.push(read(child))
  }
  return result
}

// The elements in a record that no reader looked at, without those of the records inside it. Call
// it after reading the record.
function unread(record: Node) {
  let result: Unread[] = []

  // Unread elements are rare, so the children of an element are only numbered once one of them is
  // unread, and then once for all of them
  let numbered = new Map<Node, Map<Node, string>>()
  let pathTo = (element: Node) => {
    let names: string[] = []
    for (let child = element; child !== record; child = tape.parent[child]) {
      let parent = tape.parent[child]
      let children = numbered.get(parent)
      if (children === undefined) {
        children = numberChildren(parent)
        numbered.set(parent, children)
      }
      names.push(children.get(child)!)
    }
    return `${path(record)}/${names.reverse().join('/')}`
  }

  let walk = (element: Node) => {
    for (let child = tape.firstChild[element]; child !== -1; child = tape.nextSibling[child]) {
      if (flags[child] & KEPT) continue
      // A reader read all of an element without children
      if (flags[child] & VISITED && tape.firstChild[child] === -1) continue

      if (flags[child] & VISITED) walk(child)
      else result.push({ path: pathTo(child), element: toElement(tape, child) })
    }
  }

  walk(record)
  flags[record] |= KEPT
  return result
}

// The name of each child as a path has it, with its position among the elements of the same name
// when there are several, e.g. `Bal[2]`. The names are counted once per element, so a file with
// thousands of unknown elements side by side doesn't count them again for each one.
function numberChildren(element: Node) {
  let counts = new Map<string, number>()
  for (let child = tape.firstChild[element]; child !== -1; child = tape.nextSibling[child]) {
    let name = localName(tape, child)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  let positions = new Map<string, number>()
  let names = new Map<Node, string>()
  for (let child = tape.firstChild[element]; child !== -1; child = tape.nextSibling[child]) {
    let name = localName(tape, child)
    let position = (positions.get(name) ?? 0) + 1
    positions.set(name, position)
    names.set(child, counts.get(name)! > 1 ? `${name}[${position}]` : name)
  }
  return names
}

// Reading values

// Max35Text, Max140Text, … have a minimum length of 1
function text(node: Node) {
  let first = tape.firstChild[node]
  if (first !== -1) throw elementError(`Expected text, got <${localName(tape, first)}>`, path(node))
  let value = tape.textAtEnd[node]
  if (value.trim() === '') throw elementError(`Expected text`, path(node))
  return value
}

// The values of these types collapse their white space in XML Schema, so surrounding white space
// doesn't count
function value(node: Node) {
  return text(node).trim()
}

function oneOf<const T extends string>(node: Node, values: readonly T[]): T {
  let found = value(node)
  if (!values.includes(found as T)) {
    throw elementError(`Expected one of ${values.join(', ')}, got ${quote(found)}`, path(node))
  }
  return found as T
}

function creditDebit(node: Node): CreditDebit {
  return oneOf(node, ['CRDT', 'DBIT'] as const)
}

// A choice of `Cd` and `Prtry`, e.g. BalanceType5Choice or Purpose2Choice
function code(node: Node): Code {
  let value = optional(node, 'Cd', text)
  let proprietary = optional(node, 'Prtry', text)
  if (value !== null && proprietary === null) return { type: 'code', value }
  if (proprietary !== null && value === null) return { type: 'proprietary', value: proprietary }
  throw elementError(`Expected either a Cd or a Prtry`, path(node))
}

// Max5NumericText, Max15NumericText and Number, which has no fraction digits
function digits(node: Node) {
  let found = value(node)
  if (!isDigits(found, 0, found.length)) {
    throw elementError(`Expected a number, got ${quote(found)}`, path(node))
  }
  return found
}

// Max15NumericText as a number. More digits would make a number that's rounded or `Infinity`.
function number(node: Node) {
  let found = digits(node)
  if (found.length > 15) {
    throw elementError(`Expected at most 15 digits, got ${quote(found)}`, path(node))
  }
  return Number(found)
}

// Max15PlusSignedNumericText: an optional `+` and at most 15 digits
function signedDigits(node: Node) {
  let found = value(node)
  let start = found.charCodeAt(0) === PLUS ? 1 : 0
  if (!isDigits(found, start, found.length) || found.length - start > 15) {
    throw elementError(`Expected a number of days, got ${quote(found)}`, path(node))
  }
  return Number(found.slice(start))
}

// ISOYearMonth: an `xs:gYearMonth`, `YYYY-MM`
function yearMonth(node: Node) {
  let found = value(node)
  if (
    found.length !== 7 ||
    !isDigits(found, 0, 4) ||
    found.charCodeAt(4) !== DASH ||
    !isNumber(found, 5, 2, 12) ||
    found.slice(5) === '00'
  ) {
    throw elementError(`Expected a year and month, got ${quote(found)}`, path(node))
  }
  return found
}

// YesNoIndicator and TrueFalseIndicator, both an `xs:boolean`
function boolean(node: Node) {
  let found = value(node)
  if (found === 'true' || found === '1') return true
  if (found === 'false' || found === '0') return false
  throw elementError(`Expected true or false, got ${quote(found)}`, path(node))
}

// CountryCode: [A-Z]{2,2}
function country(node: Node) {
  let found = value(node)
  if (!isUppercase(found, 2)) {
    throw elementError(`Expected a country code, got ${quote(found)}`, path(node))
  }
  return found
}

// ActiveOrHistoricCurrencyCode: [A-Z]{3,3}
function currency(node: Node) {
  let found = value(node)
  if (!isUppercase(found, 3)) {
    throw elementError(`Expected a currency code, got ${quote(found)}`, path(node))
  }
  return found
}

// ActiveOrHistoricCurrencyAndAmount: a decimal of at most 18 digits, 5 of them after the decimal
// point, and at least 0, with the currency in its `Ccy` attribute. A rule requires the decimals of
// the currency in ISO 4217, and no currency has more than 3.
function amount(node: Node): Amount {
  let value = decimalAmount(node)
  let code = tape.attributes.get(node)?.Ccy
  if (code === undefined) throw elementError(`Expected a Ccy attribute`, path(node))
  if (!isUppercase(code, 3)) {
    throw elementError(`Expected a currency code, got ${quote(code)}`, path(node))
  }
  return { value, currency: code }
}

// DecimalNumber and the amounts, as whole thousandths. Amounts aren't negative, so only a `+` is
// allowed.
function decimalAmount(node: Node) {
  let found = value(node)
  if (found.charCodeAt(0) === DASH) {
    throw elementError(`Expected an amount, got ${quote(found)}`, path(node))
  }
  return signedDecimalAmount(node)
}

// A DecimalNumber that may be negative, as whole thousandths
function signedDecimalAmount(node: Node) {
  let found = value(node)
  let parsed = decimal(found)
  if (parsed === null) {
    throw elementError(`Expected an amount, got ${quote(found)}`, path(node))
  }

  let thousandths = 0
  for (let i = parsed.integers; i < parsed.point; i++) {
    thousandths = thousandths * 10 + (found.charCodeAt(i) - ZERO)
  }
  for (let i = parsed.point + 1; i < parsed.point + 4; i++) {
    let digit = i < found.length ? found.charCodeAt(i) - ZERO : 0
    thousandths = thousandths * 10 + digit
  }
  for (let i = parsed.point + 4; i < found.length; i++) {
    if (found.charCodeAt(i) !== ZERO) {
      throw elementError(
        `Expected an amount with at most 3 decimals, got ${quote(found)}`,
        path(node)
      )
    }
  }

  if (!Number.isSafeInteger(thousandths)) {
    throw elementError(`Expected a smaller amount, got ${quote(found)}`, path(node))
  }
  // Not `-thousandths`, which is `-0` for an amount of zero
  return parsed.negative ? 0 - thousandths : thousandths
}

// PercentageRate and BaseOneRate are rates, not money, so they stay regular numbers
function rate(node: Node) {
  let found = value(node)
  let rate = Number(found)
  // Hundreds of digits make a rate that's `Infinity`
  if (decimal(found) === null || !Number.isFinite(rate)) {
    throw elementError(`Expected a rate, got ${quote(found)}`, path(node))
  }
  // Not `-0` for a rate of `-0`
  return rate === 0 ? 0 : rate
}

// ISODate: an `xs:date`, `YYYY-MM-DD`. A time zone after it doesn't change the calendar date, so
// it's left out.
function date(node: Node) {
  let found = value(node)
  if (!isDate(found) || !isTimeZone(found, 10)) {
    throw elementError(`Expected a date, got ${quote(found)}`, path(node))
  }
  return found.slice(0, 10)
}

// ISODateTime: an `xs:dateTime`, `YYYY-MM-DDThh:mm:ss`, with an optional fraction of a second and
// an optional time zone. It stays as written, without a time zone when the file doesn't have one.
function dateTime(node: Node) {
  let found = value(node)

  // The fraction of a second: `.` and at least one digit
  let end = 19
  if (found.charCodeAt(end) === DOT) {
    end += 1
    while (isDigit(found.charCodeAt(end))) end += 1
  }

  if (
    !isDate(found) ||
    found.charCodeAt(10) !== UPPER_T ||
    !isNumber(found, 11, 2, 23) ||
    found.charCodeAt(13) !== COLON ||
    !isNumber(found, 14, 2, 59) ||
    found.charCodeAt(16) !== COLON ||
    !isNumber(found, 17, 2, 59) ||
    end === 20 ||
    !isTimeZone(found, end)
  ) {
    throw elementError(`Expected a date and time, got ${quote(found)}`, path(node))
  }
  return found
}

// Scanning values

const TAB = 0x09
const LINE_BREAK = 0x0a
const CARRIAGE_RETURN = 0x0d
const SPACE = 0x20
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27
const PLUS = 0x2b
const DASH = 0x2d
const DOT = 0x2e
const SLASH = 0x2f
const ZERO = 0x30
const NINE = 0x39
const COLON = 0x3a
const LESS_THAN = 0x3c
const GREATER_THAN = 0x3e
const QUESTION_MARK = 0x3f
const UPPER_A = 0x41
const UPPER_T = 0x54
const UPPER_Z = 0x5a
const BYTE_ORDER_MARK = 0xfeff

function isDigit(code: number) {
  return code >= ZERO && code <= NINE
}

function isDigits(value: string, start: number, end: number) {
  if (end <= start) return false
  for (let i = start; i < end; i++) if (!isDigit(value.charCodeAt(i))) return false
  return true
}

function isUppercase(value: string, length: number) {
  if (value.length !== length) return false
  for (let i = 0; i < length; i++) {
    let code = value.charCodeAt(i)
    if (code < UPPER_A || code > UPPER_Z) return false
  }
  return true
}

// `length` digits at `start`, of at most `max`
function isNumber(value: string, start: number, length: number, max: number) {
  return isDigits(value, start, start + length) && Number(value.slice(start, start + length)) <= max
}

// `xs:decimal`: an optional sign, then digits with an optional decimal point, with at least one
// digit, e.g. `12`, `12.`, `12.50` or `.5`. Returns where the digits start and where the decimal
// point is, or would be.
function decimal(value: string) {
  let sign = value.charCodeAt(0)
  let integers = sign === PLUS || sign === DASH ? 1 : 0
  let point = integers
  while (isDigit(value.charCodeAt(point))) point += 1

  let end = point
  if (value.charCodeAt(point) === DOT) {
    end += 1
    while (isDigit(value.charCodeAt(end))) end += 1
  }

  // At least one digit, before or after the decimal point
  let count = end - integers - (end > point ? 1 : 0)
  if (end !== value.length || count === 0) return null
  return { negative: sign === DASH, integers, point }
}

// `YYYY-MM-DD` at the start, a date that exists
function isDate(value: string) {
  if (
    !isDigits(value, 0, 4) ||
    value.charCodeAt(4) !== DASH ||
    !isDigits(value, 5, 7) ||
    value.charCodeAt(7) !== DASH ||
    !isDigits(value, 8, 10)
  ) {
    return false
  }

  try {
    isoDate(Number(value.slice(0, 4)), Number(value.slice(5, 7)), Number(value.slice(8, 10)))
    return true
  } catch {
    return false
  }
}

// Nothing, `Z`, or `+hh:mm` or `-hh:mm` up to 14:00, from `start` to the end
function isTimeZone(value: string, start: number) {
  if (start === value.length) return true
  if (value.charCodeAt(start) === UPPER_Z) return start + 1 === value.length

  let sign = value.charCodeAt(start)
  return (
    (sign === PLUS || sign === DASH) &&
    start + 6 === value.length &&
    isNumber(value, start + 1, 2, 14) &&
    value.charCodeAt(start + 3) === COLON &&
    isNumber(value, start + 4, 2, value.startsWith('14', start + 1) ? 0 : 59)
  )
}

// DateAndDateTimeChoice
function dateOrDateTime(node: Node) {
  let day = optional(node, 'Dt', date)
  let time = optional(node, 'DtTm', dateTime)
  if (day !== null && time === null) return { type: 'date' as const, date: day }
  if (time !== null && day === null) return { type: 'date_time' as const, date_time: time }
  throw elementError(`Expected either a Dt or a DtTm`, path(node))
}

function formatAmount(thousandths: number) {
  let sign = thousandths < 0 ? '-' : ''
  let absolute = Math.abs(thousandths)
  return `${sign}${Math.trunc(absolute / 1000)}.${`${absolute % 1000}`.padStart(3, '0')}`
}

export { toStatements } from './statements.ts'
// So an app can tell a broken file from a bug with `instanceof`, without depending on core itself
export { ParseError, type Location } from '@robinmalfait/bank-statement-core'
