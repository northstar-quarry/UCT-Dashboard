// app/src/components/chart/engine/runtime/__tests__/exactDeviation.test.js
//
// ⭐⭐ (2026-12-23) A DEVIATION, TO THE LAST DIGIT. `hist-check-119` (NYSE:RDDT 1D): TradingView's `ta.stdev`,
// `ta.variance` (both, over n and over n - 1), `ta.dev`, `ta.bb` and `ta.bbw` are the very doubles ours makes, on every
// bar, over prices, volume, a flat series, a stepped one and one with holes. ⚰️ Ours were right to 12 digits or so, and a
// colour gradient over one was off by a step.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const read = (p) => readFileSync(resolve(process.cwd(), '..', p), 'utf8')
const cap = JSON.parse(read('tests/fixtures/vendor/harness/hist-check-119-rddt-1d-2026-12-23.json'))
const at = (k) => cap.bars.fields.indexOf(k)
const BARS = cap.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
const run = (src) => {
  const built = buildRuntimeIr(src, { bars: BARS, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  return execute(program, { bars: BARS.length, series, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}
const vendor = (title) => {
  const c = cap.plotValues.fields.indexOf(cap.study.plots.find((p) => p.title === title).id)
  const byTime = new Map(cap.plotValues.rows.map((r) => [r[0], r[c]]))
  return BARS.map((b) => { const v = byTime.get(b.t); return v === null || v === undefined ? NaN : v })
}
/** bars where the two are not the same double (both `na` is the same) */
const apart = (ours, theirs) => ours.filter((v, i) => !(v === theirs[i] || (Number.isNaN(v) && Number.isNaN(theirs[i])))).length

describe('hist-check-119', () => {
  const src = read('tools/visual_conformance/probes/hist-check-119.pine')
  const ours = run(src)
  // (b5, `ta.correlation`, is the product of two deviations here and the root of a product there: the last digit)
  it.each(cap.study.plots.map((p, k) => [p.title, k]).filter(([t]) => t !== 'b5'))('%s: the same double on every bar', (title, k) => {
    expect(apart(ours[k], vendor(title))).toBe(0)
  })
  it('b5: within the last digits', () => {
    const k = cap.study.plots.findIndex((p) => p.title === 'b5')
    const theirs = vendor('b5')
    ours[k].forEach((v, i) => (Number.isNaN(theirs[i]) ? expect(v).toBeNaN() : expect(Math.abs(v - theirs[i])).toBeLessThan(1e-12)))
  })
  it('and where the code runs on every bar inside a function', () => {
    const [a, b, c] = run('//@version=5\nindicator("t")\nf(x) =>\n    var float n = 0.0\n    n += 1\n    [ta.stdev(x, 20), ta.variance(x, 20, false), ta.dev(x, 20)]\n[a, b, c] = f(close)\nplot(a)\nplot(b)\nplot(c)')
    expect(apart(a, vendor('a1'))).toBe(0)
    expect(apart(b, vendor('a4'))).toBe(0)
    expect(apart(c, vendor('a5'))).toBe(0)
  })
})
