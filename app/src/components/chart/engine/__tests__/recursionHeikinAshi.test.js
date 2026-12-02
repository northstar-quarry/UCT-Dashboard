// app/src/components/chart/engine/__tests__/recursionHeikinAshi.test.js
//
// ─── ⭐⭐ E1 (2026-12-02) — SINGLE-STATE RECURSION IS ALREADY SAFE HERE: TRUE HEIKIN ASHI'S OPEN, PROVED ──────────
//
// The 2026-12-01/02 sweeps found "true Heikin Ashi (recursive open)" and nested `accum` refused. The engine already
// has a safe single-state recursion: `accum(seed, update, warmup)`, where `self` is the PREVIOUS bar's running value
// (never the current or a later one), recomputed from `warmup` bars back on every bar. For a recursion whose start
// stops mattering (Heikin Ashi's open halves the start's error on every step), that windowed restart IS the full
// recursion to double precision once `warmup` steps have run. These rails prove it, value by value, and prove no
// look-ahead (bar by bar on its own history equals the whole series). What stays refused, and where it goes:
//   * nested `accum` (one running value inside another): `unsupported:running-value`, handed to the script lane
//     (`definition_conversation.SCRIPT_LANE_GATES`, railed in tests/test_recursion_heikin_ashi.py);
//   * Heikin Ashi CANDLES: a formula draws lines, not candles, so the named library holds it as `needs_script`.
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../ast/parse.js'
import { interpret, maxLookback } from '../ast/interpret.js'
import { checkBudget } from '../ast/budget.js'

const N = 400
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + 15 * Math.sin(i / 11) + 0.04 * i + 2 * Math.cos(i / 2.3)
  const o = c + 1.5 * Math.sin(i * 1.7)
  return { t: 1_700_000_000 + i * 86400, o, h: Math.max(o, c) + 1 + (i % 5) * 0.2, l: Math.min(o, c) - 1 - (i % 3) * 0.3, c, v: 1000 }
})
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const run = (src, bars = BARS) => Array.from(interpret(P(src), bars, {}, undefined, undefined, { tf: 'D' }))

const W = 64
const HA_CLOSE = '(open + high + low + close) / 4'
const HA_OPEN = `accum((open + close) / 2, (self + (${HA_CLOSE})[1]) / 2, ${W})`

/** Heikin Ashi's open, the full recursion from the first bar, written out by hand. */
function haOpenByHand(bars) {
  const out = []
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) { out.push((bars[0].o + bars[0].c) / 2); continue }
    const p = bars[i - 1]
    out.push((out[i - 1] + (p.o + p.h + p.l + p.c) / 4) / 2)
  }
  return out
}

describe('true Heikin Ashi\'s open is one running value (accum + self)', () => {
  it('is inside the budget and declares its warm-up', () => {
    const ast = P(HA_OPEN)
    expect(checkBudget(ast, null).ok).toBe(true)
    expect(maxLookback(ast)).toBeGreaterThanOrEqual(W)
  })

  it('⭐ equals the full recursion from the first bar, to double precision, on every bar it draws', () => {
    const got = run(HA_OPEN)
    const want = haOpenByHand(BARS)
    let drawn = 0
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(got[i])) continue                  // the warm-up is blank, never a guess
      drawn += 1
      expect(Math.abs(got[i] - want[i]), `bar ${i}: ${got[i]} vs ${want[i]}`).toBeLessThan(1e-9)
    }
    expect(drawn).toBeGreaterThanOrEqual(N - W - 1)
    for (let i = W + 1; i < N; i++) expect(Number.isFinite(got[i]), `bar ${i} drawn`).toBe(true)
  })

  it('⛔ CONTROL: a warm-up too short for the start to stop mattering is NOT the recursion (the rail can fail)', () => {
    const got = run(`accum((open + close) / 2, (self + (${HA_CLOSE})[1]) / 2, 2)`)
    const want = haOpenByHand(BARS)
    const worst = Math.max(...got.map((v, i) => (Number.isFinite(v) ? Math.abs(v - want[i]) : 0)))
    expect(worst).toBeGreaterThan(1e-3)
  })

  it('⭐ NO LOOK-AHEAD: bar by bar on its own history equals the whole series', () => {
    const whole = run(HA_OPEN)
    for (let i = 0; i < N; i += 7) {
      const upTo = run(HA_OPEN, BARS.slice(0, i + 1))
      const a = upTo[i], b = whole[i]
      expect((Number.isNaN(a) && Number.isNaN(b)) || a === b, `bar ${i}: ${a} vs ${b}`).toBe(true)
    }
  })

  it('the rest of the candle follows from it: high and low include the open and close', () => {
    const hi = run(`max(high, max(${HA_OPEN}, ${HA_CLOSE}))`)
    const lo = run(`min(low, min(${HA_OPEN}, ${HA_CLOSE}))`)
    const open = haOpenByHand(BARS)
    for (let i = W + 1; i < N; i++) {
      const close = (BARS[i].o + BARS[i].h + BARS[i].l + BARS[i].c) / 4
      expect(Math.abs(hi[i] - Math.max(BARS[i].h, open[i], close))).toBeLessThan(1e-9)
      expect(Math.abs(lo[i] - Math.min(BARS[i].l, open[i], close))).toBeLessThan(1e-9)
    }
  })
})
