// app/src/components/chart/engine/runtime/__tests__/smallMeasuredRules.test.js
//
// Small rules read on TradingView one by one (NYSE:RDDT 1D from its listing, 694 days each): our run of the same script beside its every value.
//   894  the parts of `nz(<colour>)`: a blank one is `#00000000` (0, 0, 0 and 100)
//   895  a branch that ends by writing a record's field hands on what it wrote; an `if` not taken hands on `na`
//   897  `time(tf, "24x7")`: the day from its midnight, the week from its Monday's
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns } from '../runtimeColumns.js'

const HARNESS = path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness')
const read = (n) => JSON.parse(fs.readFileSync(path.join(HARNESS, `hist-check-${n}-rddt-1d-2026-12-27.json`), 'utf8'))
let k = 0
export function gradeCapture(cap, tf = 'D') {
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  const bars = cap.bars.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] })).filter((b) => at.has(b.t))
  const outputs = Object.fromEntries(cap.study.plots.map((p, i) => [`o${i}`, i]))
  const id = `small-${k += 1}`
  let t = 0
  const cols = computeRuntimeColumns({ id, meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: `runtime:${id}`, outputs, source: cap.source.text } }, bars,
    { tf, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, newestBarIsForming: false, historyFromListing: true }, { incremental: false, budgetMs: 1e9, now: () => (t += 1) })
  const off = cap.study.plots.map((p, i) => [p.title, bars.filter((b, j) => {
    const want = at.get(b.t)[i + 1]
    const got = cols[`o${i}`][j]
    return want === null ? !Number.isNaN(got) : !(Math.abs(want - got) <= 1e-9 * Math.max(1, Math.abs(want)))
  }).length])
  return { bars: bars.length, off }
}

describe('small rules, each beside TradingView', () => {
  for (const n of [894, 895, 897]) {
    it(`hist-check-${n}`, () => {
      const { bars, off } = gradeCapture(read(n))
      expect(bars).toBe(694)
      expect(off).toEqual(off.map(([title]) => [title, 0]))
    })
  }
})
