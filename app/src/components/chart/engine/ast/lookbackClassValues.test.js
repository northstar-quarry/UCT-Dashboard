// app/src/components/chart/engine/ast/lookbackClassValues.test.js
//
// ─── ⭐⭐ E1b (2026-12-02): A REACH-CLASS TREE IS RIGHT WHERE ITS LOOKBACK IS MET, BLANK BEFORE ───────
//
// `budget.js::LOOKBACK_CAP` lets a tree with no running value read up to 4,600 bars back. A deeper read
// is only worth having if every number it draws is the number: so each tree below is computed by the
// formula interpreter over the newest 5,000 daily bars of a committed capture and compared, bar by bar,
// with an INDEPENDENT reference written here from the definition (plain loops, no engine code):
//   * on every bar where the tree's own lookback is met (`i >= maxLookback(tree)`), the value is finite
//     and equals the reference;
//   * on every earlier bar it is either blank (NaN) or that same reference value — never a number the
//     reference does not give (a short window passed off as a full one);
//   * and the value at the newest bar does not depend on how much history was fetched: over the alert
//     window (`lookback + 400` bars, `indicator_alert_evaluator.bars_wanted`) it is the 5,000-bar value.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { parseFormula } from './parse'
import { interpret, maxLookback } from './interpret'
import { LOOKBACK_CAP, LOOKBACK_CLASS, HISTORY_WINDOW_BARS, WINDOW_PREFIX_BARS, checkBudget, lookbackClass } from './budget'

const ROOT = (() => {
  let dir = process.cwd()
  for (;;) {
    if (fs.existsSync(path.join(dir, 'tests', 'fixtures'))) return dir
    const up = path.dirname(dir)
    if (up === dir) throw new Error('lookbackClassValues: repo root not found')
    dir = up
  }
})()
const SERIES = path.join(ROOT, 'tests', 'fixtures', 'vendor', 'harness', 'vw-deadband-ticks-aapl-1d-2026-09-28.json')
const ROWS = JSON.parse(fs.readFileSync(SERIES, 'utf8')).bars.rows.slice(-HISTORY_WINDOW_BARS)
const BARS = ROWS.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const REACH = LOOKBACK_CAP[LOOKBACK_CLASS.REACH]
const col = (k) => BARS.map((b) => b[k])

// ── the independent references: the definition, as plain loops ────────────────
const NA = NaN
const windowed = (xs, n, f) => xs.map((_, i) => (i < n - 1 ? NA : f(xs.slice(i - n + 1, i + 1))))
const mean = (w) => w.reduce((a, b) => a + b, 0) / w.length
const REF = {
  sma: (xs, n) => windowed(xs, n, mean),
  sum: (xs, n) => windowed(xs, n, (w) => w.reduce((a, b) => a + b, 0)),
  highest: (xs, n) => windowed(xs, n, (w) => Math.max(...w)),
  lowest: (xs, n) => windowed(xs, n, (w) => Math.min(...w)),
  stdev: (xs, n) => windowed(xs, n, (w) => { const m = mean(w); return Math.sqrt(mean(w.map((x) => (x - m) ** 2))) }),
  back: (xs, k) => xs.map((_, i) => (i < k ? NA : xs[i - k])),
}
const minus = (a, b) => a.map((x, i) => x - b[i])

const CASES = [
  { src: `sma(close, ${REACH})`, ref: () => REF.sma(col('c'), REACH) },
  { src: 'sma(close, 3000)', ref: () => REF.sma(col('c'), 3000) },
  { src: 'highest(high, 2000)', ref: () => REF.highest(col('h'), 2000) },
  { src: `lowest(low, ${REACH})`, ref: () => REF.lowest(col('l'), REACH) },
  { src: 'sum(volume, 2500)', ref: () => REF.sum(col('v'), 2500) },
  { src: 'stdev(close, 1500)', ref: () => REF.stdev(col('c'), 1500) },
  { src: `close - close[${REACH}]`, ref: () => minus(col('c'), REF.back(col('c'), REACH)) },
  { src: 'sma(highest(high, 2000), 2000)', ref: () => REF.sma(REF.highest(col('h'), 2000), 2000) },
  { src: 'highest(high, 1000)[3000]', ref: () => REF.back(REF.highest(col('h'), 1000), 3000) },
]

const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

describe('E1b: reach-class values equal an independent reference where the lookback is met, blank before', () => {
  it('the series is the full window (not vacuous)', () => {
    expect(BARS.length).toBe(HISTORY_WINDOW_BARS)
  })

  for (const { src, ref } of CASES) {
    it(src, () => {
      const tree = parseFormula(src).ast
      const L = maxLookback(tree)
      expect(L, 'the case reaches past the recurrence cap: it is what E1b admits').toBeGreaterThan(LOOKBACK_CAP[LOOKBACK_CLASS.RECURRENCE])
      expect(L).toBeLessThanOrEqual(REACH)
      expect(lookbackClass(tree)).toBe(LOOKBACK_CLASS.REACH)
      expect(checkBudget(tree, null).ok).toBe(true)

      const got = interpret(tree, BARS, {}, null, undefined, { tf: 'D' })
      const want = ref()
      expect(got.length).toBe(BARS.length)
      let answered = 0
      for (let i = 0; i < BARS.length; i++) {
        if (i >= L) {
          expect(Number.isFinite(got[i]), `${src}: bar ${i} is past the lookback (${L}) and must answer`).toBe(true)
          expect(close(got[i], want[i]), `${src}: bar ${i} ${got[i]} vs reference ${want[i]}`).toBe(true)
          answered += 1
        } else if (!Number.isNaN(got[i])) {
          // before the lookback: blank, or the reference's own value — never a short window's number
          expect(Number.isFinite(want[i]), `${src}: bar ${i} answered ${got[i]} where the reference has none`).toBe(true)
          expect(close(got[i], want[i]), `${src}: bar ${i} ${got[i]} vs reference ${want[i]}`).toBe(true)
        }
      }
      expect(answered).toBe(BARS.length - L)

      // the newest bar over the alert window is the newest bar over the whole history
      const alertBars = BARS.slice(-(L + WINDOW_PREFIX_BARS))
      const tail = interpret(tree, alertBars, {}, null, undefined, { tf: 'D' })
      const n = BARS.length - 1
      expect(close(tail[tail.length - 1], got[n]), `${src}: alert window ${tail[tail.length - 1]} vs ${got[n]}`).toBe(true)
    })
  }

  it('one bar past the reach cap is refused, never drawn short', () => {
    const tree = parseFormula(`sma(close, ${REACH + 1})`).ast
    expect(checkBudget(tree, null)).toMatchObject({ ok: false, guard: 'budget:lookback' })
    let guard = null
    try { interpret(tree, BARS, {}, null, undefined, { tf: 'D' }) } catch (e) { guard = e.guard }
    expect(guard).toBe('budget:lookback')
  })
})
