// app/src/components/chart/engine/ast/lookbackClassCost.test.js
//
// ─── ⭐⭐ E1b (2026-12-02): WHAT THE REACH CLASS COSTS, MEASURED EVERY RUN ─────────────────────────
//
// `budget.js::LOOKBACK_CAP` gives a tree with no running value and no superlinear reducer the reach
// class's cap (4,600) instead of the recurrence class's (960). That is safe only if reading further back
// costs a bounded multiple of what today's cap already admits, on the browser lane. This file holds it:
//
//   1. THE BENCHMARK (the brief's rail): typical reach-class trees over the newest 5,000 daily bars of a
//      committed capture. Today's median at 960 is the reference; at the reach cap (and at the window that
//      maximises window work, half the bars) the median compute stays within 5x of it and every tree well
//      under the runtime lane's per-run budget (`RUNTIME_PANE_TIME_BUDGET_MS`, the documented member
//      timeout), a quarter of it.
//   2. THE DECLARATION IS HONEST: every windowed manifest entry that does NOT declare
//      `windowWork: "superlinear"` is measured on the alert and sweep window's shape (`lookback + 400`
//      bars, `indicator_alert_evaluator.bars_wanted`): a window 4.8x deeper costs at most 8x, so its work
//      a bar is linear in its window. Window-squared work costs ~23x there, so an undeclared quadratic
//      entry fails here BY NAME before a member's chart finds it.
//   3. THE RECURRENCE CLASS IS UNCHANGED: its cap is the ruling's number and the ruling's arithmetic holds.
//
// ⚠️ WALL-CLOCK, SO EVERY NUMBER IS A MINIMUM OVER RUNS AND EVERY THRESHOLD A RATIO with a floor: a busy
// runner slows both sides. The readings go to stdout for the PR record.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import TABLE from './closedTable.json'
import { parseFormula, RECURRENCES, MULTI_STATES, SUPERLINEAR_WINDOWS } from './parse'
import { interpret, maxLookback, MAX_RECURRENCE_STEPS } from './interpret'
import {
  DEFAULT_BUDGET, LOOKBACK_CAP, LOOKBACK_CLASS, SERVER_WINDOW_BARS, WINDOW_PREFIX_BARS, checkBudget, lookbackClass,
} from './budget'
import { RUNTIME_PANE_TIME_BUDGET_MS } from '../runtime/runtimeColumns'

const ROOT = (() => {
  let dir = process.cwd()
  for (;;) {
    if (fs.existsSync(path.join(dir, 'tests', 'fixtures'))) return dir
    const up = path.dirname(dir)
    if (up === dir) throw new Error('lookbackClassCost: repo root not found')
    dir = up
  }
})()
const SERIES = path.join(ROOT, 'tests', 'fixtures', 'vendor', 'harness', 'vw-deadband-ticks-aapl-1d-2026-09-28.json')
const ROWS = JSON.parse(fs.readFileSync(SERIES, 'utf8')).bars.rows
const REACH = LOOKBACK_CAP[LOOKBACK_CLASS.REACH]
const RECURRENCE = LOOKBACK_CAP[LOOKBACK_CLASS.RECURRENCE]
const barsOf = (rows) => rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))

/** The fastest of `runs` computes after one warm run, in ms. */
function fastest(ast, rows, runs = 5) {
  const bars = barsOf(rows)
  interpret(ast, bars, {}, null, undefined, { tf: 'D' })
  let best = Infinity
  for (let k = 0; k < runs; k++) {
    const b = barsOf(rows)
    const t0 = performance.now()
    interpret(ast, b, {}, null, undefined, { tf: 'D' })
    best = Math.min(best, performance.now() - t0)
  }
  return best
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

/** Typical reach-class trees: a member's moving averages, extremes, offsets, dispersion and ranks. */
const TYPICAL = [
  (w) => `sma(close, ${w})`,
  (w) => `close > sma(close, ${w})`,
  (w) => `highest(high, ${w})`,
  (w) => `(close - lowest(low, ${w})) / (highest(high, ${w}) - lowest(low, ${w}))`,
  (w) => `close - close[${w}]`,
  (w) => `stdev(close, ${w})`,
  (w) => `ema(close, ${w})`,
  (w) => `percentrank(close, ${w})`,
  (w) => `sum(volume, ${w})`,
]

describe('E1b: the reach class reads the chart\'s history at a bounded multiple of today\'s cost', () => {
  it('the newest 5,000 bars exist (the benchmark is not vacuous)', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(SERVER_WINDOW_BARS)
  })

  it('1. a typical reach-class tree at the reach cap costs at most 5x today\'s median at the recurrence cap', () => {
    const rows = ROWS.slice(-SERVER_WINDOW_BARS)
    const half = Math.floor(SERVER_WINDOW_BARS / 2)       // where bars x window peaks
    const at960 = []
    const atReach = []
    const readings = []
    for (const shape of TYPICAL) {
      const deep = parseFormula(shape(REACH)).ast
      expect(lookbackClass(deep), shape(REACH)).toBe(LOOKBACK_CLASS.REACH)
      expect(checkBudget(deep, null).ok, shape(REACH)).toBe(true)
      // what each costs today: refused one bar past the recurrence cap before E1b, so 960 is today's deepest
      const today = fastest(parseFormula(shape(RECURRENCE)).ast, rows)
      const worst = Math.max(fastest(deep, rows), fastest(parseFormula(shape(half)).ast, rows))
      at960.push(today)
      atReach.push(worst)
      readings.push({ tree: shape('w'), ms960: Number(today.toFixed(2)), msReach: Number(worst.toFixed(2)) })
      expect(worst, `${shape(REACH)}: ${worst.toFixed(1)} ms against the member budget`)
        .toBeLessThan(RUNTIME_PANE_TIME_BUDGET_MS / 4)
    }
    const reference = median(at960)
    const deepMedian = median(atReach)
    // eslint-disable-next-line no-console
    console.log('[lookbackClassCost] 5,000 daily bars', JSON.stringify({ median960: reference, medianReach: deepMedian, readings }))
    expect(deepMedian, `median ${deepMedian.toFixed(2)} ms at the reach cap vs ${reference.toFixed(2)} ms at 960`)
      .toBeLessThanOrEqual(5 * Math.max(reference, 1))
  })

  /** A window 4.8x deeper is ~4.8x the work for one pass over the window a bar, ~23x for window squared. */
  const LINEAR_BOUND = 8
  /** Below this a reading is timer and collector noise, not work (a quadratic entry costs hundreds of ms here). */
  const FLOOR_MS = 4

  it('2. every windowed entry that does NOT declare superlinear work is linear in its window (alert-window shape)', () => {
    const RE = /^(?:(\d+)\*)?arg(\d+)$/
    const build = (name, spec, w) => {
      const m = RE.exec(String(spec.lookback))
      const times = m[1] ? Number(m[1]) : 1
      const at = Number(m[2])
      return {
        type: 'call', name,
        args: spec.args.map((type, i) => {
          const role = spec.argRoles[i]
          if (type === 'int') {
            if (i === at) return { type: 'num', value: Math.max(1, Math.floor(w / times)) }
            return { type: 'num', value: role === 'percentage' ? 50 : 2 }
          }
          if (['high', 'low', 'close', 'volume'].includes(role)) return { type: 'series', name: role }
          if (role === 'condition') {
            return { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'series', name: 'open' }] }
          }
          return { type: 'series', name: 'close' }
        }),
      }
    }
    const measured = []
    const failures = []
    for (const [name, spec] of Object.entries(TABLE.functions)) {
      if (!spec || typeof spec !== 'object' || !RE.test(String(spec.lookback))) continue
      if (RECURRENCES[name] || MULTI_STATES[name] || spec.forward || SUPERLINEAR_WINDOWS.has(name)) continue
      let small
      let deep
      try {
        const a = build(name, spec, RECURRENCE)
        const b = build(name, spec, REACH)
        if (maxLookback(b) > REACH) continue
        const rowsA = ROWS.slice(-(maxLookback(a) + WINDOW_PREFIX_BARS))
        const rowsB = ROWS.slice(-(maxLookback(b) + WINDOW_PREFIX_BARS))
        small = fastest(a, rowsA, 5)
        deep = fastest(b, rowsB, 5)
        // a collection pause, or a busy runner, lands on one side: measure the suspect again, longer, before calling it.
        // Three times: a slow spell outlasts one (`aroonUp` read 9.2x in a merge queue and 4x everywhere else); real
        // quadratic work (~23x) stays over the bound however often it is measured.
        for (let again = 0; again < 3 && deep / Math.max(small, FLOOR_MS) > LINEAR_BOUND; again += 1) {
          small = Math.min(small, fastest(a, rowsA, 9))
          deep = Math.min(deep, fastest(b, rowsB, 9))
        }
      } catch (e) {
        if (e && typeof e.guard === 'string' && e.guard.startsWith('resolve:')) continue   // a shape this builder cannot spell
        throw e
      }
      measured.push(name)
      const ratio = deep / Math.max(small, FLOOR_MS)
      if (ratio > LINEAR_BOUND) failures.push(`${name}: ${small.toFixed(1)} ms at ${RECURRENCE}, ${deep.toFixed(1)} ms at ${REACH} (${ratio.toFixed(1)}x)`)
    }
    // eslint-disable-next-line no-console
    console.log(`[lookbackClassCost] ${measured.length} undeclared windowed entries measured`)
    expect(measured.length, 'the sweep measured almost nothing: the builder stopped matching the manifest')
      .toBeGreaterThanOrEqual(30)
    expect(failures, 'an entry whose work grows faster than its window must declare `windowWork: "superlinear"`')
      .toEqual([])
  })

  it('2b. the control: a declared superlinear entry really is superlinear on the same shape', () => {
    // (⚰️ this read `median` until 2026-12-23: this lane keeps its window in order now, and its cost no longer grows with it)
    const tree = (w) => ({ type: 'call', name: 'rci', args: [{ type: 'series', name: 'close' }, { type: 'num', value: w }] })
    const w0 = 100
    const w1 = 400
    // (the fastest of three: a first, cold read of the small one took 66 ms on a busy runner, and 4.3x)
    const small = fastest(tree(w0), ROWS.slice(-(w0 + WINDOW_PREFIX_BARS)), 3)
    const deep = fastest(tree(w1), ROWS.slice(-(w1 + WINDOW_PREFIX_BARS)), 1)
    expect(deep / Math.max(small, 1), `rci: ${small.toFixed(1)} ms -> ${deep.toFixed(1)} ms`)
      .toBeGreaterThan(7 * (w1 / w0) / 4)   // a window 4x deeper: linear would be ~4x, quadratic ~16x
  })

  it('3. the recurrence class is unchanged: the ruling\'s cap, and its arithmetic over the server window', () => {
    expect(RECURRENCE).toBe(DEFAULT_BUDGET.maxLookback)
    expect(RECURRENCE * SERVER_WINDOW_BARS).toBeLessThanOrEqual(MAX_RECURRENCE_STEPS)
    const nested = parseFormula(`accum(close, max(self, close), ${RECURRENCE + 1})`).ast
    expect(lookbackClass(nested)).toBe(LOOKBACK_CLASS.RECURRENCE)
    expect(checkBudget(nested, null)).toMatchObject({ ok: false, guard: 'budget:lookback' })
    expect(REACH).toBe(SERVER_WINDOW_BARS - WINDOW_PREFIX_BARS)
  })
})
