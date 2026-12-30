import { bench, do_not_optimize, run } from 'mitata'
import { read } from './read.ts'
import { writeXlsx, type Cell } from './testing.ts'
import { readXlsx } from './xlsx.ts'
import { readZip } from './zip.ts'

let text = (value: string): Cell => ({ t: 's', value })

// Roughly a year of statements for a busy account, in the layout of Argenta's export: 3000 rows
let rows: Cell[][] = [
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
  ].map(text),
]
for (let i = 0; i < 3000; i++) {
  let day: Cell = { value: `${46022 + Math.floor(i / 9)}`, s: 2 }
  rows.push([
    text('BE62 5100 0754 7061'),
    day,
    day,
    text(`REF${i}`),
    text(i % 3 === 0 ? 'Betaling Bancontact' : 'SEPA-domiciliëring'),
    { value: `${i % 7 === 0 ? '' : '-'}${(i % 500) + 0.25}`, s: 1 },
    text('EUR'),
    day,
    i % 4 === 0 ? null : text('BE68 5390 0754 7034'),
    text(`Winkel ${i % 40}`),
    text(`Mededeling ${i}`),
  ])
}
let year = writeXlsx({
  sheets: [{ name: 'Verrichtingen', rows }],
  formats: [{ id: 164, code: 'dd\\-mm\\-yyyy' }],
  styles: [0, 4, 164],
})
let megabytes = (year.length / 1024 / 1024).toFixed(2)

bench(`a year of Argenta (${megabytes} MB): unzip`, () => {
  let zip = readZip(year)
  for (let name of zip.names) do_not_optimize(zip.read(name))
})
bench(`a year of Argenta (${megabytes} MB): readXlsx`, () =>
  do_not_optimize(readXlsx(readZip(year)))
)
bench(`a year of Argenta (${megabytes} MB): read`, () => do_not_optimize(read(year)))

await run()
