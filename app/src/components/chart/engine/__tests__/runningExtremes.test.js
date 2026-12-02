// app/src/components/chart/engine/__tests__/runningExtremes.test.js
//
// ─── ⭐⭐ E1 (2026-12-02) — RUNNING EXTREMES AND THE ANCHORED RUNNING TOTAL: NO LOOKBACK WINDOW ──────────────────
//
// The 2026-12-01/02 capability sweeps: "the all-time high", "the highest volume ever" and "the anchored VWAP from the
// all-time high" were refused `budget:lookback` (a window of the whole history), and a window that long is blank until
// its last bar anyway. `cummax(x)` / `cummin(x)` are the highest / lowest so far over the loaded history and
// `cumSince(x, cond)` the running total since the last bar `cond` was true: no window, so they work on any history
// length. What these rails hold:
//   * the values, against the definition written out by hand (including every `na` rule);
//   * NO LOOK-AHEAD: every bar computed incrementally (the history up to that bar only) equals the whole-series value;
//   * the warm-up is honest: blank before it is defined (no finite input yet / no anchor yet), never a number;
//   * the budget charges them nothing, so the asks that were refused now pass, and a window of the whole history
//     still refuses;
//   * the containment: tagged so a pane discloses the bar count and every comparing consumer refuses them.
import { describe, it, expect } from 'vitest'
import { parseFormula, TABLE, requirementNotesOf, hostAdmissible } from '../ast/parse.js'
import { interpret, maxLookback, FN } from '../ast/interpret.js'
import { checkBudget } from '../ast/budget.js'
import { ANCHOR_RESET_CALLS, RUNNING_TOTAL_CALLS, RUNNING_EXTREME_CALLS, barIndexVerdict } from '../ast/barIndexShift.js'

const N = 160
const T0 = Date.UTC(2024, 0, 2) / 1000
const BARS = Array.from({ length: N }, (_, i) => {
  const c = 100 + 12 * Math.sin(i / 9) + 0.05 * i
  return { t: T0 + i * 86400, o: c - 0.3, h: c + 1 + (i % 4) * 0.25, l: c - 1 - (i % 3) * 0.2, c, v: 1000 + ((i * 7919) % 613) }
})
// a series with holes: `na` highs on a few bars (a bar that has no print)
const HOLED = BARS.map((b, i) => (i === 0 || i === 1 || i === 37 || i === 90 ? { ...b, h: NaN } : b))

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const run = (src, bars = BARS) => Array.from(interpret(P(src), bars, {}, undefined, undefined, { tf: 'D' }))
const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || a === b

function byHandExtreme(xs, higher) {
  const out = []
  let best = NaN
  for (const v of xs) {
    if (!Number.isFinite(v)) { out.push(NaN); continue }
    if (Number.isNaN(best) || (higher ? v > best : v < best)) best = v
    out.push(best)
  }
  return out
}

/** No look-ahead: the value at bar i, computed from the history up to bar i alone, is the whole-series value. */
function incrementalEqualsWhole(src, bars = BARS) {
  const whole = run(src, bars)
  for (let i = 0; i < bars.length; i++) {
    const upTo = run(src, bars.slice(0, i + 1))
    expect(same(upTo[i], whole[i]), `${src} at bar ${i}: incremental ${upTo[i]} vs whole ${whole[i]}`).toBe(true)
  }
  return whole
}

describe('cummax / cummin: the highest / lowest so far, no window', () => {
  it('is the running extreme written out by hand', () => {
    expect(run('cummax(high)')).toEqual(byHandExtreme(BARS.map((b) => b.h), true))
    expect(run('cummin(low)')).toEqual(byHandExtreme(BARS.map((b) => b.l), false))
    expect(run('cummax(volume)')).toEqual(byHandExtreme(BARS.map((b) => b.v), true))
  })

  it('warm-up is honest: na before the first finite input, na ON an na bar, the extreme held across it', () => {
    const got = run('cummax(high)', HOLED)
    expect(Number.isNaN(got[0]) && Number.isNaN(got[1])).toBe(true)          // no finite high yet: blank, never 0
    expect(got[2]).toBe(HOLED[2].h)                                            // defined from the first finite high
    expect(Number.isNaN(got[37]) && Number.isNaN(got[90])).toBe(true)        // a hole draws nothing
    expect(got[38]).toBe(Math.max(got[36], HOLED[38].h))                      // and is held across, not reset
    expect(got).toEqual(byHandExtreme(HOLED.map((b) => b.h), true))
  })

  it('NO LOOK-AHEAD: bar by bar on its own history equals the whole series', () => {
    incrementalEqualsWhole('cummax(high)')
    incrementalEqualsWhole('cummin(low)')
    incrementalEqualsWhole('cummax(high)', HOLED)
  })

  it('never decreases (cummax) / never increases (cummin) across finite bars', () => {
    const hi = run('cummax(high)'), lo = run('cummin(low)')
    for (let i = 1; i < N; i++) { expect(hi[i]).toBeGreaterThanOrEqual(hi[i - 1]); expect(lo[i]).toBeLessThanOrEqual(lo[i - 1]) }
  })
})

describe('cumSince: the running total since the last bar a condition was true', () => {
  const COND = 'high >= cummax(high)'
  it('restarts on every anchor bar (that bar included), na before the first', () => {
    const cond = run(COND)
    const got = run(`cumSince(volume, ${COND})`)
    let total = NaN
    for (let i = 0; i < N; i++) {
      if (cond[i] !== 0 && Number.isFinite(cond[i])) total = 0
      if (!Number.isNaN(total)) total += BARS[i].v
      expect(same(got[i], total), `bar ${i}`).toBe(true)
    }
  })

  it('warm-up is honest: blank until the condition has fired', () => {
    const first = BARS.findIndex((b) => b.c > 112)
    expect(first).toBeGreaterThan(0)
    // off the listing the anchored-sum withholding blanks the bars before the first anchor; FROM the listing (no
    // withholding) and in the kernel itself the total must be blank there too: a total from no anchor is not known
    const kernel = Array.from(FN.cumSince(Float64Array.from(BARS.map((b) => b.c)), Float64Array.from(BARS.map((b) => (b.c > 112 ? 1 : 0)))))
    const fromListing = Array.from(interpret(P('cumSince(close, close > 112)'), BARS, {}, undefined, undefined, { tf: 'D', historyFromListing: true }))
    for (const got of [run('cumSince(close, close > 112)'), fromListing, kernel]) {
      for (let i = 0; i < first; i++) expect(Number.isNaN(got[i]), `bar ${i}`).toBe(true)
      expect(got[first]).toBe(BARS[first].c)
    }
  })

  it('NO LOOK-AHEAD: bar by bar on its own history equals the whole series', () => {
    incrementalEqualsWhole(`cumSince(volume, ${COND})`)
    incrementalEqualsWhole('cumSince(close, crossOver(close, sma(close, 20)))')
  })
})

describe('the asks the sweep refused now build, with no lookback window', () => {
  const ASKS = {
    'all-time high': 'cummax(high)',
    'distance from the all-time high, %': '100 * (close / cummax(high) - 1)',
    'highest volume ever': 'volume >= cummax(volume)',
    'anchored VWAP from the all-time high': 'vwapAnchor((high + low + close) / 3, high >= cummax(high), volume)',
    'volume since the all-time high': 'cumSince(volume, high >= cummax(high))',
  }
  for (const [ask, src] of Object.entries(ASKS)) {
    it(`${ask}: inside the budget, defined, and no look-ahead`, () => {
      const ast = P(src)
      expect(maxLookback(ast)).toBe(0)
      expect(checkBudget(ast, null).ok).toBe(true)
      const col = incrementalEqualsWhole(src)
      expect(col.some((v) => Number.isFinite(v)), ask).toBe(true)
    })
  }

  it('a window of the whole history is still refused (the cap did not move)', () => {
    const r = checkBudget(P('highest(high, 5000)'), null)
    expect(r.ok).toBe(false)
    expect(r.guard).toBe('budget:lookback')
  })
})

describe('the containment: disclosed on a pane, refused where values are compared', () => {
  it('cummax / cummin carry their own tag, with a member sentence naming the bar count', () => {
    const tag = TABLE._requirement_tags.extreme_dependent
    expect(tag.calls).toEqual(['cummax', 'cummin'])
    for (const c of ['screener', 'sweep', 'alert', 'share', 'listing']) expect(tag.refused_by).toContain(c)
    expect(tag.accepted_by).toEqual(['pane'])
    const notes = requirementNotesOf(TABLE)
    expect(notes.extreme_dependent.names).toEqual(['cummax', 'cummin'])
    expect(notes.extreme_dependent.memberNote).toMatch(/<bars> bars here/)
    expect(notes.extreme_dependent.memberNote).toMatch(/all-time value/)
  })

  it('an extreme is never a running total: under Pine\'s meaning off the listing it never cancels, it is withheld', () => {
    expect(RUNNING_TOTAL_CALLS).toEqual(['cum'])
    expect(RUNNING_EXTREME_CALLS).toEqual(['cummax', 'cummin'])
    // `cum(x) - cum(x)[5]` cancels its unseen constant; an extreme's difference does not, and is not served
    expect(barIndexVerdict(P('cum(close) - cum(close)[5]')).cls).toBe('inv')
    expect(barIndexVerdict(P('cummax(close) - cummax(close)[5]')).cls).toBe('dep')
    expect(barIndexVerdict(P('cummin(low)')).cls).toBe('dep')
  })

  it('cumSince is an anchored sum, with the anchored VWAP', () => {
    expect(ANCHOR_RESET_CALLS).toContain('cumSince')
    expect(TABLE._requirement_tags.anchor_dependent.refused_by).toContain('screener')
  })

  it('all three are pane-admissible and declare no window', () => {
    const host = hostAdmissible(TABLE)
    for (const name of ['cummax', 'cummin', 'cumSince']) {
      expect(host.has(name), name).toBe(true)
      expect(TABLE.functions[name].lookback).toBe('series')
    }
  })
})
