// A DATED READ NAMES ROWS OF THE WHOLE DAY, A VIEW ROWS ON THE SCREEN (2026-12-10: zoomed-out dated charts came up 40% drawn,
// the rest blank for good). The read must hold the rows the view draws, in either session.
import { describe, it, expect } from 'vitest'
import { windowReadRows, WINDOW_ROWS_STEP } from './coverRows'
import { drawnInRth } from '../../components/chart/barTime'

/** `n` bars of a busy name on `min`-minute buckets, 04:00-20:00 New York, newest last (a winter week: UTC-5) */
function busyDay(n, min) {
  const out = []
  for (let d = 0; out.length < n; d++) {
    const day = Date.UTC(2026, 0, 30) / 1000 - d * 86400
    const dow = new Date(day * 1000).getUTCDay()
    if (dow === 0 || dow === 6) continue
    for (let m = 20 * 60 - min; m >= 4 * 60 && out.length < n; m -= min) out.push({ t: day + (m + 300) * 60 })
  }
  return out.reverse()
}
describe('windowReadRows', () => {
  it('a regular-hours read holds the rows the view draws', () => {
    for (const min of [1, 5, 15, 30]) for (const view of [1, 600, 1419, 6843, 7419]) {
      const drawn = busyDay(windowReadRows(view), min).filter(drawnInRth).length
      expect(drawn, `${min}m, ${view} rows`).toBeGreaterThanOrEqual(view)
    }
  })
  it('CONTROL the count itself, read as whole-day rows, is short', () => {
    expect(busyDay(7000, 15).filter(drawnInRth).length).toBeLessThan(3000)   // (the sweep's QQQ 15m: 2,848)
  })
  it('extended: the rows themselves; whole steps; members zoomed a little apart ask one count', () => {
    expect(windowReadRows(7419, true)).toBe(8000)
    expect([6001, 6400, 7000].map((n) => windowReadRows(n))).toEqual([18000, 18000, 18000])
    for (const n of [1, 999, 5001]) expect(windowReadRows(n) % WINDOW_ROWS_STEP).toBe(0)
    for (const n of [0, -1, NaN, undefined, Infinity]) expect(windowReadRows(n)).toBe(0)
  })
})
