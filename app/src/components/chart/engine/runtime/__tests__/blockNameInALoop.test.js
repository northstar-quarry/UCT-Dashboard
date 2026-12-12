// app/src/components/chart/engine/runtime/__tests__/blockNameInALoop.test.js
//
// ⛔ (2026-12-12, lane V; found by the engine agent's review of #5061) A NAME DECLARED IN A BLOCK, READ AT A LOOP'S COUNTER.
//
// `a[k]` is what the name held k BARS back, and a bar the block skipped carries the last run's value (TradingView, lane L's
// capture `vw-block-local-deep`, #5018). A CONSTANT offset is refused by that rule where this lane can't keep it. An offset
// that is a loop's counter never asked, and answered numbers: counted in runs for a name fed by a mutable, read from every
// bar for a plain formula. Every shape here is right, or refused by name: never a number that is neither.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const N = 14
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 110 + i, l: 90, c: 100 + i * i * 0.5 + (i % 3), v: 1000 }))
const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
const X = BARS.map((b) => b.c * 2 - b.o)
const HEAD = '//@version=5\nindicator("t")\nvar float x = 0.0\nx := close * 2 - open\ns = 0.0\n'

/** The plotted values, or the name it was refused by (before the run, or as it ran). */
function answer(body, opts = {}) {
  const b = buildRuntimeIr(HEAD + body + 'plot(s)\n', { bars: BARS, inputs: {}, ...opts })
  if (!b.ok) return b.refusal.guard
  const program = lowerIrProgram(b.ir)
  try { return Array.from(execute(program, { bars: N, series: SERIES, columns: program.columns, confirmed: true }).outputs[0]) }
  catch (e) { expect(String(e.message)).toMatch(/does not have to run on every bar|not captured/); return 'runtime:stopped-as-it-ran' }
}
/** What TradingView plots: `from..to(i)` summed over the value the name held k bars back. */
const held = (runs, from, to) => {
  const value = X.map((_, i) => { for (let j = i; j >= 0; j -= 1) if (runs(j)) return X[j]; return 0 })
  return X.map((_, i) => { let t = 0; if (runs(i)) for (let k = from; k <= to(i); k += 1) t += i - k >= 0 ? value[i - k] : 0; return t })
}
const third = (i) => i % 3 === 0
const rightOrRefused = (got, want) => { if (typeof got === 'string') expect(got).toMatch(/^runtime:/); else expect(got).toEqual(want) }
const block = (first, test = 'bar_index % 3 == 0', to = '2') => `if ${test}\n    ${first}\n    for k = 0 to ${to}\n        s := s + nz(a[k])\n`

describe('a name declared in a block that skips bars, read at a loop counter', () => {
  it.each([['fed by a mutable', 'a = x * 1'], ['a plain formula', 'a = close * 2 - open'], ['a typed formula', 'float a = close * 2 - open']])('%s: right, or refused by name', (_, first) => {
    for (const opts of [{}, { objectsInRun: true }]) rightOrRefused(answer(block(first), opts), held(third, 0, () => 2))
  })
  it.each([['fed by a mutable', 'a = x * 1'], ['a plain formula', 'a = close * 2 - open']])('declared inside the loop itself, %s: refused by name', (_, first) => {
    for (const opts of [{}, { objectsInRun: true }]) {
      expect(answer(`if bar_index % 3 == 0\n    for k = 0 to 2\n        ${first}\n        s := s + nz(a[k])\n`, opts)).toMatch(/^runtime:/)
    }
  })
  it.each([['fed by a mutable', 'x * 1'], ['a plain formula', 'close * 2 - open']])('in a function the block calls, %s: right, or refused by name', (_, value) => {
    const fn = `f(v) =>\n    a = v * 1\n    t = 0.0\n    for k = 0 to 2\n        t := t + nz(a[k])\n    t\nif bar_index % 3 == 0\n    s := f(${value})\n`
    const own = `f() =>\n    a = close * 2 - open\n    t = 0.0\n    for k = 0 to 2\n        t := t + nz(a[k])\n    t\nif bar_index % 3 == 0\n    s := f()\n`
    for (const body of [fn, own]) for (const opts of [{}, { objectsInRun: true }]) rightOrRefused(answer(body, opts), held(third, 0, () => 2))
  })
  it.each([['fed by a mutable', 'a = x * 1'], ['a plain formula', 'a = close * 2 - open']])('a loop whose end moves with the bar, %s: right, or refused by name (#5061 answered 109 for 327)', (_, first) => {
    const body = `last = math.min(3, bar_index - 1)\nif last >= 1 and bar_index % 3 == 0\n    ${first}\n    for k = 1 to last\n        s := s + nz(a[k])\n`
    const runs = (i) => third(i) && i >= 2
    const want = held(runs, 1, (i) => Math.min(3, i - 1))
    for (const opts of [{}, { objectsInRun: true }]) rightOrRefused(answer(body, opts), want)
  })
  it('CONTROL: the rule and the reviewer agree: 354 at bar 6 over k = 0..2 on his bars\' shape', () => {
    const want = held(third, 0, () => 2)
    expect(want[6]).toBe(X[6] + X[3] + X[3])
  })
  it('CONTROL: a name declared OUTSIDE the block is every bar\'s, and is served', () => {
    for (const first of ['a = x * 1', 'a = close * 2 - open']) {
      const body = `${first}\nif bar_index % 3 == 0\n    for k = 0 to 2\n        s := s + nz(a[k])\n`
      expect(answer(body)).toEqual(X.map((_, i) => (third(i) ? [0, 1, 2].reduce((t, k) => t + (i - k >= 0 ? X[i - k] : 0), 0) : 0)))
    }
  })
  it('CONTROL: a `var` declared in the block keeps its value over a skipped bar, and is served right', () => {
    const body = 'if bar_index % 3 == 0\n    var float a = 0.0\n    a := x\n    for k = 0 to 2\n        s := s + nz(a[k])\n'
    expect(answer(body)).toEqual(held(third, 0, () => 2))
  })
  it('CONTROL: the chart\'s own prices in the block are every bar\'s, and are served', () => {
    const c = BARS.map((b) => b.c)
    expect(answer('if bar_index % 3 == 0\n    for k = 0 to 2\n        s := s + nz(close[k])\n')).toEqual(c.map((_, i) => (third(i) ? [0, 1, 2].reduce((t, k) => t + (i - k >= 0 ? c[i - k] : 0), 0) : 0)))
  })
})
