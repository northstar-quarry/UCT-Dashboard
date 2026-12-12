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

const REPO = path.resolve(process.cwd(), '..')
const CAP = (sym) => JSON.parse(fs.readFileSync(path.join(REPO,
  `tests/fixtures/vendor/harness/vw-w3n-draw-block-history-d-${sym}-1d-2026-11-15.json`), 'utf8'))
const R4 = 'runtime:conditional-history'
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

describe('W3N-D1d — only the shape witnessed; every other keeps its refusal by name', () => {
  const cap = CAP('rddt')
  const bars = barsOf(cap.bars.rows).slice(0, 120)
  const SRC = (...lines) => ['//@version=6', 'indicator("t", overlay = true)', ...lines].join('\n')
  const refusal = (...lines) => run(SRC(...lines), bars, true).refused || null
  // ⛔ TradingView reads k BARS back (a skipped bar carries the last run's value). Served at the captured offsets only
  // (1, 2, 3, 5: `condHistoryClaims.json`, graded by condHistoryClaims.test.js); any other is refused by name
  it.each([4, 6, 64])('x[%i] is refused by name in the drawing build, and never answered with the k-th run back in the plot build', (k) => {
    const body = ['float p = na', 'if close > open', '    x = close * 2', `    p := x[${k}]`, 'plot(p)']
    expect(refusal(...body)).toBe(R4)
    let out
    try { out = run(SRC(...body), bars, false) } catch (e) { out = { stopped: e.message } }
    expect(out.refused || out.stopped, JSON.stringify(out).slice(0, 200)).toBeTruthy()
  })
  it.each([
    ['read in a nested block', ['if close > open', '    x = close * 2', '    if volume > 0', '        label.new(bar_index, x[1], "x")']],
    ['read in one arm of ?:', ['if close > open', '    x = close * 2', '    label.new(bar_index, high > low ? x[1] : na, "x")']],
    ['a local carrying its own history', ['if close > open', '    x = ta.highest(close, 3)', '    label.new(bar_index, x[1], "x")']],
    // `ta.sma` alone IS served per run here, so only this gate refuses its `[1]` (no capture shows the two together)
    ['a local carrying a history this lane serves', ['if close > open', '    x = ta.sma(close, 3)', '    label.new(bar_index, x[1], "x")']],
    // the one shape only the history gate stops: the local is built from ANOTHER local's `[1]`, which this reader serves
    ['a local built from another local\'s previous run', ['if close > open', '    w = close * 2', '    x = w[1] + 1', '    label.new(bar_index, x[1], "x")']],
    ['a bool local', ['if close > open', '    x = close > 1', '    label.new(bar_index, x[1] ? 1 : 0, "x")']],
  ])('%s refuses runtime:conditional-history', (_n, body) => {
    expect(refusal(...body)).toBe(R4)
  })
  it('in one arm of ?: the plot build never answers it with a ring that steps only when the arm is taken', () => {
    let out
    try { out = run(SRC('float p = na', 'if close > open', '    x = close * 2', '    p := volume > 2e7 ? x[1] : na', 'plot(p)'), bars, false) } catch (e) { out = { stopped: e.message } }
    expect(out.refused || out.stopped, JSON.stringify(out).slice(0, 200)).toBeTruthy()
  })
  it('in a function body it is never answered with the previous run here: refused, or stopped by name as it runs', () => {
    for (const objectsInRun of [false, true]) {
      let out
      try { out = run(SRC('f(c) =>', '    float p = na', '    if c', '        x = close * 2', '        p := x[1]', '    p', 'plot(f(close > open))'), bars, objectsInRun) } catch (e) { out = { stopped: e.message } }
      expect(out.refused || out.stopped, `objectsInRun=${objectsInRun} ${JSON.stringify(out).slice(0, 200)}`).toBeTruthy()
    }
  })
})
