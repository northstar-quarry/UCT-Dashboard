// Coverage audit 2026-12-06, item 9: the volume profile against a hand-derived oracle on frozen bars.
//
// MUTANT (proved red when written): pick HVNs as rows above 1.5x the mean row instead of local extrema;
// the fat node (rows 5 and 6) is then marked twice and the thin node (row 2) is lost.
import { describe, it, expect } from 'vitest'
import { volumeProfile, valueAreaRows, volumeNodes, profileRange, sessionProfiles, VOLUME_PROFILE_DISCLOSURE } from './volumeProfileCompute'

// One doji per row so every row's volume is known by hand: price 100..110 in 10 rows of 1.0.
const ROWS = [5, 10, 25, 10, 5, 45, 50, 20, 5, 25]
const BARS = [
  { t: 1, h: 100, l: 100, c: 100, v: 0.0001 }, { t: 2, h: 110, l: 110, c: 110, v: 0.0001 },     // the range ends
  ...ROWS.map((v, i) => ({ t: 10 + i, h: 100.5 + i, l: 100.5 + i, c: 100.5 + i, v })),
]

describe('volume profile (coverage item 9)', () => {
  const p = volumeProfile(BARS, { bins: 10 })

  it('bins the volume into the rows the oracle expects', () => {
    expect(p.step).toBeCloseTo(1, 12)
    p.rows.forEach((r, i) => expect(r).toBeCloseTo(ROWS[i], 3))
  })

  it('finds the POC and the 70% value area (TradingView one-row rule, never past 70%)', () => {
    // hand-derived: POC row 6 (50); up/down one row at a time to the larger neighbour, while <= 140 of 200:
    // row 5 (45 > 20) 95, row 7 (20 > 5) 115, row 8 (5 = 5, a tie steps up) 120; row 9 (25) would make 145: stop
    expect(p.poc).toBe(6)
    expect(p.pocPrice).toBeCloseTo(106.5, 3)
    expect([p.vaLow, p.vaHigh]).toEqual([5, 8])
    expect(p.val).toBeCloseTo(105, 3)
    expect(p.vah).toBeCloseTo(109, 3)
  })

  it('sizes rows in whole ticks when given the tick, rounded up', () => {
    const q = volumeProfile([{ t: 1, h: 109.5, l: 100, c: 104, v: 80 }], { bins: 8, tick: 0.25 })
    expect(q.step).toBeCloseTo(1.25, 12) // 9.5 / 8 = 1.1875 -> 5 ticks of 0.25
    expect(volumeProfile([{ t: 1, h: 108, l: 100, c: 104, v: 80 }], { bins: 8, tick: 0.01 }).step).toBeCloseTo(1, 12)
  })

  it('marks HVN / LVN as local extrema, not as rows above a threshold', () => {
    expect(p.hvn).toEqual([2, 6])   // the thin node at row 2 and the fat node's peak at row 6, once
    expect(p.lvn).toEqual([3])
    expect(volumeNodes([1, 1, 1, 1])).toEqual({ hvn: [], lvn: [] })
  })

  it('spreads a bar across its high-low range', () => {
    const q = volumeProfile([{ t: 1, h: 108, l: 100, c: 104, v: 80 }], { bins: 8 })
    q.rows.forEach((r) => expect(r).toBeCloseTo(10, 9))
  })

  it('value area stops at the edges', () => {
    expect(valueAreaRows([100, 0, 0], 0, 70)).toEqual([0, 0])
    expect(valueAreaRows([1, 1, 1, 1, 1], 4, 100)).toEqual([0, 4])
  })

  it('fixed (anchored) and session ranges pick their bars', () => {
    const d = (day, h) => Date.UTC(2026, 11, day, h) // 14:00 / 20:00 UTC are the same New York day
    const bars = [{ t: d(1, 14), h: 2, l: 1, c: 1, v: 1 }, { t: d(1, 20), h: 3, l: 2, c: 2, v: 1 }, { t: d(2, 14), h: 4, l: 3, c: 3, v: 1 }]
    expect(profileRange(bars, { mode: 'fixed', anchorTime: d(1, 20) })).toEqual(bars.slice(1))
    expect(profileRange(bars, { mode: 'session' })).toEqual(bars.slice(2))
    expect(profileRange(bars, { mode: 'visible' }, bars.slice(0, 1))).toEqual(bars.slice(0, 1))
    expect(sessionProfiles(bars).map((s) => s.day)).toEqual(['2026-12-01', '2026-12-02'])
  })

  it('says how volume is placed', () => {
    expect(p.disclosure).toBe(VOLUME_PROFILE_DISCLOSURE)
    expect(VOLUME_PROFILE_DISCLOSURE).toMatch(/spread evenly across its high-to-low range/)
    expect(VOLUME_PROFILE_DISCLOSURE).toMatch(/lower-timeframe/)
  })
})
