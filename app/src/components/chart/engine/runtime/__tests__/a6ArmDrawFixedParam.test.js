// app/src/components/chart/engine/runtime/__tests__/a6ArmDrawFixedParam.test.js
//
// ─── ⭐⭐ A6 — A DRAWING MADE IN ONE ARM OF A `?:` IN A FUNCTION BODY, ON A TEST ITS CALL SITE FIXES ─────────────
//
// fibonacci-retracement-mtflog (v6): `f_ret(s, k, c) => var line ln = na, line.delete(ln) … ln := s ? line.new(…) : na`,
// called eight times with `s_0236 = input.bool(true, …)` and the like. The shared frame cannot choose the arm (`s` is a
// slot there) and a drawing in an arm is refused (Pine makes it only on the bars the arm is taken). At a call that
// passes a value fixed before bar 0 the arm is taken on EVERY call or on NONE, exactly as for a test on the input
// itself (C47, which already serves `tr ? line.new(…) : na` on the global `tr`): the copy compiled for that call site
// (C35, `frameConsts`) lowers only the arm the value takes.
// ⭐ ENGINE 146: on a test that moves from bar to bar the arm is taken on some bars, as TradingView does (Q-A6-1, read:
// `hist-check-132`, checked whole in `engine146.test.js`). An arm that keeps history or has an effect keeps the refusal.
import { describe, it, expect } from 'vitest'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { runtimeClockOpts } from '../../ast/pineRuntimeClock.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { BARS } from '../__fixtures__/rsRatingSynthetic.js'

const v6 = (body) => `//@version=6\nindicator("t", overlay = true)\n${body}`
const opts = () => ({ bars: BARS, inputs: {}, objectsInRun: true, tf: 'D', basePeriod: 'D', ...runtimeClockOpts(false, { tf: 'D' }) })
function runDrawing(src) {
  const built = buildRuntimeIr(src, opts())
  if (!built.ok) throw new Error(`refused: ${built.refusal.guard} — ${built.refusal.message}`)
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  const res = execute(program, { bars: BARS.length, series, columns: program.columns, confirmed: true, barTimes: BARS.map((b) => b.t) })
  return { fin: res.objects.finish(), built }
}
const refusal = (src) => { const b = buildRuntimeIr(src, opts()); return b.ok ? null : b.refusal }
const lines = (fin) => fin.live.filter((o) => o.family === 'line')
const labels = (fin) => fin.live.filter((o) => o.family === 'label')

// the mtflog shape: each call keeps its own `var` handle, deletes it, and re-makes it in an arm of `?:`
const F = 'f(s, y) =>\n    var line ln = na, line.delete(ln)\n    var label lb = na, label.delete(lb)\n'
  + '    ln := s ? line.new(bar_index - 1, y, bar_index, y) : na\n'
  + '    lb := s ? label.new(bar_index, y, "x") : na\n    y\n'

describe('A6 — a drawing in one arm of `?:` whose test the call site fixes', () => {
  it('calls passing an input at true draw their line and label; a call passing false draws none (the mtflog shape)', () => {
    const src = v6(`a = input.bool(true, "a")\nb = input.bool(true, "b")\nc = input.bool(false, "c")\n${F}`
      + 'p1 = f(a, high)\np2 = f(b, low)\np3 = f(c, close)\nplot(p1)\nplot(p2)\nplot(p3)\n')
    const { fin } = runDrawing(src)
    // each drawing call site keeps one live handle (the previous bar's is deleted): two lines, two labels at the end
    expect(lines(fin)).toHaveLength(2)
    expect(labels(fin)).toHaveLength(2)
    const last = BARS.length - 1
    const ys = lines(fin).map((l) => l.props.y1).sort((x, y) => x - y)
    expect(ys).toEqual([BARS[last].l, BARS[last].h].sort((x, y) => x - y))
  })
  it('a literal argument is fixed too, and the arm it does not take is not lowered at all', () => {
    const { fin } = runDrawing(v6(`${F}plot(f(false, close))\nplot(f(true, open))\n`))
    expect(lines(fin)).toHaveLength(1)
    expect(lines(fin)[0].props.y1).toBe(BARS[BARS.length - 1].o)
  })
  it('a caller\'s own parameter is fixed by ITS call site (the C35 chain)', () => {
    const { fin } = runDrawing(v6(`${F}g(on, y) => f(on, y)\nplot(g(true, high))\n`))
    expect(lines(fin)).toHaveLength(1)
  })
  it('a test that moves from bar to bar: the line is there on the bars the arm is taken', () => {
    const last = BARS.length - 1
    for (const [test, taken] of [['close > open', BARS[last].c > BARS[last].o], ['close <= open', BARS[last].c <= BARS[last].o]]) {
      const { fin } = runDrawing(v6(`${F}plot(f(${test}, close))\n`))
      expect(lines(fin).map((l) => l.props.y1)).toEqual(taken ? [BARS[last].c] : [])
    }
  })
  // an arm with history of its own: fixed for the call, it is an ordinary drawing; moving, it is refused by the parameter's name
  const G = 'g(s, y) =>\n    var line ln = na\n    ln := s ? line.new(bar_index - 1, ta.sma(y, 3), bar_index, y) : na\n    y\n'
  it('⛔ an arm that keeps history: refused on a moving test, naming the parameter, and served on a fixed one', () => {
    const r = refusal(v6(`${G}plot(g(close > open, close))\n`))
    expect(r && r.guard).toBe('runtime:object-op')
    expect(r.message).toMatch(/`s` decides whether a drawing in one arm of `\?:` in `g` is made/)
    expect(refusal(v6(`${G}plot(g(true, close))\n`))).toBeNull()
  })
  // …and one whose arguments call a function of the script's, which the jump will not run either
  const K = 'one(x) =>\n    var int n = 0\n    n += 1\n    x\n' + G.replace('ta.sma(y, 3)', 'one(y)')
  it('⛔ the same for an arm that calls a function whose answer is a memory', () => {
    const N = K.replace('    x\ng(', '    n\ng(')
    const r = refusal(v6(`${N}plot(g(close > open, close))\n`))
    expect(r && r.message).toMatch(/`s` decides whether a drawing in one arm of `\?:` in `g` is made/)
    const { fin } = runDrawing(v6(`${N}plot(g(true, close))\n`))
    expect(lines(fin).map((l) => l.props.y1).at(-1)).toBe(BARS.length)
  })
  // (engine 154: `hist-check-621` a1, `style = sty(s)` in an arm)
  it('a function that keeps a count nothing reads answers the same whichever bars it runs on: served on a moving test', () => {
    for (const [test, takes] of [['close > open', (b) => b.c > b.o], ['close <= open', (b) => b.c <= b.o]]) {
      const { fin } = runDrawing(v6(`${K}plot(g(${test}, close))\n`))
      const got = lines(fin).map((l) => l.props.y1)
      expect(got.length).toBeGreaterThan(20)
      expect(got, test).toEqual(BARS.filter(takes).map((b) => b.c).slice(-got.length))
    }
  })
  it('a GETTER in an arm makes nothing: still served on a per-bar test (only a drawing that makes or changes is held)', () => {
    expect(refusal(v6('k(s) =>\n    var line ln = line.new(bar_index, 0, bar_index, 1)\n    s ? line.get_y2(ln) : 0.0\n'
      + 'plot(k(close > open))\n'))).toBeNull()
  })
  it('a branch on a body LOCAL (`hist-check-132` a1)', () => {
    const { fin } = runDrawing(v6('h(y) =>\n    var line ln = na, line.delete(ln)\n    k = y > 0\n'
      + '    ln := k ? line.new(bar_index - 1, y, bar_index, y) : na\n    y\nplot(h(close))\n'))
    expect(lines(fin).map((l) => l.props.y1)).toEqual([BARS[BARS.length - 1].c])
  })
})
