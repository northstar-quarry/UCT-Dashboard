// app/src/components/chart/engine/runtime/__tests__/smallMeasuredRules.test.js
//
// Small rules read on TradingView one by one (NYSE:RDDT 1D from its listing, 694 days each): our run of the same script beside its every value.
//   894  the parts of `nz(<colour>)`: a blank one is `#00000000` (0, 0, 0 and 100)
//   895  a branch that ends by writing a record's field hands on what it wrote; an `if` not taken hands on `na`
//   897  `time(tf, "24x7")`: the day from its midnight, the week from its Monday's
//   919-922  a length that is a division (`len / int(n * 0.6)`, 4.67) is cut to a whole number by every built-in, in v5 and v6; 924: and as a look-back
//   925  a name given an enum's value by a `switch`, an `if` or a list of values handed back holds that enum: compared, switched over, printed
//   926  a function's request at a timeframe it works out from the one it is handed, several values of it
//   927  before Pine 5, a setting's kind kept in a name (`string_ = input.string`, then `type=string_`)
//   917  the first and the last bar of a session: every day is both, the oldest too
//   923  a name starting with a dollar sign is no symbol: blank where the script says to ignore those
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { computeRuntimeColumns } from '../runtimeColumns.js'

const HARNESS = path.join(path.resolve(process.cwd(), '..'), 'tests', 'fixtures', 'vendor', 'harness')
const read = (n) => JSON.parse(fs.readFileSync(path.join(HARNESS, `hist-check-${n}-rddt-1d-2026-12-27.json`), 'utf8'))
let k = 0
export function gradeCapture(cap, tf = 'D') {
  const at = new Map(cap.plotValues.rows.map((r) => [r[0], r]))
  // (a bar on which every plot is blank has no row of its own)
  const bars = cap.bars.rows.map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
  const outputs = Object.fromEntries(cap.study.plots.map((p, i) => [`o${i}`, i]))
  const id = `small-${k += 1}`
  let t = 0
  const cols = computeRuntimeColumns({ id, meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: `runtime:${id}`, outputs, source: cap.source.text } }, bars,
    { tf, symbol: { ticker: 'RDDT', exchange: 'NYSE', securityType: 'Stock' }, newestBarIsForming: false, historyFromListing: true }, { incremental: false, budgetMs: 1e9, now: () => (t += 1) })
  const off = cap.study.plots.map((p, i) => [p.title, bars.filter((b, j) => {
    const want = at.has(b.t) ? at.get(b.t)[i + 1] : null
    const got = cols[`o${i}`][j]
    return want === null ? !Number.isNaN(got) : !(Math.abs(want - got) <= 1e-9 * Math.max(1, Math.abs(want)))
  }).length])
  return { bars: bars.length, off }
}

describe('small rules, each beside TradingView', () => {
  for (const n of [894, 895, 897, 917, 919, 920, 921, 922, 923, 924, 925, 926, 927]) {
    it(`hist-check-${n}`, () => {
      const cap = read(n)
      // (a listing nobody has ever heard of is asked of the store when the script meets its chart: refused there, not here)
      if (n === 923) cap.source.text = cap.source.text.replace('g("NYSE:NOSUCHNAME")', 'float(na)')
      const { bars, off } = gradeCapture(cap)
      expect(bars).toBe(694)
      expect(off).toEqual(off.map(([title]) => [title, 0]))
    })
  }
})
