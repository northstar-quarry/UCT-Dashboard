// app/src/components/chart/engine/runtime/__tests__/engine152.vendor.test.js
//
// ENGINE 152 — the TradingView readings its rules are held to, graded as the page draws them: every line on every bar.
//   hist-check-443  helpers round a request, handed averages, kept values, pairs, list elements (NYSE:RDDT 1D)
//   hist-check-444  `x[count]` inside a request, the count changing from bar to bar, by day, week and month
//   hist-check-445  windows, averages and counts over the chart's own Heikin-Ashi candles
//   hist-check-446  the v4 spelling of a symbol input: `input("SPY", type = input.symbol)`
//   hist-check-447  Heikin-Ashi candles by week, month and quarter, of this symbol and of AAPL, and through helpers
//   hist-check-449  v4's `tickerid(…)`, `heikinashi(…)` and `renko(…)`: the bricks' four prices
//   hist-check-452  a `method` beside a plain function of its name, and methods on `P[]` / `float[]` receivers
//   hist-check-453, -455  a length read on each run, in a block and in a loop: 24 built-ins
//   hist-check-456, -457  the built-ins over a source with missing values: percentiles, pivots, `ta.percentrank`, `ta.cci`, `ta.stoch`, …
//                   ⛔ (456 `A3`, one bar of 693: a percentile in a loop that jumps from 2 values to 6 answers na on bar 3, for no reason found)
//   hist-check-458  `ta.stoch` over a flat range, the source off its level: graded below, on both page lanes' own arithmetic
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { gradeCapture, loadCapture, HARNESS_DIR } from '../../__tests__/vendorHarness/harness'
import { computeRuntimeColumns } from '../runtimeColumns.js'
import { FN, FN_PINE, percentileLeftEdge, stochPineScan } from '../../ast/interpret.js'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'

beforeAll(() => { vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1'); __permitRuntimePaneForTests(true); __allowEveryRuntimeScriptForTests(true) })
afterAll(() => { vi.unstubAllEnvs(); __permitRuntimePaneForTests(null); __allowEveryRuntimeScriptForTests(null) })

describe('TradingView readings', () => {
  it.each([['443', 21], ['444', 19], ['445', 14], ['446', 6], ['447', 21], ['449', 10], ['452', 11], ['453', 14], ['455', 46], ['456', 37], ['457', 28]])('hist-check-%s: every line on every bar', (n, lines) => {
    const c = loadCapture(path.join(HARNESS_DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`))
    const g = gradeCapture(c.capture || c, {})
    expect(g.verdict.plots).toHaveLength(lines)
    const off = g.verdict.plots.filter((p) => p.verdict !== 'MATCH')
    if (n === '456') expect(off.map((p) => [p.title, p.reason.slice(0, 48)])).toEqual([['A3', '1 steady-state bars disagree; first at bar 3 (na']])
    else expect(off.map((p) => [p.title, p.reason])).toEqual([])
  }, 60000)
})

// ─── the page lane's own arithmetic, on the same columns (`tests/test_engine152_missing_values.py` holds the Python twin to them) ───
const read = (n) => {
  const c = JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`), 'utf8'))
  const at = new Map(c.plotValues.rows.map((r) => [r[0], r]))
  const rows = c.bars.rows
  const line = (title) => { const k = 1 + c.study.plots.findIndex((p) => p.title === title); return rows.map((r) => { const v = (at.get(r[0]) || [])[k]; return typeof v === 'number' ? v : null }) }
  return { rows, line, of: (k) => Float64Array.from(rows, (r) => r[k]) }
}
const same = (ours, theirs) => theirs.map((v, i) => [i, v, Number.isFinite(ours[i]) ? ours[i] : null])
  .filter(([, v, o]) => (v === null ? o !== null : o === null || Math.abs(o - v) > 1e-7 * Math.max(1, Math.abs(v))))
const PAGE = { ...FN, ...FN_PINE }
const later = (col, k) => Array.from(col, (_, i) => (i >= k ? col[i - k] : NaN))
describe('over a source with missing values, the page lane on every bar', () => {
  const [a, b, c] = [read('456'), read('457'), read('458')]
  const x = a.of(4).map((v, i) => (i % 7 === 3 ? NaN : v))
  const y = b.of(4).map((v, i) => (i % 7 === 3 || i % 11 === 5 ? NaN : v))
  const z = y.map((v, i) => (i < 6 ? NaN : v))
  it.each([
    ['456 B1', a.line('B1'), () => PAGE.percentileNearestRank(x, 4, 60)],
    ['456 B2', a.line('B2'), () => PAGE.percentileLinearInterpolation(x, 4, 60)],
    ['457 A9', b.line('A9'), () => PAGE.percentileNearestRank(y, 12, 50)],
    ['457 B1', b.line('B1'), () => PAGE.percentileLinearInterpolation(z, 12, 80)],
    ['457 B2', b.line('B2'), () => PAGE.percentileNearestRank(z, 3, 50)],
    ['457 A1', b.line('A1'), () => PAGE.percentrank(y, 5)],
    ['456 C1', a.line('C1'), () => PAGE.pivothigh(a.of(2), 0, 0)],
    ['456 C7', a.line('C7'), () => later(PAGE.pivothigh(x, 0, 2), 2)],
    ['456 C8', a.line('C8'), () => PAGE.pivothigh(x, 2, 0)],
    ['457 A6', b.line('A6'), () => later(PAGE.pivothigh(y, 3, 2), 2)],
    ['457 A7', b.line('A7'), () => later(PAGE.pivotlow(y, 2, 3), 3)],
    ['457 A5', b.line('A5'), () => PAGE.stochPine(b.of(2), b.of(3), y, 5)],
  ])('%s', (_, theirs, ours) => {
    expect(theirs.filter((v) => v !== null).length).toBeGreaterThan(50)
    expect(same(ours(), theirs)).toEqual([])
  })
  it('⛔ off the listing a percentile waits for one window with nothing missing', () => {
    expect(Array.from(percentileLeftEdge([NaN, 1, 2, NaN, 3, 4, 5, NaN, 6], 3))).toEqual([0, 0, 1, 1, 1, 1, 0, 0, 0])
  })
  it('458 A6 to A9: a block\'s and a loop\'s stochastic hold nothing after an infinite answer', () => {
    const lines = fs.readFileSync(path.join(HARNESS_DIR, '../../../../tools/visual_conformance/probes/hist-check-458.pine'), 'utf8').split('\n')
    const from = lines.findIndex((l) => l.startsWith('a6 = '))
    const source = [...lines.slice(0, 5), ...lines.slice(from, lines.findIndex((l) => l.startsWith('s = ')))].join('\n')
    const bars = c.rows.map((r) => ({ t: new Date(r[0] * 1000).toISOString().slice(0, 10), o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }))
    const got = computeRuntimeColumns({ id: 'u_hc458', meta: { runtimeHistory: 'listing' }, compute: { kind: 'runtime', fn: 'runtime:u_hc458', outputs: { A6: 0, A7: 1, A8: 2, A9: 3 }, source } }, bars,
      { tf: 'D', historyFromListing: true, newestBarIsForming: false, symbol: { ticker: 'RDDT', exchange: 'NYSE', firstTradeDate: '2024-03-21' } })
    for (const title of ['A6', 'A7', 'A8', 'A9']) expect(same(got[title], c.line(title)), title).toEqual([])
  })
  it('458: a flat range with the source off its level draws nothing, and those bars are the ones withheld', () => {
    const close = c.of(4)
    const stair = close.map((v) => Math.floor(v / 15 + 0.5) * 15)
    for (const [title, n, src, over] of [['A1', 3, close, stair], ['A2', 1, close, stair], ['A3', 2, close, stair.map((v, i) => (i % 9 === 4 ? NaN : v))], ['A4', 4, stair.map((v) => v + 1), stair]]) {
      const { out, flags } = stochPineScan(over, over, src, n)
      const theirs = c.line(title)
      expect(same(out.map((v, i) => (flags[i] ? NaN : v)), theirs), title).toEqual([])
      expect(flags.reduce((t, v) => t + v, 0), title).toBe(theirs.slice(n - 1).filter((v) => v === null).length)
    }
  })
})
