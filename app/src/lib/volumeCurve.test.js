// The browser mirror of api/services/screener/volume_curve.py. These pin the same cases
// tests/test_screener_volume_curve.py pins, so the chart header and the screener cannot
// drift apart on what "volume vs usual by now" means.
import { describe, expect, it } from 'vitest'
import { etParts, formatRvol, formatRvolLive, knotShareAt, liveShare, rvolByNow, rvolForSymbol, rvolLive, rvolRth, rvolTooltip, shareAt } from './volumeCurve'

const LINEAR = Array.from({ length: 391 }, (_, m) => m / 390)

describe('shareAt', () => {
  it('is blank for the first 15 minutes and linear-reads the curve after', () => {
    expect(shareAt(LINEAR, 14.9)).toBeNull()
    expect(shareAt(LINEAR, 15)).toBeCloseTo(15 / 390, 9)
    expect(shareAt(LINEAR, 72.5)).toBeCloseTo(72.5 / 390, 9)
  })
  it('scales an early close to its own length and holds at the close', () => {
    expect(shareAt(LINEAR, 105, 210)).toBeCloseTo(195 / 390, 9)
    expect(shareAt(LINEAR, 500, 210)).toBeCloseTo(1, 9)
  })
  it('refuses a malformed curve', () => {
    expect(shareAt(null, 60)).toBeNull()
    expect(shareAt(LINEAR.slice(1), 60)).toBeNull()
  })
})

describe('etParts', () => {
  it('reads the ET wall clock in both DST regimes', () => {
    expect(etParts(new Date('2026-08-24T14:42:00Z'))).toEqual({ ymd: '2026-08-24', minutes: 10 * 60 + 42 })
    expect(etParts(new Date('2026-01-15T15:42:00Z'))).toEqual({ ymd: '2026-01-15', minutes: 10 * 60 + 42 })
  })
})

describe('liveShare', () => {
  const payload = (session) => ({ curve: LINEAR, session, suppress_first_min: 15, full_session_min: 390 })
  const REGULAR = { date: '2026-08-24', open_min: 570, close_min: 960 }
  it('reads minutes since the open from the ET clock', () => {
    expect(liveShare(payload(REGULAR), new Date('2026-08-24T14:42:00Z'))).toBeCloseTo(72 / 390, 9)
  })
  it('is blank before 09:45, before the open, on another day, or with no curve/session', () => {
    expect(liveShare(payload(REGULAR), new Date('2026-08-24T13:40:00Z'))).toBeNull()   // 09:40
    expect(liveShare(payload(REGULAR), new Date('2026-08-24T12:00:00Z'))).toBeNull()   // 08:00
    expect(liveShare(payload(REGULAR), new Date('2026-08-25T14:42:00Z'))).toBeNull()   // stale payload
    expect(liveShare(payload(null), new Date('2026-08-24T14:42:00Z'))).toBeNull()
    expect(liveShare({ ...payload(REGULAR), curve: null }, new Date('2026-08-24T14:42:00Z'))).toBeNull()
    expect(liveShare(null)).toBeNull()
  })
  it('scales a half-day to its own close', () => {
    const half = { date: '2025-11-28', open_min: 570, close_min: 780 }
    // 12:00 EST = 17:00Z, minute 150 of 210
    expect(liveShare(payload(half), new Date('2025-11-28T17:00:00Z'))).toBeCloseTo((150 * 390) / 210 / 390, 9)
  })
})

describe('rvolByNow', () => {
  it('is today over the usual volume by now, 2 dp', () => {
    expect(rvolByNow(1_000_000, 2_000_000, 72 / 390)).toBe(2.71)
  })
  it('refuses any missing or non-positive input', () => {
    for (const args of [[0, 1, 0.5], [1, 0, 0.5], [1, 1, 0], [null, 1, 0.5], [1, undefined, 0.5], [1, 1, null]]) {
      expect(rvolByNow(...args)).toBeNull()
    }
  })
})


// ── APPROACH B — the symbol's OWN curve (79 knot shares) ───────────────────────
// Mirrors tests/test_screener_volume_curve_per_ticker.py and the live tier's rows.
const LIN_KNOTS = Array.from({ length: 79 }, (_, k) => k / 78)
const FRONT_KNOTS = Array.from({ length: 79 }, (_, k) => Math.min(1, k / 39))
const REG = { date: '2026-08-24', open_min: 570, close_min: 960 }
const AT_1042 = new Date('2026-08-24T14:42:00Z')
const withKnots = (ticker_knots, over = {}) => ({
  curve: LINEAR, session: REG, suppress_first_min: 15, full_session_min: 390, bar_min: 5, ticker_knots, ...over,
})

describe('knotShareAt', () => {
  it('reads the knots like shareAt reads the minute curve, with the same suppression and early-close scaling', () => {
    expect(knotShareAt(LIN_KNOTS, 72)).toBeCloseTo(72 / 390, 9)
    expect(knotShareAt(LIN_KNOTS, 14.9)).toBeNull()
    expect(knotShareAt(LIN_KNOTS, 105, 210)).toBeCloseTo(195 / 390, 9)
    expect(knotShareAt(LIN_KNOTS, 500, 210)).toBeCloseTo(1, 9)
    expect(knotShareAt(FRONT_KNOTS, 72)).toBeCloseTo(14.4 / 39, 9)
  })
  it('refuses malformed knots', () => {
    expect(knotShareAt(null, 60)).toBeNull()
    expect(knotShareAt(LIN_KNOTS.slice(1), 60)).toBeNull()
    expect(knotShareAt(LINEAR, 60)).toBeNull()        // a 391-minute curve is not knots
  })
})

describe('liveShare(payload, now, sym)', () => {
  it("uses the symbol's own curve when the payload carries one", () => {
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }), AT_1042, 'nvda')).toBeCloseTo(14.4 / 39, 9)
  })
  it('reads the market curve for a symbol without its own, and with no symbol', () => {
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }), AT_1042, 'AAPL')).toBeCloseTo(72 / 390, 9)
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }), AT_1042)).toBeCloseTo(72 / 390, 9)
    expect(liveShare(withKnots(undefined), AT_1042, 'NVDA')).toBeCloseTo(72 / 390, 9)
  })
  it("is blank before 09:45 and without the market curve, even with the symbol's own", () => {
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }), new Date('2026-08-24T13:44:00Z'), 'NVDA')).toBeNull()
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }, { curve: null }), AT_1042, 'NVDA')).toBeNull()
    expect(liveShare(withKnots({ NVDA: FRONT_KNOTS }, { session: null }), AT_1042, 'NVDA')).toBeNull()
  })
  it("scales a half-day for the symbol's own curve too", () => {
    const half = withKnots({ NVDA: LIN_KNOTS }, { session: { date: '2025-11-28', open_min: 570, close_min: 780 } })
    expect(liveShare(half, new Date('2025-11-28T17:00:00Z'), 'NVDA')).toBeCloseTo(150 / 210, 9)
  })
})

describe('rvolForSymbol + formatRvol', () => {
  it('is today over the usual volume by now for THAT symbol', () => {
    const p = withKnots({ NVDA: FRONT_KNOTS })
    expect(rvolForSymbol(p, 'NVDA', 3_000_000, 2_000_000, AT_1042)).toBe(4.06)
    expect(rvolForSymbol(p, 'AAPL', 3_000_000, 2_000_000, AT_1042)).toBe(8.13)
    expect(rvolForSymbol(p, 'NVDA', 3_000_000, null, AT_1042)).toBeNull()
  })
  it('formats every RVOL the same way', () => {
    expect(formatRvol(4.06)).toBe('4.1x')
    expect(formatRvol(null)).toBeNull()
    expect(formatRvol(Number.NaN)).toBeNull()
  })
})

describe('rvolLive (RVOL ONE DEFINITION)', () => {
  const LIN = Array.from({ length: 391 }, (_, m) => m / 390)
  const P = { curve: LIN, session: { date: '2026-11-30', open_min: 570, close_min: 960 },
    suppress_first_min: 15, full_session_min: 390, bar_min: 5, ticker_rth_avg: { AAA: 1_000_000 } }
  const CLOSE = Date.UTC(2026, 10, 30, 21, 0) / 1000                 // 16:00 ET
  it('at 16:00 it is today\'s regular-hours total over the average regular-hours total', () => {
    const r = rvolLive(P, 'AAA', { rth_vol: 1_250_000, rth_through: CLOSE, rvol_approx: false, volume: 5e9 },
      2e9, new Date('2026-11-30T21:30:00Z'))
    expect(r).toEqual({ value: 1.25, approx: false, reason: null })
  })
  it('a proven zero is 0.0x, not a blank', () => {
    expect(rvolLive(P, 'AAA', { rth_vol: 0, rth_through: CLOSE, rvol_approx: false }, 1, new Date()).value).toBe(0)
  })
  it('the fallback is flagged, and formatted with "≈"', () => {
    const r = rvolLive(P, 'BBB', { volume: 2_000_000, rvol_approx: true }, 2_000_000, new Date('2026-11-30T21:30:00Z'))
    expect(r).toEqual({ value: 1, approx: true, reason: 'feed' })
    expect(formatRvolLive(r)).toBe('≈1.0x')
    expect(rvolTooltip(r)).toMatch(/approximate: name not on the live feed/)
  })
  it('never divides by a missing level or share', () => {
    expect(rvolRth(10, 0, 0.5)).toBeNull()
    expect(rvolRth(10, 100, null)).toBeNull()
    expect(rvolRth(-1, 100, 0.5)).toBeNull()
  })
})
