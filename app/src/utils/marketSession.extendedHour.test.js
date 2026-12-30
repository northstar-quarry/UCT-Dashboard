// THE EXTENDED 1h CHART'S FRONTIER IS COUNTED ON THE CLOCK'S HOURS IT DRAWS (2026-12-30, `uct.press.extHour`). The expected values are
// written here as minutes of the day, never read from the product's grids.
import { describe, it, expect, afterEach } from 'vitest'
import { expectedLatestCompletedBar, expectedBarsBehind, barsBehindFrontier, expectedFormingBar } from './marketSession'
import { __setPressExtHourForTests } from '../components/chart/pressSwitch'

afterEach(() => __setPressExtHourForTests(null))

// a day -> its extended close (minutes), null: no session; Thanksgiving's week, a half day among them, and a summer Wednesday
const WEEK = { '2026-11-25': 1200, '2026-11-26': null, '2026-11-27': 1020, '2026-11-28': null, '2026-11-29': null, '2026-11-30': 1200, '2026-07-15': 1200 }
/** Unix s of minute `m` of `iso` in New York. */
const at = (iso, m) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), iso.slice(5, 7) === '07' ? 4 : 5) / 1000 + m * 60
const times = () => Object.keys(WEEK).flatMap((iso) => Array.from({ length: 288 }, (_, i) => [iso, i * 5]))
const HOUR = { session: 'extended' }

describe('the extended 1h chart', () => {
  it('every five minutes of a week: the newest closed hour, the forming one, and how many a copy lacks', () => {
    const wrong = []
    let counted = 0
    for (const [iso, m] of times()) {
      const close = WEEK[iso]
      const ms = (at(iso, m) + 20) * 1000
      const hour = Math.floor(m / 60) * 60
      const closed = close == null || m < 300 ? null : Math.min(hour, close) - 60
      // (no forming candle is named in a session's first bucket, on any chart)
      const want = [closed == null ? null : at(iso, closed), closed != null && m < close ? at(iso, hour) : null]
      const got = [expectedLatestCompletedBar('60', ms, HOUR), expectedFormingBar('60', ms, HOUR)]
      if (closed != null) {
        const held = 240 + ((m * 7) % (closed - 180))          // (a copy that ends with some hour of today)
        const from = Math.floor(held / 60) * 60
        want.push((closed - from) / 60, (closed - from) / 60)
        got.push(expectedBarsBehind(at(iso, from), '60', ms, HOUR), barsBehindFrontier(at(iso, from), '60', ms, HOUR))
        counted++
      }
      if (JSON.stringify(want) !== JSON.stringify(got)) wrong.push([iso, m, want, got])
    }
    expect(counted, 'NON-VACUITY').toBeGreaterThan(500)
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('no session running: counted at the last extended close, the half day\'s 17:00', () => {
    const SAT = (at('2026-11-28', 700)) * 1000
    expect([16, 15, 9].map((h) => barsBehindFrontier(at('2026-11-27', h * 60), '60', SAT, HOUR))).toEqual([0, 1, 7])
  })

  it('off: the 09:30 grid, as before', () => {
    const ms = (at('2026-11-25', 700) + 20) * 1000             // 11:40
    expect(expectedLatestCompletedBar('60', ms, HOUR)).toBe(at('2026-11-25', 600))
    __setPressExtHourForTests('0')
    expect(expectedLatestCompletedBar('60', ms, HOUR)).toBe(at('2026-11-25', 630))
  })
})

it('no other chart is counted differently with it', () => {
  const CHARTS = [...['1', '5', '15', '30', '60'].map((tf) => [tf, 'rth']), ...['1', '5', '15', '30'].map((tf) => [tf, 'extended'])]
  const all = () => times().flatMap(([iso, m]) => CHARTS.map(([tf, session]) => {
    const ms = (at(iso, m) + 20) * 1000
    return [expectedLatestCompletedBar(tf, ms, { session }), expectedFormingBar(tf, ms, { session }), barsBehindFrontier(at(iso, 600), tf, ms, { session })].join()
  }))
  const on = all()
  __setPressExtHourForTests('0')
  expect(all()).toEqual(on)
  expect(new Set(on).size, 'NON-VACUITY').toBeGreaterThan(1000)
})
