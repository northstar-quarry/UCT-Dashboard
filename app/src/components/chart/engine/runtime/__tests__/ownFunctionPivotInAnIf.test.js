// app/src/components/chart/engine/runtime/__tests__/ownFunctionPivotInAnIf.test.js
//
// ─── A PIVOT INSIDE A SCRIPT'S OWN FUNCTION, CALLED IN AN `if`, IS NOT DRAWN FROM ITS RUNS ───
//
// ⚰️ LIVE FAULT (2026-12-12): `f(x) => ta.pivothigh(x, 2, 2)` called in an `if` drew a wrong value on 51 of 685 RDDT bars and 745 of
// 8,526 SPY bars (`ta.pivotlow` 32 and 484; `ta.stoch` and `ta.cross` one or two). TradingView's answers: our probe
// `vw-cond-builtins-v6`, the same built-ins called in an `if`, NYSE:RDDT daily. It stops by name until its rule is proved.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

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
const CASES = [['ta.pivothigh(x, 2, 2)', 'high'], ['ta.pivotlow(x, 2, 2)', 'low'], ['ta.stoch(x, high, low, 5)', 'close'], ['ta.cross(x, ta.sma(close, 3)) ? 1 : 0', 'close']]

describe('a built-in whose answer there is not proved', () => {
  it.each(CASES)('⛔ own(x) => %s, called in an if, draws nothing and says why', (body, arg) => {
    expect(draw(`own(x) => ${body}\n${inIf(`own(${arg})`)}`)).toMatch(/^(refused|stopped) runtime:conditional-history$/)
  })
  it('⛔ reached through another function, in a body of several lines, and in Pine v4 too', () => {
    const says = /^(refused|stopped) runtime:conditional-history$/
    expect(draw(`own(x) => ta.pivothigh(x, 2, 2)\nouter(x) => own(x) + 1\n${inIf('outer(high)')}`)).toMatch(says)
    expect(draw(`own(x) =>\n    p = ta.pivothigh(x, 2, 2)\n    p\n${inIf('own(high)')}`)).toMatch(says)
    expect(draw(`own(x) => pivothigh(x, 2, 2)\n${inIf('own(high)')}`, 4)).toMatch(says)
  })
  it.each(CASES)('CONTROL: own(x) => %s is drawn where it runs on every bar, as the direct call is', (body, arg) => {
    const direct = draw(`plot(${body.replaceAll('x', arg)})\n`)
    expect(Array.isArray(direct)).toBe(true)
    // (while `ta.sma(close, 3)` warms up, bars 0-2, the direct `ta.cross` is blank and the function's is 0: not this rail's question)
    const settled = (a) => a.slice(body.includes('ta.cross') ? 3 : 0)
    expect(settled(draw(`own(x) => ${body}\nplot(own(${arg}))\n`))).toEqual(settled(direct))
    expect(settled(draw(`own(x) => ${body}\n${inIf(`own(${arg})`, 'close > 0')}`))).toEqual(settled(direct))
  })
  it('CONTROL: an average through a function in an if is drawn as before, and is TradingView\'s', () => {
    const got = draw(`own(x) => ta.sma(x, 4)\n${inIf('own(close)')}`)
    expect(want('B18_sma_block').filter((w, i) => (Number.isNaN(w) ? !Number.isNaN(got[i]) : !(Math.abs(got[i] - w) <= 1e-9 * w))).length).toBe(0)
  })
  it('CONTROL: a script\'s own function called `cross` is its own', () => {
    expect(Array.isArray(draw(`cross(a, b) => a + b\nown(x) => cross(x, x)\n${inIf('own(close)')}`, 4))).toBe(true)
  })
})
