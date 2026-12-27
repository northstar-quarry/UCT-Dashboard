import { describe, it, expect } from 'vitest'
import { gexWindow, gexWindowLabel, GEX_MAX_PCT, GEX_MIN_PCT } from './gexWindow'

const mk = (strike, gex) => ({ strike, gex })

/** IWM as the GEX tab actually drew it on 2026-12-25: spot $268.07, strikes
 *  every $1 near the money and wider out, with the gamma concentrated in a
 *  narrow band and a long tail of near-zero strikes on both sides. */
function iwmLike() {
  const out = []
  for (let k = 236; k <= 300; k += 1) {
    const d = Math.abs(k - 268)
    const gex = d <= 7 ? (8 - d) * 1e8 : 2e5      // tail is ~1/1000th
    out.push(mk(k, k < 268 ? -gex : gex))
  }
  return out
}

describe('gexWindow', () => {
  it('cuts the dead tail that made every bar a sliver', () => {
    const all = iwmLike()
    const win = gexWindow(all, 268.07)
    expect(all.length).toBe(65)
    expect(win.strikes.length).toBeLessThan(25)
    // and what it keeps still holds essentially all the gamma
    expect(win.coverage).toBeGreaterThan(0.85)
  })

  it('reports a band far tighter than the old fixed 12%', () => {
    const win = gexWindow(iwmLike(), 268.07)
    expect(win.pct).toBeLessThan(0.05)
    expect(win.pct).toBeGreaterThanOrEqual(GEX_MIN_PCT)
  })

  it('never draws past the 12% ceiling, even for a wall', () => {
    const win = gexWindow(iwmLike(), 268.07, { callWall: { strike: 9999 } })
    expect(win.pct).toBeLessThanOrEqual(GEX_MAX_PCT)
    for (const s of win.strikes) {
      expect(Math.abs(s.strike - 268.07) / 268.07).toBeLessThanOrEqual(GEX_MAX_PCT + 1e-9)
    }
  })

  // --- the walls must stay in frame ---------------------------------------

  it('widens to keep the call wall visible', () => {
    const all = iwmLike()
    const tight = gexWindow(all, 268.07)
    const wall = 268.07 * 1.08
    const win = gexWindow(all, 268.07, { callWall: { strike: wall } })
    expect(win.pct).toBeGreaterThan(tight.pct)
    expect(win.widenedForWall).toBe(true)
    expect(win.pct * 268.07).toBeGreaterThanOrEqual(wall - 268.07 - 1e-9)
  })

  it('widens for the put wall too', () => {
    const win = gexWindow(iwmLike(), 268.07, { putWall: { strike: 268.07 * 0.93 } })
    expect(win.widenedForWall).toBe(true)
  })

  it('does not claim it widened when the wall was already inside', () => {
    const win = gexWindow(iwmLike(), 268.07, { callWall: { strike: 269 } })
    expect(win.widenedForWall).toBe(false)
  })

  // --- degenerate inputs must not blank the chart -------------------------

  it('falls back to every strike when there is no spot', () => {
    const all = iwmLike()
    expect(gexWindow(all, 0).strikes.length).toBe(all.length)
    expect(gexWindow(all, null).strikes).toEqual(all)
  })

  it('survives an empty chain', () => {
    const win = gexWindow([], 268)
    expect(win.strikes).toEqual([])
    expect(win.pct).toBe(null)
  })

  it('uses the minimum band when every strike is flat', () => {
    const flat = [mk(265, 0), mk(266, 0), mk(267, 0), mk(268, 0)]
    const win = gexWindow(flat, 268)
    expect(win.pct).toBeCloseTo(GEX_MIN_PCT, 6)
    expect(win.strikes.length).toBeGreaterThan(0)
  })

  it('never returns an empty chart when strikes exist', () => {
    // one lone strike far from spot: the band cannot contain it, but the
    // chart must still draw something rather than go blank.
    const win = gexWindow([mk(268, 5e8)], 268)
    expect(win.strikes.length).toBe(1)
  })

  it('tolerates junk gex values', () => {
    const win = gexWindow([mk(268, null), mk(269, undefined), mk(270, NaN)], 268)
    expect(win.strikes.length).toBeGreaterThan(0)
  })

  // --- showAll ------------------------------------------------------------

  it('showAll returns the full capped band', () => {
    const all = iwmLike()
    const win = gexWindow(all, 268.07, { showAll: true })
    expect(win.strikes.length).toBeGreaterThan(gexWindow(all, 268.07).strikes.length)
    expect(win.pct).toBe(GEX_MAX_PCT)
  })
})

describe('gexWindowLabel', () => {
  it('says what is shown and what is hidden', () => {
    const win = gexWindow(iwmLike(), 268.07)
    const label = gexWindowLabel(win, 65 - win.strikes.length)
    expect(label).toMatch(/\d+ strikes/)
    expect(label).toMatch(/% of spot/)
    expect(label).toMatch(/% of gamma/)
    expect(label).toMatch(/hidden/)
  })

  it('mentions a wall widening so the band is not a mystery', () => {
    const win = gexWindow(iwmLike(), 268.07, { callWall: { strike: 268.07 * 1.08 } })
    expect(gexWindowLabel(win, 0)).toMatch(/widened to show a wall/)
  })

  it('degrades to a plain count with no spot', () => {
    expect(gexWindowLabel(gexWindow(iwmLike(), 0), 0)).toMatch(/^65 strikes$/)
  })
})
