// The day a candle's price is written down under ("Add to Portfolio" in the chart's right-click menu, 2026-12-29).
import { describe, expect, it } from 'vitest'
import { closeDayOf } from './candleDay'
import { resampleForSpec, resampleDailyToMonthly, resampleDailyToWeekly } from '../../utils/resampleBars'
import { resampleSpec } from './timeframes'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar'

const utc = (...x) => Date.UTC(...x) / 1000
const TODAY = '2026-12-29'
it.each([
  ['a daily candle under the mouse: midnight UTC of its day', utc(2026, 11, 28), 'D', '2026-12-28'],
  ['a daily candle as text', '2026-12-28', 'D', '2026-12-28'],
  ['a coin traded on a Sunday', '2026-12-27', 'D', '2026-12-27'],
  ['5 minutes, 10:00 in New York', utc(2026, 11, 28, 15), '5', '2026-12-28'],
  ['5 minutes, 7:30 in the evening', utc(2026, 11, 29, 0, 30), '5', '2026-12-28'],
  ['60 minutes, 7:00 in the evening, midnight UTC', utc(2026, 11, 29), '60', '2026-12-28'],
  ['4 hours, from 4:00 in the afternoon', utc(2026, 11, 28, 21), '240', '2026-12-28'],
  ["this week's candle carries Friday, which is ahead (and a holiday): today", '2027-01-01', 'W', TODAY],
  ['the same under the mouse', utc(2027, 0, 1), 'W', TODAY],
  ['a week that ended on Good Friday: Thursday', '2026-04-03', 'W', '2026-04-02'],
  ["this month's candle carries the first", '2026-12-01', 'M', TODAY],
  ['a month that ended on a Saturday', '2026-10-01', 'M', '2026-10-30'],
  ['a quarter', '2026-07-01', '3M', '2026-09-30'],
])('%s', (_, t, tf, day) => { expect(closeDayOf(t, tf, TODAY)).toBe(day) })
it('on the holiday itself: the last day traded', () => { expect(closeDayOf('2027-01-01', 'W', '2027-01-01')).toBe('2026-12-31') })

// every longer candle of a year, built by the chart's own code from daily rows whose price IS their day
const days = []
for (let ms = Date.UTC(2026, 0, 1); ms <= Date.UTC(2026, 11, 29); ms += 86400000) { const t = new Date(ms).toISOString().slice(0, 10); if (isTradingDay(t)) days.push({ t, o: 1, h: 1, l: 1, c: +t.replace(/-/g, ''), v: 1 }) }
const built = { W: resampleDailyToWeekly(days), M: resampleDailyToMonthly(days) }
for (const tf of ['2D', '3D', '5D']) built[tf] = resampleForSpec(days, resampleSpec(tf))
built['2W'] = resampleForSpec(built.W, resampleSpec('2W'))
for (const tf of ['3M', '6M', '12M']) built[tf] = resampleForSpec(built.M, resampleSpec(tf))
describe.each(Object.keys(built))('%s', (tf) => {
  it('each candle of the year: the day its price is from', () => {
    expect(built[tf].length, 'NON-VACUITY').toBeGreaterThan(0)
    expect(built[tf].map((r) => +closeDayOf(r.t, tf, TODAY).replace(/-/g, ''))).toEqual(built[tf].map((r) => r.c))
  })
})
