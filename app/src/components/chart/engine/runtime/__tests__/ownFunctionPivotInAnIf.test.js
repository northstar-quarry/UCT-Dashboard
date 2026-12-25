// app/src/components/chart/engine/runtime/__tests__/ownFunctionPivotInAnIf.test.js
//
// ─── A PIVOT INSIDE A SCRIPT'S OWN FUNCTION, CALLED IN AN `if`, IS TRADINGVIEW'S ───
//
// ⚰️ LIVE FAULT (2026-12-12): `f(x) => ta.pivothigh(x, 2, 2)` called in an `if` drew a wrong value on 51 of 685 RDDT bars and 745 of
// 8,526 SPY bars (`ta.pivotlow` 32 and 484; `ta.stoch` and `ta.cross` one or two), and was then stopped by name.
// ⭐ (engine 133) its rule is proved: each row equals our probe `vw-cond-builtins-v6`, the same built-ins called in an `if`,
// NYSE:RDDT daily, on every bar.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { offBars } from './perRunOracle.js'

const CAP = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/own-function-pivot/vw-cond-builtins-v6-rddt-1d-2026-12-12.json'), 'utf8'))
const BARS = CAP.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))
/** The plot's values, or the words `refused <guard>` / `stopped <guard>`. */
const draw = (body, v = 6) => {
  const b = buildRuntimeIr(`//@version=${v}\n${v > 4 ? 'indicator' : 'study'}("t")\nup = close > open\n${body}`, { bars: BARS, inputs: {}, pane: true, newestBarIsForming: false, objectTrees: [], tf: 'D', basePeriod: 'D' })
  if (!b.ok) return `refused ${b.refusal.guard}`
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((x) => x[k])))
  try {
    return Array.from(execute(p, { bars: BARS.length, series, columns: p.columns, confirmed: true, barTimes: BARS.map((x) => x.t) }).outputs[0])
  } catch (e) { return `stopped ${e.guard}` }
}
const inIf = (call, test = 'up') => `float b = na\nif ${test}\n    b := ${call}\nplot(b)\n`
const want = (title) => { const k = CAP.plotValues.fields.indexOf(title); return CAP.plotValues.rows.map((r) => (r[k] == null ? NaN : r[k])) }
const CASES = [['ta.pivothigh(x, 2, 2)', 'high', 'B01_pivothigh_block'], ['ta.pivotlow(x, 2, 2)', 'low', 'B02_pivotlow_block'], ['ta.stoch(x, high, low, 5)', 'close', 'B15_stoch_block'],
  ['ta.cross(x, m3) ? 1 : 0', 'close', 'B05_cross_block']]

/** Bars where the two differ; the probe's `m3` is made at the root, on every bar. */
const off = (got, title) => { expect(Array.isArray(got), String(got)).toBe(true); return offBars(want(title), got).slice(0, 3) }
const M3 = 'm3 = ta.sma(close, 3)\n'
describe('a pivot, a stochastic and a cross through a function, called in an `if`', () => {
  it.each(CASES)('own(x) => %s: TradingView\'s value on every bar', (body, arg, title) => {
    expect(off(draw(`${M3}own(x) => ${body}\n${inIf(`own(${arg})`)}`), title)).toEqual([])
  })
  it('reached through another function, in a body of several lines, and in Pine v4 too', () => {
    const plus1 = draw(`own(x) => ta.pivothigh(x, 2, 2)\nouter(x) => own(x) + 1\n${inIf('outer(high)')}`)
    expect(off(plus1.map((v) => v - 1), 'B01_pivothigh_block')).toEqual([])
    expect(off(draw(`own(x) =>\n    p = ta.pivothigh(x, 2, 2)\n    p\n${inIf('own(high)')}`), 'B01_pivothigh_block')).toEqual([])
    expect(off(draw(`own(x) => pivothigh(x, 2, 2)\n${inIf('own(high)').replace('float b = na', 'b = float(na)')}`, 4), 'B01_pivothigh_block')).toEqual([])
  })
  it.each(CASES)('CONTROL: own(x) => %s is drawn where it runs on every bar, as the direct call is', (body, arg) => {
    const direct = draw(`plot(${body.replace('m3', 'ta.sma(close, 3)').replaceAll('x', arg)})\n`)
    expect(Array.isArray(direct)).toBe(true)
    // (while `ta.sma(close, 3)` warms up, bars 0-2, the direct `ta.cross` is blank and the function's is 0: not this rail's question)
    const settled = (a) => a.slice(body.includes('ta.cross') ? 3 : 0)
    expect(settled(draw(`${M3}own(x) => ${body}\nplot(own(${arg}))\n`))).toEqual(settled(direct))
    expect(settled(draw(`${M3}own(x) => ${body}\n${inIf(`own(${arg})`, 'close > 0')}`))).toEqual(settled(direct))
  })
  it('CONTROL: an average through a function in an if is drawn as before, and is TradingView\'s', () => {
    const got = draw(`own(x) => ta.sma(x, 4)\n${inIf('own(close)')}`)
    expect(want('B18_sma_block').filter((w, i) => (Number.isNaN(w) ? !Number.isNaN(got[i]) : !(Math.abs(got[i] - w) <= 1e-9 * w))).length).toBe(0)
  })
  it('CONTROL: a script\'s own function called `cross` is its own', () => {
    expect(Array.isArray(draw(`cross(a, b) => a + b\nown(x) => cross(x, x)\n${inIf('own(close)')}`, 4))).toBe(true)
  })
})
