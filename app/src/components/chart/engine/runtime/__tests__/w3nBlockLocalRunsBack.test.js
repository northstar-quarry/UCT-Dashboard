// app/src/components/chart/engine/runtime/__tests__/w3nBlockLocalRunsBack.test.js
//
// ─── ⭐⭐ W3N-D1d SERVED: A BLOCK LOCAL'S `x[k]` IS ITS VALUE k RUNS OF ITS BLOCK BACK ──────────────────────────────
//
// Capture `vw-w3n-draw-block-history-d-{rddt,spy}-1d-2026-11-15` (committed harness fixtures, UCT probe source):
// `if close > open` / `x = close * 2` / `label.new(bar_index, x[1], "D|" + str.tostring(x[1]))` / `p := x[1]`,
// `plot(p)`. TradingView reads the value `x` had the previous time the block RAN. Graded here on every bar of both
// captures: the plot column, and every label's y and text (paired in creation order, aligned at the newest end:
// `max_labels_count` collects the oldest on SPY). `pineRuntimeFrontend.js::blockLocalRunsBack`.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { perRun, offBars } from './perRunOracle.js'

const REPO = path.resolve(process.cwd(), '..')
const CAP = (sym) => JSON.parse(fs.readFileSync(path.join(REPO,
  `tests/fixtures/vendor/harness/vw-w3n-draw-block-history-d-${sym}-1d-2026-11-15.json`), 'utf8'))
const T = 120000
const nn = (y) => (y == null || Number.isNaN(y) ? null : y)
const close = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)))
const barsOf = (rows) => rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v: v == null ? 0 : v }))

function run(src, bars, objectsInRun) {
  const built = buildRuntimeIr(src, { bars, inputs: {}, objectsInRun, tf: 'D', basePeriod: 'D' })
  if (!built.ok) return { refused: built.refusal.guard, why: built.refusal.message }
  const program = lowerIrProgram(built.ir)
  const series = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars.map((b) => b[k])))
  const res = execute(program, { bars: bars.length, series, columns: program.columns, confirmed: true, barTimes: bars.map((b) => b.t) })
  const labels = objectsInRun && res.objects ? res.objects.finish().live.filter((o) => o.family === 'label').sort((a, b) => a.id - b.id)
    .map((o) => [nn(o.props.y), o.props.text]) : null
  return { plot: Array.from(res.outputs[0]).map(nn), labels }
}

describe('W3N-D1d — a block local\'s [1] is the previous RUN, on every bar of both captures', () => {
  it.each(['rddt', 'spy'])('%s: the plot (drawing build and plot build) and every label equal TradingView', (sym) => {
    const cap = CAP(sym)
    const bars = barsOf(cap.bars.rows)
    const want = cap.plotValues.rows.map((r) => nn(r[1]))
    expect(want.length).toBe(bars.length)
    for (const objectsInRun of [true, false]) {
      // the plot build owns no drawing: its source is the capture's without the `label.new` line
      const src = objectsInRun ? cap.source.text : cap.source.text.split('\n').filter((l) => !/label\.new/.test(l)).join('\n')
      const got = run(src, bars, objectsInRun)
      expect(got.refused, got.why).toBeUndefined()
      const bad = got.plot.findIndex((v, i) => !close(v, want[i]))
      expect(bad, `bar ${bad}: ours ${got.plot[bad]} vendor ${want[bad]}`).toBe(-1)
      if (!objectsInRun) continue
      const vendor = cap.objects.records.labels.slice().sort((a, b) => a.id - b.id).map((x) => [nn(x.y), x.t])
      expect(got.labels.length).toBeGreaterThanOrEqual(vendor.length)
      const ours = got.labels.slice(got.labels.length - vendor.length)
      ours.forEach(([y, t], i) => {
        expect(close(y, vendor[i][0]), `label ${i}: ${y} vs ${vendor[i][0]}`).toBe(true)
        expect(t).toBe(vendor[i][1])
      })
    }
  }, T)
  it('CONTROL: the previous BAR (x of the bar before) is not what TradingView drew', () => {
    const cap = CAP('rddt')
    const rows = cap.bars.rows
    const want = cap.plotValues.rows.map((r) => nn(r[1]))
    const prevBar = rows.map((r, i) => (r[4] > r[1] && i > 0 ? rows[i - 1][4] * 2 : null))
    expect(prevBar.some((v, i) => !close(v, want[i]))).toBe(true)
  })
})

describe('W3N-D1d — k BARS back, a skipped bar holding the last run\'s value: any k, any local, both builds', () => {
  const cap = CAP('rddt')
  const bars = barsOf(cap.bars.rows)
  const UP = bars.map((b) => b.c > b.o)
  const SRC = (...lines) => ['//@version=6', 'indicator("t", overlay = true, max_labels_count = 500)', ...lines].join('\n')
  const back = (x, k, ran = UP) => { let last = NaN; const held = x.map((v, i) => { if (ran[i]) last = v; return last }); return x.map((_, i) => (ran[i] && i >= k ? held[i - k] : NaN)) }
  const cl2 = bars.map((b) => b.c * 2)
  // ⭐ (engine 133) ⚰️ every offset past 10, and every local below, was refused by name: the rule is captured for any of them
  // (`hist-check-1` … `-8`; k = 0 … 64 in `historyPerRun.test.js`)
  it.each([11, 13, 64])('x[%i], in both builds', (k) => {
    const body = ['float p = na', 'if close > open', '    x = close * 2', `    p := x[${k}]`, 'plot(p)']
    const want = back(cl2, k)
    for (const draws of [true, false]) {
      const got = run(SRC(...body), bars, draws)
      expect(got.refused, got.why).toBeUndefined()
      expect(offBars(want, got.plot).slice(0, 3)).toEqual([])
    }
    expect(offBars(cl2.map((_, i) => (UP[i] && i >= k ? cl2[i - k] : NaN)), want).length, 'the chart\'s own bar would be another number').toBeGreaterThan(100)
  })
  const sma3 = perRun('ta.sma(close, 3)', UP, bars)
  const hi3 = perRun('ta.highest(close, 3)', UP, bars)
  it.each([
    ['read in a nested block', ['if close > open', '    x = close * 2', '    if volume > 0', '        label.new(bar_index, x[1], "x")'], back(cl2, 1)],
    ['read in one arm of ?:', ['if close > open', '    x = close * 2', '    label.new(bar_index, high > low ? x[1] : na, "x")'], back(cl2, 1)],
    ['a local carrying its own history', ['if close > open', '    x = ta.highest(close, 3)', '    label.new(bar_index, x[1], "x")'], back(hi3, 1)],
    ['a local carrying an average', ['if close > open', '    x = ta.sma(close, 3)', '    label.new(bar_index, x[1], "x")'], back(sma3, 1)],
    ['a local built from another local\'s past', ['if close > open', '    w = close * 2', '    x = w[1] + 1', '    label.new(bar_index, x[1], "x")'], back(back(cl2, 1).map((v) => v + 1), 1)],
    // (a v6 `bool` is `false` before its history begins, never missing: `vw-v6-bool-history-bar0-*`, `hist-check-603`)
    ['a bool local', ['if close > open', '    x = close > 1', '    label.new(bar_index, x[1] ? 1 : 0, "x")'], UP.map((u, i) => (u ? (i > UP.indexOf(true) ? 1 : 0) : NaN))],
  ])('%s: every label', (_n, body, want) => {
    const got = run(SRC(...body, 'plot(close)').replace(/, "x"\)/, ', str.tostring(bar_index))'), bars, true)
    expect(got.refused, got.why).toBeUndefined()
    expect(got.labels.length).toBeGreaterThan(100)
    expect(got.labels.filter(([y, t]) => offBars([want[Number(t)]], [y]).length).slice(0, 3)).toEqual([])
  })
  it('in one arm of ?: in the plot build', () => {
    const ran = bars.map((b, i) => UP[i] && b.v > 5e6)
    const got = run(SRC('float p = na', 'if close > open', '    x = close * 2', '    p := volume > 5e6 ? x[1] : na', 'plot(p)'), bars, false)
    expect(offBars(back(cl2, 1).map((v, i) => (ran[i] ? v : NaN)), got.plot).slice(0, 3)).toEqual([])
    expect(ran.filter(Boolean).length).toBeGreaterThan(20)
    expect(ran.filter((r, i) => !r && UP[i]).length).toBeGreaterThan(20)
  })
  it('in a function body: the call\'s own bars', () => {
    for (const draws of [false, true]) {
      const got = run(SRC('f(c) =>', '    float p = na', '    if c', '        x = close * 2', '        p := x[1]', '    p', 'plot(f(close > open))'), bars, draws)
      expect(got.refused, got.why).toBeUndefined()
      expect(offBars(back(cl2, 1), got.plot).slice(0, 3), `objectsInRun=${draws}`).toEqual([])
    }
  })
})
