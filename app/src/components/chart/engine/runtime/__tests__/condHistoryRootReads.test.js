// A block reads what a ROOT statement made: that statement ran on every bar, whatever the block does. The drawing build
// must answer what the plot build answers, bar for bar, and what the same value written out by hand gives.
import { describe, it, expect } from 'vitest'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { perRun } from './perRunOracle.js'

const N = 160
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 50 + 8 * Math.sin(i / 7) + 3 * Math.sin(i * 1.7); const o = 50 + 8 * Math.sin((i - 1) / 7) + 3 * Math.cos(i * 2.3)
  return { t: 1700000000 + i * 86400, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 + (i % 13) * 50 }
})
const C = BARS.map((b) => b.c)
const UP = BARS.map((b) => b.c > b.o)
const sma = (xs, n) => xs.map((_, i) => (i < n - 1 ? NaN : xs.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n))
function run(v, lines, objectsInRun) {
  const built = buildRuntimeIr([`//@version=${v}`, 'indicator("t", overlay = true)', ...lines].join('\n'),
    { bars: BARS, inputs: {}, ...(objectsInRun ? { objectsInRun: true } : { objectTrees: [] }), tf: 'D', basePeriod: 'D' })
  if (!built.ok) return built.refusal.guard
  const p = lowerIrProgram(built.ir, { historyFromListing: true })
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  return Array.from(execute(p, { bars: N, series, columns: p.columns, confirmed: true, barTimes: BARS.map((b) => b.t) }).outputs[0])
}
const expectSame = (got, want) => {
  expect(Array.isArray(got), String(got)).toBe(true)
  want.forEach((w, i) => (Number.isNaN(w) ? expect(Number.isNaN(got[i]), `bar ${i}`).toBe(true) : expect(got[i], `bar ${i}`).toBeCloseTo(w, 9)))
}

describe('a root average read inside a block that skips bars', () => {
  it.each([[6, false], [6, true], [5, false], [5, true]])('v%i, drawing build %s: the value the root made on that bar', (v, draws) => {
    const avg = sma(C, 10)
    expectSame(run(v, ['avgRange = ta.sma(close, 10)', 'float sl = na', 'if close > open', '    sl := close - avgRange * 2', 'plot(sl)'], draws),
      C.map((c, i) => (UP[i] ? c - avg[i] * 2 : NaN)))
  })
  it.each([false, true])('an average made under a SETTING (it runs on every bar, or never) and read in an inner block (drawing build %s)', (draws) => {
    const avg = sma(C, 10)
    const src = (on) => [`show = input.bool(${on}, "s")`, 'var float sl = na', 'if show', '    float avgRange = ta.sma(close, 10)', '    if close > open',
      '        sl := close - avgRange * 2', 'plot(sl)']
    let held = NaN
    expectSame(run(6, src(true), draws), C.map((c, i) => { if (UP[i]) held = c - avg[i] * 2; return held }))
    expectSame(run(6, src(false), draws), C.map(() => NaN))
  })
  it('CONTROL: an average made IN the block is its runs\', never the root\'s', () => {
    const runs = []
    const want = C.map((c, i) => { if (!UP[i]) return NaN; runs.push(c); return runs.length < 10 ? NaN : runs.slice(-10).reduce((a, b) => a + b, 0) / 10 })
    for (const draws of [false, true]) {
      expectSame(run(6, ['float y = na', 'if close > open', '    y := ta.sma(close, 10)', 'plot(y)'], draws), want)
    }
  })
  it('⭐ (engine 133, ⚰️ refused) a weighted average made IN the block is its runs\'', () => {
    expectSame(run(6, ['float y = na', 'if close > open', '    y := ta.wma(close, 10)', 'plot(y)'], true), perRun('ta.wma(close, 10)', UP, BARS))
  })
})

describe('`and` / `or` in a block, by version', () => {
  const lines = ['bool d = false', 'if close > open', '    a = ta.sma(close, 3)', '    b = ta.sma(close, 8)', '    d := close < a and a < b', 'plot(d ? 1 : 0)']
  const runsOf = () => {
    const runs = []; let d = 0
    const mean = (n) => (runs.length < n ? NaN : runs.slice(-n).reduce((x, y) => x + y, 0) / n)
    return C.map((c, i) => { d = 0; if (UP[i]) { runs.push(c); d = c < mean(3) && mean(3) < mean(8) ? 1 : 0 } return d })
  }
  it.each([[5, false], [5, true]])('v%i evaluates both sides on every run (drawing build %s)', (v, draws) => {
    const want = runsOf()
    expect(want.filter(Boolean).length).toBeGreaterThan(3)
    expectSame(run(v, lines, draws), want)
  })
})
