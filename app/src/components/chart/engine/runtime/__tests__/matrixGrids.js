// app/src/components/chart/engine/runtime/__tests__/matrixGrids.js
//
// The TradingView readings of `matrix.*` (engine 132), and a run of a script over the same bars. Every expected
// value in the two rails that use this comes from a reading; none is typed by hand.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { runOurSide } from '../../__tests__/vendorHarness/ourSide.js'

export const reading = (id) => JSON.parse(fs.readFileSync(
  path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/${id}.json`), 'utf8'))
export const GRID = [1, 2, 3].map((n) => reading(`grid-check-${n}-rddt-1d-2026-12-22`))
export const FOR_IN = reading('vw-w6-forin-matrix-rddt-1d-2026-11-16')

const plain = (title) => title.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
export const titlesOf = (cap) => cap.study.plots.map((p) => plain(p.title))
/** TradingView's column of the plot whose title starts with `code` (`B09`). */
export const readingOf = (cap, code) => {
  const k = titlesOf(cap).findIndex((t) => t.startsWith(code))
  if (k < 0) throw new Error(`no plot ${code} in ${cap.id}`)
  return cap.plotValues.rows.map((row) => row[k + 1])
}
/** Our columns of `source` (the reading's own script when left out) over the reading's bars, by title. */
export const columns = (cap, source = cap.source.text) => {
  const ours = runOurSide({ ...cap, source: { ...cap.source, text: source } })
  if (!ours.ok) throw new Error(ours.refusal)
  return new Map(ours.plots.map((p) => [plain(p.title), Array.from(p.values || p.column)
    .slice(-cap.plotValues.rows.length).map((v) => (Number.isNaN(v) ? null : v))]))
}
