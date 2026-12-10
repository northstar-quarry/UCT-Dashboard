// A DATED READ NAMES ROWS OF THE WHOLE DAY, A VIEW ROWS ON THE SCREEN (2026-12-10: zoomed-out dated charts came up 40% drawn,
// the rest blank for good). The read must hold the rows the view draws, in either session.
import { describe, it, expect } from 'vitest'
import { windowReadRows, WINDOW_ROWS_STEP, WINDOW_PAGE_DRAWN } from './coverRows'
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
    for (const min of [1, 5, 15, 30]) for (const view of [869, 1419, 6843, 7419]) {
      const drawn = busyDay(windowReadRows(view), min).filter(drawnInRth).length
      // (within 2%: these days all run to 20:00, and the stretch holds half days, which draw fewer)
      expect(drawn, `${min}m, ${view} rows`).toBeGreaterThanOrEqual(view * 0.98)
    }
  })
  it('CONTROL the count itself, read as whole-day rows, is short', () => {
    expect(busyDay(7000, 15).filter(drawnInRth).length).toBeLessThan(3000)   // (the sweep's QQQ 15m: 2,848)
  })
  it('an ordinary jump is unchanged: a view the first page draws whole', () => {
    expect(WINDOW_PAGE_DRAWN).toBe(468)
    expect([600, 868, 869].map((n) => windowReadRows(n)), '200, 468 and 469 bars on the screen').toEqual([1000, 1000, 3000])
  })
  it('extended: the rows themselves; whole steps; members zoomed a little apart ask one count', () => {
    expect(windowReadRows(7419, true)).toBe(8000)
    expect([6100, 6300, 6400].map((n) => windowReadRows(n))).toEqual([16000, 16000, 16000])
    for (const n of [1, 999, 5001]) expect(windowReadRows(n) % WINDOW_ROWS_STEP).toBe(0)
    for (const n of [0, -1, NaN, undefined, Infinity]) expect(windowReadRows(n)).toBe(0)
  })
})
