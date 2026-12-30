import { readFileSync } from 'fs'
import { bench, do_not_optimize, run } from 'mitata'
import { parse } from './index.ts'

let febelfin = readFileSync(new URL('./samples/febelfin.xml', import.meta.url), 'utf8')

// Roughly a year of statements for a busy account: the entries of the Febelfin sample 250 times,
// about 2500 entries
let first = febelfin.indexOf('<Ntry>')
let last = febelfin.lastIndexOf('</Ntry>') + '</Ntry>'.length
let entries = febelfin.slice(first, last)

// Without the summary, which only adds up the entries of the sample
let summaryStart = febelfin.indexOf('<TxsSummry>')
let summaryEnd = febelfin.indexOf('</TxsSummry>') + '</TxsSummry>'.length
let large =
  febelfin.slice(0, summaryStart) +
  febelfin.slice(summaryEnd, first) +
  entries.repeat(250) +
  febelfin.slice(last)

for (let [name, contents] of Object.entries({ febelfin, large })) {
  let megabytes = (contents.length / 1024 / 1024).toFixed(2)

  bench(`${name} (${megabytes} MB): parse`, () => do_not_optimize(parse(contents)))
}

await run()
