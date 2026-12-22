// ⭐⭐ (2026-12-22) ONE CALENDAR FOR THE CHART'S FUTURE AXIS AND THE DRAWING CLOCK. A drawing placed at `bar_index + N` past the
// newest bar stands where the chart's clock (`objectRenderState.js::makeBarClock`) says bar N is, ON the future axis the chart
// draws (`chart/futureWhitespace.js::buildFutureWhitespace`). The axis skipped NYSE holidays and the clock skipped weekends
// only, so on AMD 1D (newest bar Monday 2026-12-21) Deepvue's "LoD 60%" label at bar +6 stood in the axis's 5th slot:
// the axis has no Christmas. Both now ask `utils/marketSession.js::isSessionDayISO`.
import { describe, it, expect } from 'vitest'
import { makeBarClock } from '../objectRenderState.js'
import { buildFutureWhitespace } from '../../futureWhitespace.js'

const DAY = 86400000
// AMD's daily bars to Monday 2026-12-21: weekdays, the year's full holidays left out (as a vendor's daily bars are)
const HOLIDAYS_2026 = new Set(['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26'])
const daily = (from, to) => {
  const out = []
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += DAY) {
    const iso = new Date(ms).toISOString().slice(0, 10)
    const d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6 && !HOLIDAYS_2026.has(iso)) out.push({ t: iso, o: 500, h: 510, l: 495, c: 505, v: 1e6 })
  }
  return out
}
const BARS = daily('2026-01-02', '2026-12-21')
const N = BARS.length

describe('the drawing clock and the future axis are one calendar', () => {
  const clock = makeBarClock(BARS, 'D')
  const axis = buildFutureWhitespace('2026-12-21', 'D', 40).map((p) => p.time)

  it('bar +6 from Monday 12-21 is Wednesday 12-30, the axis\'s 6th slot (12-25 and 01-01 are no slots)', () => {
    expect(clock.timeAt(N - 1 + 6)).toBe('2026-12-30')
    expect(axis[5]).toBe('2026-12-30')
    expect(axis).not.toContain('2026-12-25')
    expect(axis).not.toContain('2027-01-01')
  })

  it('slot for slot over +1..+30, across Christmas and New Year', () => {
    const fromClock = Array.from({ length: 30 }, (_, j) => clock.timeAt(N + j))
    expect(fromClock).toEqual(axis.slice(0, 30))
    for (let j = 1; j <= 30; j += 1) expect(clock.slotsPast(axis[j - 1]), axis[j - 1]).toBe(j)
  })

  it('behind the first bar too: a projection back over New Year skips it', () => {
    const c = makeBarClock(daily('2026-01-02', '2026-03-31'), 'D')
    expect(c.timeAt(-1)).toBe('2025-12-31')
  })

  it('CONTROL: a series that trades every day keeps every calendar day (no session rule applies)', () => {
    const all = []
    for (let ms = Date.parse('2026-11-01T00:00:00Z'); ms <= Date.parse('2026-12-21T00:00:00Z'); ms += DAY) all.push({ t: Math.floor(ms / 1000), o: 1, h: 1, l: 1, c: 1, v: 1 })
    const c = makeBarClock(all, 'D')
    expect(new Date(c.timeAt(all.length - 1 + 4) * 1000).toISOString().slice(0, 10)).toBe('2026-12-25')
  })
})
