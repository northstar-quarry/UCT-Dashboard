// WITH NO SESSION RUNNING, THE FRONTIER IS THE VIEW'S LAST CLOSE (2026-12-08, the second review of #4348). On a weekend, a
// holiday and before the open `expectedLatestCompletedBar` returned null and every currentness reader took that as
// "nothing to be stale against": a thin name warmed on Friday at 14:00 (its tail `verified` then) read current all weekend
// and painted without 14:00-16:00. These rails pin the source: the frontier, the ONE currentness rule the store's status
// reads, the cache-paint contract and the paint-eligibility rule, against the real NYSE calendar.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  barsBehindFrontier, expectedBarsBehind, intradayBarCurrentness, isCurrentnessSettled,
  isCacheCurrentForView, isCurrentEnoughForPaint, CURRENTNESS, closedSessionCloseUnix,
} from './marketSession'

/** Unix s of ET wall time (EST: every date below is after 2026-11-01). */
const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000
}
const SAT = et('2026-12-05', 12, 0) * 1000
const FRI_1350 = et('2026-12-04', 13, 50)
const FRI_1555 = et('2026-12-04', 15, 55)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const cur = (o) => intradayBarCurrentness({ tf: '5', pending: true, ...o })

describe('with no session running, a copy is counted at the last bucket before the last close of the view', () => {
  it('weekend, overnight, pre-open, holiday, half day, extended, 60m; the primitive itself keeps its "no expectation"', () => {
    const at = (t, nowSec, session = 'rth', tf = '5') => barsBehindFrontier(t, tf, nowSec * 1000, { session })
    expect(at(FRI_1555, SAT / 1000)).toBe(0)
    expect(at(FRI_1350, SAT / 1000)).toBe(25)
    expect(at(et('2026-12-07', 15, 55), et('2026-12-08', 2, 0))).toBe(0)
    expect(at(et('2026-12-07', 15, 50), et('2026-12-08', 9, 0))).toBe(1)
    expect(at(et('2026-11-25', 15, 55), et('2026-11-26', 12, 0))).toBe(0)
    expect(at(et('2026-11-27', 12, 55), et('2026-11-28', 12, 0))).toBe(0)
    expect(at(et('2026-11-27', 12, 50), et('2026-11-28', 12, 0))).toBe(1)
    expect(at(FRI_1555, SAT / 1000, 'extended')).toBe(48)
    expect(at(et('2026-12-04', 19, 55), SAT / 1000, 'extended')).toBe(0)
    expect(at(et('2026-12-04', 15, 30), SAT / 1000, 'rth', '60')).toBe(0)
    // (inside a running session's first bucket: still no expectation; in the session: the clock's own count)
    expect(at(et('2026-12-07', 15, 55), et('2026-12-08', 9, 32))).toBe(null)
    expect(at(et('2026-12-08', 10, 50), et('2026-12-08', 11, 0, 30))).toBe(expectedBarsBehind(et('2026-12-08', 10, 50), '5', et('2026-12-08', 11, 0, 30) * 1000))
    expect(expectedBarsBehind(FRI_1350, '5', SAT)).toBe(null)
    expect(closedSessionCloseUnix(SAT / 1000, false)).toBe(et('2026-12-04', 16, 0))
  })
})

describe('the ONE currentness rule (the store status reads it): the Friday 14:00 copy is not current on Saturday', () => {
  it('a 13:50 tail verified through 14:00: not settled; the same copy a regular-hours view or an extended one', () => {
    expect(cur({ tailT: FRI_1350, nowMs: SAT, verifiedThrough: et('2026-12-04', 14, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ tailT: FRI_1350, nowMs: SAT, session: 'extended', verifiedThrough: et('2026-12-04', 14, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
  })
  it('overnight, a holiday, the half day: the same', () => {
    expect(cur({ tailT: et('2026-12-07', 13, 50), nowMs: et('2026-12-08', 2, 0) * 1000, verifiedThrough: et('2026-12-07', 14, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ tailT: et('2026-11-25', 13, 50), nowMs: et('2026-11-26', 12, 0) * 1000, verifiedThrough: et('2026-11-25', 14, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ tailT: et('2026-11-27', 11, 50), nowMs: et('2026-11-28', 12, 0) * 1000, verifiedThrough: et('2026-11-27', 12, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
  })
  it('controls: a tail holding the last bucket, or a proof through the close, is settled (no_expectation on a later day)', () => {
    expect(cur({ tailT: FRI_1555, nowMs: SAT, serverStatus: 'current' })).toBe(CURRENTNESS.NO_EXPECTATION)
    expect(cur({ tailT: FRI_1350, nowMs: SAT, verifiedThrough: et('2026-12-04', 20, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.NO_EXPECTATION)
    expect(cur({ tailT: et('2026-11-27', 12, 55), nowMs: et('2026-11-28', 12, 0) * 1000 })).toBe(CURRENTNESS.NO_EXPECTATION)
    expect(cur({ tailT: et('2026-12-04', 19, 55), nowMs: SAT, session: 'extended' })).toBe(CURRENTNESS.NO_EXPECTATION)
    // ...never a proof the server marked unverified, nor a regular close for the extended view
    expect(cur({ tailT: FRI_1350, nowMs: SAT, verifiedThrough: et('2026-12-04', 20, 0), serverStatus: 'unverified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ tailT: FRI_1555, nowMs: SAT, session: 'extended', verifiedThrough: et('2026-12-04', 16, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
  })
  it('its own evening (Friday 18:00): one bucket short of the close is not current without proof; at the close it is', () => {
    const eve = et('2026-12-04', 18, 0) * 1000
    expect(cur({ tailT: et('2026-12-04', 15, 50), nowMs: eve })).toBe(CURRENTNESS.UPDATING)
    // (2026-12-09, second review of #4378) a proof counts once it LANDED after the close's lag window (proofLandedAfterClose):
    // the answer's own landing, or, unknown, the proof's time (a proof stamped AT the close was built inside it)
    expect(cur({ tailT: et('2026-12-04', 15, 50), nowMs: eve, verifiedThrough: et('2026-12-04', 16, 0), serverStatus: 'verified', verifiedAt: et('2026-12-04', 16, 1) * 1000 })).toBe(CURRENTNESS.CURRENT)
    expect(cur({ tailT: et('2026-12-04', 15, 50), nowMs: eve, verifiedThrough: et('2026-12-04', 16, 0), serverStatus: 'verified' })).toBe(CURRENTNESS.UPDATING)
    expect(cur({ tailT: FRI_1555, nowMs: eve })).toBe(CURRENTNESS.CURRENT)
    expect(isCurrentnessSettled(cur({ tailT: FRI_1555, nowMs: eve }))).toBe(true)
  })
})

describe('the cache-paint contract and the paint-eligibility rule read the same frontier', () => {
  it('isCacheCurrentForView: the 13:50 copy is refused on Saturday, the 15:55 one painted', () => {
    vi.setSystemTime(SAT)
    expect(isCacheCurrentForView(null, FRI_1350, '5', { nowMs: SAT })).toBe(false)
    expect(isCacheCurrentForView(null, FRI_1555, '5', { nowMs: SAT })).toBe(true)
  })
  it('isCurrentEnoughForPaint: no tolerance while no session runs (13:50 and 15:50 refused, 15:55 painted)', () => {
    expect(isCurrentEnoughForPaint(FRI_1350, '5', { nowMs: SAT })).toBe(false)
    expect(isCurrentEnoughForPaint(et('2026-12-04', 15, 50), '5', { nowMs: SAT })).toBe(false)
    expect(isCurrentEnoughForPaint(FRI_1555, '5', { nowMs: SAT })).toBe(true)
    // (in a running session the one-bucket tolerance stands)
    expect(isCurrentEnoughForPaint(et('2026-12-07', 10, 50), '5', { nowMs: et('2026-12-07', 11, 0, 30) * 1000 })).toBe(true)
  })
})
