import { readFileSync } from 'fs'
import { bench, do_not_optimize, run, summary } from 'mitata'
import { parseWithSaxes } from './reference-parser.ts'
import { parse } from './xml.ts'

// CAMT statements are what the reader reads most
let febelfin = readFileSync(new URL('../../camt/src/samples/febelfin.xml', import.meta.url), 'utf8')

// Roughly a year of statements for a busy account: the entries of the Febelfin sample 250 times,
// about 2500 entries
let first = febelfin.indexOf('<Ntry>')
let last = febelfin.lastIndexOf('</Ntry>') + '</Ntry>'.length
let large =
  febelfin.slice(0, first) + febelfin.slice(first, last).repeat(250) + febelfin.slice(last)

for (let [name, contents] of Object.entries({ febelfin, large })) {
  let megabytes = (contents.length / 1024 / 1024).toFixed(2)

  summary(() => {
    bench(`${name} (${megabytes} MB): XML reader`, () => do_not_optimize(parse(contents)))
    bench(`${name} (${megabytes} MB): saxes`, () => do_not_optimize(parseWithSaxes(contents)))
  })
}

await run()
