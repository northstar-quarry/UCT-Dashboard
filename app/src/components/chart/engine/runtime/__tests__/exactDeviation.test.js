// app/src/components/chart/engine/runtime/__tests__/exactDeviation.test.js
//
// ⭐⭐ (2026-12-23) A DEVIATION, TO THE LAST DIGIT. `hist-check-119` (NYSE:RDDT 1D): TradingView's `ta.stdev`,
// `ta.variance` (both, over n and over n - 1), `ta.dev`, `ta.bb` and `ta.bbw` are the very doubles ours makes, on every
// bar, over prices, volume, a flat series, a stepped one and one with holes. ⚰️ Ours were right to 12 digits or so, and a
// colour gradient over one was off by a step.
// ⭐⭐⭐ And every other built-in with a window or a memory (`hist-check-120` to `-124`): `ta.percentile_linear_interpolation` was
// up to 3% off, `ta.iii` divided where it multiplies, and seven list statistics stopped the run.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const read = (p) => readFileSync(resolve(process.cwd(), '..', p), 'utf8')
const reading = (n) => JSON.parse(read(`tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-23.json`))
const cap = reading(119)
const barsOf = (of) => {
  const at = (k) => of.bars.fields.indexOf(k)
  return of.bars.rows.map((r) => ({ t: r[at('time')], o: r[at('open')], h: r[at('high')], l: r[at('low')], c: r[at('close')], v: r[at('volume')] }))
}
const run = (src, BARS = barsOf(cap)) => {
  const built = buildRuntimeIr(src, { bars: BARS, inputs: {} })
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard}: ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  return execute(program, { bars: BARS.length, series, columns: program.columns, confirmed: true }).outputs.map((o) => Array.from(o))
}
const vendor = (title, of = cap) => {
  const c = of.plotValues.fields.indexOf(of.study.plots.find((p) => p.title === title).id)
  const byTime = new Map(of.plotValues.rows.map((r) => [r[0], r[c]]))
  return barsOf(of).map((b) => { const v = byTime.get(b.t); return v === null || v === undefined ? NaN : v })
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

// Every built-in with a window or a memory, one plot at a time (`own`), so a line this run does not serve hides no other.
describe.each([120, 121, 122, 123, 124])('hist-check-%s, built-in by built-in', (n) => {
  const of = reading(n)
  const src = read(`tools/visual_conformance/probes/hist-check-${n}.pine`).split('\nif barstate.islast')[0].split('\n')
  const own = (title) => src.filter((l) => !l.startsWith('plot(') || l.includes(`"${title}"`)).join('\n')
  // the last digit or two: `ta.linreg` and `ta.kcw` (a formula of sums), `ta.rci`, `ta.correlation`, one `ta.alma` (its
  // exponential is this machine's) and the list's percentile at some percentages
  const CLOSE = { 121: ['a2', 'a3', 'c2', 'f4'], 122: ['b4', 'b5', 'b6', 'b7', 'b8'], 123: ['b4', 'b5', 'b6', 'b7', 'b8'], 124: ['g1', 'g2', 'h4'] }[n] || []
  // read on the listing's own first bar, which a run over given bars does not take them for (`ta.cum` and its family, the
  // line of `ta.supertrend`), or not served: a source with gaps (c4, c6), `na`s before its first value (h1, h2), pivots
  const LEFT = { 121: ['c4', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'e2', 'e9', 'f6'], 122: ['c4', 'c6'], 123: ['c4', 'c6', 'd1', 'd2', 'd3'], 124: ['h1', 'h2'] }[n] || []
  it.each(of.study.plots.map((p) => p.title).filter((t) => !LEFT.includes(t)))('%s', (title) => {
    const ours = run(own(title), barsOf(of))[0]
    const theirs = vendor(title, of)
    if (!CLOSE.includes(title)) { expect(apart(ours, theirs)).toBe(0); return }
    ours.forEach((v, i) => (Number.isNaN(theirs[i]) ? expect(v).toBeNaN() : expect(Math.abs(v - theirs[i])).toBeLessThanOrEqual(2e-15 * Math.max(1, Math.abs(theirs[i])))))
  })
})

// The same readings off a value the run itself keeps, whose window the run holds bar by bar (`condHistory.js`).
describe('hist-check-121 and -122 over a value the run keeps', () => {
  it.each([[121, 'a6'], [121, 'a7'], [121, 'b5'], [121, 'b6'], [121, 'b7'], [121, 'e6'], [122, 'a4'], [122, 'a5'], [122, 'a6'], [122, 'a7'], [122, 'b2'], [122, 'b3']])('%s %s', (n, title) => {
    const of = reading(n)
    const lines = read(`tools/visual_conformance/probes/hist-check-${n}.pine`).split('\n')
    const plot = lines.find((l) => l.startsWith('plot(') && l.includes(`"${title}"`)).replace('close', 'kept')
    expect(plot).toContain('kept')
    expect(apart(run([lines[0], lines[1], 'float kept = na', 'if close > 0', '    kept := close', plot].join('\n'), barsOf(of))[0], vendor(title, of))).toBe(0)
  })
})
