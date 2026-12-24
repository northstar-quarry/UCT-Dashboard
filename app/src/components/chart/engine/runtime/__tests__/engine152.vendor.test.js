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
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import path from 'node:path'
import { gradeCapture, loadCapture, HARNESS_DIR } from '../../__tests__/vendorHarness/harness'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'

beforeAll(() => { vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1'); __permitRuntimePaneForTests(true); __allowEveryRuntimeScriptForTests(true) })
afterAll(() => { vi.unstubAllEnvs(); __permitRuntimePaneForTests(null); __allowEveryRuntimeScriptForTests(null) })

describe('TradingView readings', () => {
  it.each([['443', 21], ['444', 19], ['445', 14], ['446', 6], ['447', 21], ['449', 10], ['452', 11]])('hist-check-%s: every line on every bar', (n, lines) => {
    const c = loadCapture(path.join(HARNESS_DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`))
    const g = gradeCapture(c.capture || c, {})
    expect(g.verdict.plots).toHaveLength(lines)
    expect(g.verdict.plots.filter((p) => p.verdict !== 'MATCH').map((p) => [p.title, p.reason])).toEqual([])
  }, 60000)
})
