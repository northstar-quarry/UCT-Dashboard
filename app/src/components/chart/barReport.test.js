// Which bar the chart menu's report row means, and what is sent about it (Release 4 spec B3, C1, C2).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const door = vi.hoisted(() => ({ openReport: vi.fn(), mounted: true }))
// the real door, with the one call this feature makes recorded and the "is a report panel mounted" answer this file's to give
vi.mock('../feedbackDoor', async (importOriginal) => ({ ...(await importOriginal()), openReport: door.openReport, feedbackMenuMounted: () => door.mounted }))

import { toChartTime } from './barTime'
import { HELD_MEMORY_MS, buildBarReport, chartReportItem, markersCarryAmounts, pickReportBar, seriesItemToBar, withReportRow } from './barReport'

const utc = (iso) => Math.floor(Date.parse(iso) / 1000)
const T_1030 = utc('2026-12-22T15:30:00Z')            // Dec 22 10:30 in New York
const DAY = utc('2026-12-22T00:00:00Z')

beforeEach(() => { door.openReport.mockClear(); door.mounted = true })

describe('seriesItemToBar: one drawn item, as the bar that is reported', () => {
  it('a number is intraday chart time (New York wall clock): it comes back as UTC seconds, winter and summer', () => {
    expect(seriesItemToBar({ time: toChartTime(T_1030), open: 134.2, high: 134.8, low: 133.9, close: 134.55 }))
      .toEqual({ t: T_1030, o: 134.2, h: 134.8, l: 133.9, c: 134.55 })
    const summer = utc('2026-07-01T13:30:00Z')
    expect(seriesItemToBar({ time: toChartTime(summer), open: 1, high: 2, low: 0.5, close: 1.5 }).t).toBe(summer)
    expect(toChartTime(T_1030)).not.toBe(T_1030)          // CONTROL: the chart's number is not UTC
  })

  it('a date string is UTC midnight of that date', () => {
    expect(seriesItemToBar({ time: '2026-12-22', open: 1, high: 2, low: 0.5, close: 1.5 }).t).toBe(DAY)
  })

  it('a BusinessDay object is UTC midnight of that date', () => {
    expect(seriesItemToBar({ time: { year: 2026, month: 12, day: 22 }, open: 1, high: 2, low: 0.5, close: 1.5 }).t).toBe(DAY)
  })

  it('a line or area item has a value: that is the close, and there is no open, high or low', () => {
    const bar = seriesItemToBar({ time: '2026-12-22', value: 134.55 })
    expect(bar).toEqual({ t: DAY, o: undefined, h: undefined, l: undefined, c: 134.55 })
    expect(Object.keys(bar)).toEqual(['t', 'o', 'h', 'l', 'c'])
  })

  it('half a candle is no candle: the close alone is kept', () => {
    expect(seriesItemToBar({ time: '2026-12-22', open: 1, high: NaN, low: 0.5, close: 1.5 }))
      .toEqual({ t: DAY, o: undefined, h: undefined, l: undefined, c: 1.5 })
  })

  it('an empty slot, an item without a close, or a time it cannot read: null', () => {
    expect(seriesItemToBar({ time: '2026-12-22' })).toBeNull()
    expect(seriesItemToBar({ time: '2026-12-22', close: NaN })).toBeNull()
    expect(seriesItemToBar({ time: '2026-12-22', close: '134.55' })).toBeNull()
    expect(seriesItemToBar({ time: 'not a date', close: 1 })).toBeNull()
    expect(seriesItemToBar({ time: true, close: 1 })).toBeNull()
    expect(seriesItemToBar({ close: 1 })).toBeNull()
    expect(seriesItemToBar(null)).toBeNull()
    expect(seriesItemToBar(undefined)).toBeNull()
  })
})

// A series as the chart library keeps it: one slot per logical index, an empty slot where no bar is drawn.
// dataByIndex(i, 0) is the bar AT i or null; (i, -1) the nearest bar at or left of i; (i, 1) at or right of i.
function seriesOf(slots) {
  const calls = []
  return {
    calls,
    data: () => slots.filter(Boolean),
    dataByIndex(index, direction = 0) {
      calls.push([index, direction])
      const has = (i) => i >= 0 && i < slots.length && slots[i] && Number.isFinite(slots[i].close ?? slots[i].value)
      if (direction === 0) return has(index) ? slots[index] : null
      const step = direction < 0 ? -1 : 1
      const from = direction < 0 ? Math.min(slots.length - 1, index) : Math.max(0, index)
      for (let i = from; i >= 0 && i < slots.length; i += step) if (has(i)) return slots[i]
      return null
    },
  }
}
const candle = (date, c) => ({ time: date, open: c - 1, high: c + 1, low: c - 2, close: c })
const D17 = candle('2026-12-17', 10)
const D18 = candle('2026-12-18', 11)
const D21 = candle('2026-12-21', 12)
const D22 = candle('2026-12-22', 13)
// index 2 is an empty slot inside the data; 5 and 6 are the empty future slots at the right edge
const SLOTS = [D17, D18, null, D21, D22, { time: '2026-12-23' }, { time: '2026-12-24' }]
const secOf = (date) => utc(`${date}T00:00:00Z`)
const NOW = 1_800_000_000_000

describe('pickReportBar: which bar a press means (B3)', () => {
  const hovered = { t: secOf('2026-12-18'), o: 10, h: 12, l: 9, c: 11 }
  const held = { t: secOf('2026-12-17'), o: 9, h: 11, l: 8, c: 10 }

  it('1. the bar under the crosshair wins, from a right click and from the door alike', () => {
    const series = seriesOf(SLOTS)
    expect(pickReportBar({ hovered, held, heldAt: NOW - 1000, door: false, series, logical: 4, now: NOW }))
      .toEqual({ bar: hovered, pick: 'pointed', newest: false, ageMs: 0 })
    expect(pickReportBar({ hovered, held, heldAt: NOW - 1000, door: true, series, logical: 4, now: NOW }))
      .toEqual({ bar: hovered, pick: 'pointed', newest: false, ageMs: 0 })
  })

  it('2. from the door: the bar last held on, 30 seconds ago or less', () => {
    const series = seriesOf(SLOTS)
    expect(pickReportBar({ hovered: null, held, heldAt: NOW - 5000, door: true, series, now: NOW }))
      .toEqual({ bar: held, pick: 'held', newest: false, ageMs: 5000 })      // its values are as old as the hold
    expect(HELD_MEMORY_MS).toBe(30000)
    expect(pickReportBar({ held, heldAt: NOW - 30000, door: true, series, now: NOW }).pick).toBe('held')      // exactly 30 s: still held
  })

  it('4. from the door, held too long ago: the newest drawn bar, past the empty slots at the right edge', () => {
    const series = seriesOf(SLOTS)
    const got = pickReportBar({ held, heldAt: NOW - 30001, door: true, series, now: NOW })
    expect(got).toEqual({ bar: { t: secOf('2026-12-22'), o: 12, h: 14, l: 11, c: 13 }, pick: 'newest', newest: true, ageMs: 0 })
    expect(series.calls).toContainEqual([1e9, -1])
  })

  it('4. from the door with nothing ever held: the newest drawn bar, not the bar the menu itself opened on', () => {
    const menuBar = { t: secOf('2026-12-18'), o: 10, h: 12, l: 9, c: 11 }
    const got = pickReportBar({ held: null, heldAt: 0, door: true, series: seriesOf(SLOTS), fallback: menuBar, now: NOW })
    expect(got.pick).toBe('newest')
    expect(got.bar.t).toBe(secOf('2026-12-22'))
  })

  it('a hold stamped in the future (the clock was set back) is not a recent hold', () => {
    expect(pickReportBar({ held, heldAt: NOW + 60000, door: true, series: seriesOf(SLOTS), now: NOW }).pick).toBe('newest')
    expect(pickReportBar({ held, heldAt: NaN, door: true, series: seriesOf(SLOTS), now: NOW }).pick).toBe('newest')
  })

  it('the held bar is ignored without the door: a right click means the bar at the pointer', () => {
    const got = pickReportBar({ hovered: null, held, heldAt: NOW - 1000, door: false, series: seriesOf(SLOTS), logical: 3, now: NOW })
    expect(got.pick).toBe('pointed')
    expect(got.bar.t).toBe(secOf('2026-12-21'))
  })

  it('3. no crosshair yet: the drawn bar at the pointer, its logical index rounded', () => {
    const series = seriesOf(SLOTS)
    expect(pickReportBar({ series, logical: 0.6, now: NOW })).toEqual({ bar: { t: secOf('2026-12-18'), o: 10, h: 12, l: 9, c: 11 }, pick: 'pointed', newest: false, ageMs: 0 })
    expect(series.calls).toContainEqual([1, 0])
    expect(pickReportBar({ series: seriesOf(SLOTS), logical: 4.2, now: NOW })).toMatchObject({ pick: 'pointed', newest: true })
  })

  it('3. the pointer is over an empty slot: the nearest drawn bar to its left', () => {
    const series = seriesOf(SLOTS)
    const got = pickReportBar({ series, logical: 2, now: NOW })
    expect(got.pick).toBe('nearest')
    expect(got.bar.t).toBe(secOf('2026-12-18'))
    expect(series.calls).toContainEqual([2, 0])
    expect(series.calls).toContainEqual([2, -1])
    // right of the newest bar, over the empty future: the newest bar is the nearest to the left, and it IS the newest
    expect(pickReportBar({ series: seriesOf(SLOTS), logical: 6, now: NOW })).toMatchObject({ pick: 'nearest', newest: true })
  })

  it('a crosshair on a line chart has no close of its own: the series is read instead', () => {
    const line = seriesOf([{ time: '2026-12-21', value: 12 }, { time: '2026-12-22', value: 13 }])
    const got = pickReportBar({ hovered: { t: secOf('2026-12-21'), o: undefined, h: undefined, l: undefined, c: undefined }, series: line, logical: 0, now: NOW })
    expect(got).toEqual({ bar: { t: secOf('2026-12-21'), o: undefined, h: undefined, l: undefined, c: 12 }, pick: 'pointed', newest: false, ageMs: 0 })
  })

  describe('a line or area chart: the crosshair gives the time and no price, so the bar is read off the series by its time', () => {
    const LINE = [{ time: '2026-12-17', value: 10 }, { time: '2026-12-18', value: 11 }, null, { time: '2026-12-21', value: 12 }, { time: '2026-12-22', value: 13 }, { time: '2026-12-23' }]
    const bare = (date) => ({ t: secOf(date), o: undefined, h: undefined, l: undefined, c: undefined })
    const drawn = (date, c) => ({ t: secOf(date), o: undefined, h: undefined, l: undefined, c })

    it('under the crosshair: that bar, whatever the pointer index says', () => {
      // the index points at Dec 22; the crosshair is on Dec 18
      expect(pickReportBar({ hovered: bare('2026-12-18'), series: seriesOf(LINE), logical: 4, now: NOW }))
        .toEqual({ bar: drawn('2026-12-18', 11), pick: 'pointed', newest: false, ageMs: 0 })
      expect(pickReportBar({ hovered: bare('2026-12-22'), series: seriesOf(LINE), logical: 0, door: true, now: NOW }))
        .toEqual({ bar: drawn('2026-12-22', 13), pick: 'pointed', newest: true, ageMs: 0 })
    })

    it('from the door: the bar last held on is reported, not the newest', () => {
      expect(pickReportBar({ held: bare('2026-12-17'), heldAt: NOW - 4000, door: true, series: seriesOf(LINE), now: NOW }))
        .toEqual({ bar: drawn('2026-12-17', 10), pick: 'held', newest: false, ageMs: 0 })      // read off the series now, not when it was held
    })

    it('held too long ago: still the newest', () => {
      expect(pickReportBar({ held: bare('2026-12-17'), heldAt: NOW - HELD_MEMORY_MS - 1, door: true, series: seriesOf(LINE), now: NOW }))
        .toEqual({ bar: drawn('2026-12-22', 13), pick: 'newest', newest: true, ageMs: 0 })
    })

    it('a time the series does not draw (an empty slot, a bar since gone): the next rule', () => {
      expect(pickReportBar({ held: bare('2026-12-19'), heldAt: NOW - 4000, door: true, series: seriesOf(LINE), now: NOW }))
        .toEqual({ bar: drawn('2026-12-22', 13), pick: 'newest', newest: true, ageMs: 0 })
      expect(pickReportBar({ hovered: bare('2026-12-23'), series: seriesOf(LINE), logical: 3, now: NOW }))
        .toEqual({ bar: drawn('2026-12-21', 12), pick: 'pointed', newest: false, ageMs: 0 })
      expect(pickReportBar({ hovered: bare('2026-12-16'), series: seriesOf(LINE), logical: 0, now: NOW }))
        .toEqual({ bar: drawn('2026-12-17', 10), pick: 'pointed', newest: false, ageMs: 0 })
    })

    it('a series that cannot list its rows: the next rule, and nothing is thrown', () => {
      const broken = { ...seriesOf(LINE), data() { throw new Error('disposed') } }
      expect(pickReportBar({ held: bare('2026-12-17'), heldAt: NOW - 4000, door: true, series: broken, now: NOW }))
        .toEqual({ bar: drawn('2026-12-22', 13), pick: 'newest', newest: true, ageMs: 0 })
      const none = { dataByIndex: seriesOf(LINE).dataByIndex }
      expect(pickReportBar({ held: bare('2026-12-17'), heldAt: NOW - 4000, door: true, series: none, now: NOW }).pick).toBe('newest')
    })

    it('CONTROL a crosshair bar with its own close is used as it is: the series is not searched', () => {
      const series = { ...seriesOf(LINE), data() { throw new Error('must not be read') } }
      const own = { t: secOf('2026-12-18'), o: 1, h: 2, l: 0.5, c: 99 }
      expect(pickReportBar({ hovered: own, series, logical: 4, now: NOW }).bar).toBe(own)
    })
  })

  const own = { t: secOf('2026-12-18'), o: 10, h: 12, l: 9, c: 11 }
  it.each([
    ['no series', null],
    ['a series with no data', seriesOf([])],
    ['a series whose reads throw', { dataByIndex() { throw new Error('disposed') } }],
    ['a series without dataByIndex', {}],
  ])('the series gives nothing (%s): the menu\'s own bar, pick nearest', (_name, series) => {
    expect(pickReportBar({ series, logical: 1, fallback: own, now: NOW })).toEqual({ bar: own, pick: 'nearest', newest: false, ageMs: 0 })
    expect(pickReportBar({ series, door: true, fallback: own, now: NOW })).toEqual({ bar: own, pick: 'nearest', newest: false, ageMs: 0 })
  })

  it('the menu\'s own bar may carry its time as a date or an ISO instant', () => {
    expect(pickReportBar({ fallback: { t: '2026-12-18', o: 10, h: 12, l: 9, c: 11 }, now: NOW }).bar.t).toBe(secOf('2026-12-18'))
    expect(pickReportBar({ fallback: { t: '2026-12-22T15:30:00Z', c: 11 }, now: NOW }).bar.t).toBe(T_1030)
  })

  it('no logical index (the chart has no scale yet): the menu\'s own bar', () => {
    expect(pickReportBar({ series: seriesOf(SLOTS), logical: null, fallback: own, now: NOW })).toEqual({ bar: own, pick: 'nearest', newest: false, ageMs: 0 })
    expect(pickReportBar({ series: seriesOf(SLOTS), logical: NaN, fallback: own, now: NOW }).pick).toBe('nearest')
  })

  it('the pointer is left of every bar and the menu has no bar of its own: the newest', () => {
    expect(pickReportBar({ series: seriesOf(SLOTS), logical: -3, now: NOW })).toMatchObject({ pick: 'newest', newest: true })
  })

  it('no bar anywhere: null (no row)', () => {
    expect(pickReportBar({ series: seriesOf([]), logical: 0, now: NOW })).toBeNull()
    expect(pickReportBar({ series: null, door: true, fallback: { t: 'never', c: 1 }, now: NOW })).toBeNull()
    expect(pickReportBar({ fallback: { t: DAY, c: NaN }, now: NOW })).toBeNull()
    expect(pickReportBar()).toBeNull()
  })
})

describe('buildBarReport: what is sent (C2)', () => {
  const bar = { t: T_1030, o: 134.2, h: 134.8, l: 133.9, c: 134.55 }
  const rows5 = [
    { t: T_1030 - 600, v: 900000 }, { t: T_1030 - 300, v: 1000000 }, { t: T_1030, v: 1200000 }, { t: T_1030 + 300, v: 700000 },
  ]
  const base = { sym: 'NVDA', tf: '5', bar, pick: 'pointed', volBars: rows5, ha: false, ext: true, style: 'candles', nowSec: T_1030 + 86400, newest: false }

  it('the spec\'s own example, key for key', () => {
    expect(buildBarReport(base)).toEqual({
      v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z',
      o: 134.2, h: 134.8, l: 133.9, c: 134.55, vol: 1200000,
      forming: false, ha: false, ext: true, style: 'candles', pick: 'pointed',
    })
  })

  it('a code of digits only starts at a UTC second with Z; every other code at the drawn date', () => {
    expect(buildBarReport({ ...base, tf: '240' }).start).toBe('2026-12-22T15:30:00Z')
    for (const tf of ['D', 'W', 'M', '2D', '3W', '6M']) {
      expect(buildBarReport({ ...base, tf, bar: { ...bar, t: DAY } }).start, tf).toBe('2026-12-22')
    }
    expect(buildBarReport({ ...base, tf: 60 }).tf).toBe('60')       // the code is sent as text
  })

  it('open, high and low come together or not at all; the close always', () => {
    const line = buildBarReport({ ...base, bar: { t: T_1030, o: undefined, h: undefined, l: undefined, c: 134.55 }, style: 'line' })
    expect(line).toEqual({ v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z', c: 134.55, vol: 1200000, forming: false, ha: false, ext: true, style: 'line', pick: 'pointed' })
    const half = buildBarReport({ ...base, bar: { ...bar, h: NaN } })
    expect('o' in half || 'h' in half || 'l' in half).toBe(false)
    expect(half.c).toBe(134.55)
  })

  it('volume is the chart\'s own row that starts where the bar does: rows timed in seconds', () => {
    expect(buildBarReport(base).vol).toBe(1200000)
    expect(buildBarReport({ ...base, bar: { ...bar, t: T_1030 - 600 } }).vol).toBe(900000)       // not the last row
  })

  it('volume by start: rows dated by ISO strings (daily, weekly, monthly)', () => {
    const rowsD = [{ t: '2026-12-18', v: 41000000 }, { t: '2026-12-21', v: 52000000 }, { t: '2026-12-22', v: 48300000 }]
    expect(buildBarReport({ ...base, tf: 'D', bar: { ...bar, t: DAY }, volBars: rowsD }).vol).toBe(48300000)
    expect(buildBarReport({ ...base, tf: 'W', bar: { ...bar, t: secOf('2026-12-18') }, volBars: rowsD }).vol).toBe(41000000)
    // a dated row stamped with an hour of its day is still that day's row
    expect(buildBarReport({ ...base, tf: 'D', bar: { ...bar, t: DAY }, volBars: [{ t: '2026-12-21', v: 1 }, { t: DAY + 5 * 3600, v: 777 }] }).vol).toBe(777)
  })

  it('no row starts there, or its volume is not a number: no volume, and the bar still goes', () => {
    for (const volBars of [null, undefined, [], [{ t: T_1030 + 300, v: 5 }], [{ t: T_1030, v: NaN }], [{ t: T_1030, v: '12' }], [{ t: T_1030 }], [null, { t: 'x', v: 3 }], 'rows']) {
      const got = buildBarReport({ ...base, volBars })
      expect('vol' in got, JSON.stringify(volBars)).toBe(false)
      expect(got.c).toBe(134.55)
    }
    expect(buildBarReport({ ...base, volBars: [{ t: T_1030, v: 0 }] }).vol).toBe(0)                 // a real zero is kept
  })

  it('forming, minutes: the newest bar, and its period had not ended when its values were captured', () => {
    const live = { ...base, newest: true }
    expect(buildBarReport({ ...live, nowSec: T_1030 + 299 }).forming).toBe(true)
    expect(buildBarReport({ ...live, nowSec: T_1030 + 300 }).forming).toBe(false)
    expect(buildBarReport({ ...live, tf: '60', nowSec: T_1030 + 3599 }).forming).toBe(true)
    expect(buildBarReport({ ...live, tf: '60', nowSec: T_1030 + 3600 }).forming).toBe(false)
    expect(buildBarReport({ ...live, nowSec: undefined }).forming).toBe(false)
    // not the newest drawn bar: never forming, whatever the clock says
    expect(buildBarReport({ ...base, newest: false, nowSec: T_1030 + 10 }).forming).toBe(false)
  })

  it('forming, daily: until 20:15 in New York on the bar\'s own date, and only the newest bar', () => {
    const day = { ...base, tf: 'D', bar: { ...bar, t: DAY }, newest: true }
    expect(buildBarReport({ ...day, nowSec: utc('2026-12-22T16:00:00Z') }).forming).toBe(true)      // 11:00 in New York that day
    expect(buildBarReport({ ...day, nowSec: utc('2026-12-23T01:14:59Z') }).forming).toBe(true)      // 20:14:59 in New York
    expect(buildBarReport({ ...day, nowSec: utc('2026-12-23T01:15:00Z') }).forming).toBe(false)     // 20:15: the day's bar is finished
    expect(buildBarReport({ ...day, nowSec: utc('2026-12-23T02:30:00Z') }).forming).toBe(false)     // 21:30 in New York, still Dec 22 there
    expect(buildBarReport({ ...day, newest: false, nowSec: utc('2026-12-22T16:00:00Z') }).forming).toBe(false)
  })

  it('forming, weeks and months and counted days: the clock, not "the newest drawn bar"', () => {
    const at = (tf, date, now, newest = true) => buildBarReport({ ...base, tf, bar: { ...bar, t: secOf(date) }, nowSec: utc(now), newest }).forming
    // the week of Dec 14 to 18 ends on Friday the 18th at 20:15 in New York
    expect(at('W', '2026-12-14', '2026-12-18T20:00:00Z')).toBe(true)
    expect(at('W', '2026-12-14', '2026-12-19T15:00:00Z')).toBe(false)       // Saturday: the newest weekly bar is a finished bar
    expect(at('W', '2026-12-18', '2026-12-19T15:00:00Z')).toBe(false)       // the same week, dated by its Friday
    // December ends on Thursday the 31st at 20:15
    expect(at('M', '2026-12-01', '2026-12-31T20:00:00Z')).toBe(true)
    expect(at('M', '2026-12-01', '2027-01-02T15:00:00Z')).toBe(false)       // Saturday January 2: December's bar is finished
    // a 2 day bar from Monday the 21st ends on Tuesday at 20:15
    expect(at('2D', '2026-12-21', '2026-12-22T16:00:00Z')).toBe(true)
    expect(at('2D', '2026-12-21', '2026-12-23T01:15:00Z')).toBe(false)
    for (const tf of ['W', 'M', '2D', '3W']) expect(at(tf, '2026-12-21', '2026-12-22T16:00:00Z', false), tf).toBe(false)
  })

  it('forming is judged when the values were captured, not at the press (a bar held on, then reported)', () => {
    const live = { ...base, newest: true }
    // held 20 seconds before the press, and the bar ended 10 seconds before the press: these are a forming bar's values
    expect(buildBarReport({ ...live, nowSec: T_1030 + 310, capturedSec: T_1030 + 290 }).forming).toBe(true)
    expect(buildBarReport({ ...live, nowSec: T_1030 + 310 }).forming).toBe(false)
    expect(buildBarReport({ ...live, nowSec: T_1030 + 310, capturedSec: T_1030 + 300 }).forming).toBe(false)
  })

  it('the switches are real booleans; the style is one of the six or left out; an unknown pick is "pointed"', () => {
    const got = buildBarReport({ ...base, ha: 1, ext: undefined, style: 'renko', pick: 'guessed' })
    expect(got.ha).toBe(true)
    expect(got.ext).toBe(false)
    expect('style' in got).toBe(false)
    expect(got.pick).toBe('pointed')
    for (const style of ['candles', 'hollow', 'hlc', 'bars', 'line', 'area']) expect(buildBarReport({ ...base, style }).style).toBe(style)
    for (const pick of ['pointed', 'held', 'nearest', 'newest']) expect(buildBarReport({ ...base, pick }).pick).toBe(pick)
  })

  it('null without a symbol, a bar, a time or a finite close', () => {
    expect(buildBarReport({ ...base, sym: '' })).toBeNull()
    expect(buildBarReport({ ...base, sym: '   ' })).toBeNull()
    expect(buildBarReport({ ...base, sym: undefined })).toBeNull()
    expect(buildBarReport({ ...base, bar: null })).toBeNull()
    expect(buildBarReport({ ...base, bar: { ...bar, c: NaN } })).toBeNull()
    expect(buildBarReport({ ...base, bar: { ...bar, t: NaN } })).toBeNull()
    expect(buildBarReport({ ...base, bar: { ...bar, t: 1e18 } })).toBeNull()       // a time no date can hold
    expect(buildBarReport()).toBeNull()
  })
})

describe('chartReportItem: the row a menu draws', () => {
  const picked = { bar: { t: T_1030, o: 134.2, h: 134.8, l: 133.9, c: 134.55 }, pick: 'held', newest: false }
  const args = { sym: 'NVDA', tf: '5', picked, volBars: [{ t: T_1030, v: 1200000 }], ha: false, ext: true, style: 'candles', nowSec: utc('2026-12-23T17:00:00Z') }

  it('has the id every menu keys on and names the bar that will be reported', () => {
    const item = chartReportItem(args)
    expect(item.id).toBe('report-bar')
    expect(item.label).toBe('Report this bar (Dec 22 10:30 ET)')
    expect(Object.keys(item).sort()).toEqual(['id', 'label', 'onSelect'])
    expect(door.openReport).not.toHaveBeenCalled()                  // building the row opens nothing
  })

  it('the label is worded for the timeframe and the year', () => {
    expect(chartReportItem({ ...args, tf: 'D', picked: { ...picked, bar: { ...picked.bar, t: DAY } } }).label).toBe('Report this bar (Dec 22, 2026)')
    expect(chartReportItem({ ...args, tf: 'M', picked: { ...picked, bar: { ...picked.bar, t: utc('2026-12-01T00:00:00Z') } } }).label).toBe('Report this bar (Dec 2026)')
    expect(chartReportItem({ ...args, nowSec: utc('2027-02-01T17:00:00Z') }).label).toBe('Report this bar (Dec 22, 2026 10:30 ET)')
  })

  it('a press opens the report panel once, with exactly the kind, the context and the element to return to', () => {
    const returnTo = document.createElement('div')
    const item = chartReportItem({ ...args, returnTo })
    item.onSelect()
    expect(door.openReport).toHaveBeenCalledTimes(1)
    expect(door.openReport.mock.calls[0]).toEqual([{
      kind: 'problem',
      context: {
        symbol: 'NVDA', timeframe: '5',
        bar: { v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z', o: 134.2, h: 134.8, l: 133.9, c: 134.55, vol: 1200000, forming: false, ha: false, ext: true, style: 'candles', pick: 'held' },
      },
      returnTo,
    }])
    expect(door.openReport.mock.calls[0][0].returnTo).toBe(returnTo)
    expect('prefill' in door.openReport.mock.calls[0][0]).toBe(false)           // no prefill (B4)
  })

  it('a held bar is as old as its hold: "still forming" is judged at that moment', () => {
    const live = { bar: picked.bar, pick: 'held', newest: true, ageMs: 20000 }
    chartReportItem({ ...args, picked: live, nowSec: T_1030 + 310 }).onSelect()
    expect(door.openReport.mock.calls[0][0].context.bar.forming).toBe(true)
    door.openReport.mockClear()
    chartReportItem({ ...args, picked: { ...live, ageMs: 0 }, nowSec: T_1030 + 310 }).onSelect()
    expect(door.openReport.mock.calls[0][0].context.bar.forming).toBe(false)
  })

  it('no report panel on the page (a route outside the app shell): no row, since a press would do nothing', () => {
    door.mounted = false
    expect(chartReportItem(args)).toBeNull()
    door.mounted = true
    expect(chartReportItem(args)).not.toBeNull()
  })

  it('a symbol a report cannot carry: no row. The rule is the report\'s own, held to it here', async () => {
    const { collectReportContext } = await import('../help/reportContext')
    const sent = { v: 1, tf: '5', start: '2026-12-22T15:30:00Z', o: 134.2, h: 134.8, l: 133.9, c: 134.55, forming: false, ha: false, ext: true, style: 'candles', pick: 'held' }
    const syms = ['NVDA', 'BRK-B', 'BRK.B', '^GSPC', 'EURUSD=X', 'X:BTCUSD', 'SPY/QQQ', 'nvda', '$IDX:AI', 'MY:NAME_X', 'SECTOR:XLK@AAPL', 'NV DA', 'A'.repeat(24), 'A'.repeat(25)]
    for (const sym of syms) {
      // the row is offered exactly when the report's context would keep the bar under that symbol
      const kept = collectReportContext({ symbol: sym, bar: { ...sent, sym } }).bar
      expect(!!chartReportItem({ ...args, sym }), sym).toBe(!!kept && kept.sym === sym.trim().toUpperCase())
    }
    expect(syms.filter((sym) => chartReportItem({ ...args, sym }))).toEqual(['NVDA', 'BRK-B', 'BRK.B', '^GSPC', 'EURUSD=X', 'X:BTCUSD', 'SPY/QQQ', 'nvda', 'A'.repeat(24)])
  })

  it('no bar, no row', () => {
    expect(chartReportItem({ ...args, picked: null })).toBeNull()
    expect(chartReportItem({ ...args, sym: '' })).toBeNull()
    expect(chartReportItem({ ...args, picked: { bar: { t: T_1030, c: NaN }, pick: 'pointed', newest: false } })).toBeNull()
    expect(chartReportItem()).toBeNull()
  })
})

describe('withReportRow: the row rides in the sections the app-root menu is sent', () => {
  const row = { id: 'report-bar', label: 'Report this bar (Dec 22 10:30 ET)', onSelect: () => {} }
  const region = { id: 'region', title: 'Chart', items: [{ id: 'a', label: 'A' }] }
  const view = { id: 'view', items: [{ id: 'reset', label: 'Reset view' }, { id: 'chart-set', label: 'Chart settings' }] }

  it('the row becomes the LAST row of the view group; every other group is the same object', () => {
    const before = [region, view]
    const out = withReportRow(before, row)
    expect(out).toHaveLength(2)
    expect(out[0]).toBe(region)
    expect(out[1].id).toBe('view')
    expect(out[1].items.map((i) => i.id)).toEqual(['reset', 'chart-set', 'report-bar'])
    expect(out[1].items.at(-1)).toBe(row)
  })
  it('what it was given is never changed (the chart builds its sections once and may reuse them)', () => {
    const before = [region, view]
    withReportRow(before, row)
    expect(before).toEqual([region, view])
    expect(view.items.map((i) => i.id)).toEqual(['reset', 'chart-set'])
  })
  it('no row: the very same sections come back', () => {
    const before = [region, view]
    expect(withReportRow(before, null)).toBe(before)
    expect(withReportRow(before, undefined)).toBe(before)
  })
  it('no view group to carry it: one is added LAST, holding only the row', () => {
    const out = withReportRow([region], row)
    expect(out.map((s) => s.id)).toEqual(['region', 'view'])
    expect(out[1].items).toEqual([row])
    expect(withReportRow([], row)).toEqual([{ id: 'view', items: [row] }])
  })
  it('two view groups (never sent today): the row goes into the last one only', () => {
    const second = { id: 'view', items: [{ id: 'x', label: 'X' }] }
    const out = withReportRow([view, region, second], row)
    expect(out[0]).toBe(view)
    expect(out[2].items.map((i) => i.id)).toEqual(['x', 'report-bar'])
  })
  it('a view group with no items list still takes the row; a holed list and a non-list do not throw', () => {
    expect(withReportRow([{ id: 'view' }], row)).toEqual([{ id: 'view', items: [row] }])
    expect(withReportRow([null, view], row)[1].items.at(-1)).toBe(row)
    expect(withReportRow(undefined, row)).toBeUndefined()
    expect(withReportRow('nope', row)).toBe('nope')
  })
})

describe('markersCarryAmounts: which host markers are the member\'s amounts', () => {
  const mk = (text) => ({ time: '2025-07-31', position: 'belowBar', shape: 'arrowUp', text })
  it('a trade marker with a share count is one, in either direction and any letter case', () => {
    for (const text of ['BUY 100', 'SHORT 250', 'SELL 40', 'COVER 12', 'buy 100', ' BUY  1,000', 'BUY $5000']) {
      expect(markersCarryAmounts([mk(text)]), text).toBe(true)
    }
    expect(markersCarryAmounts([mk('BOUGHT'), mk('BUY 100')])).toBe(true)
  })
  it('a teaching marker, a trade marker with no count and a marker with no words are not', () => {
    for (const text of ['BUY', 'SELL Win', 'COVER Loss', 'BOUGHT', 'SHORTED', 'CLOSED UNDER', 'E', 'Q3 2025', '100', 'REBUY 100', '']) {
      expect(markersCarryAmounts([mk(text)]), text).toBe(false)
    }
    expect(markersCarryAmounts([{ time: '2025-07-31' }, null, { text: 100 }])).toBe(false)
  })
  it('no markers at all, or not a list: no', () => {
    expect(markersCarryAmounts([])).toBe(false)
    expect(markersCarryAmounts(null)).toBe(false)
    expect(markersCarryAmounts(undefined)).toBe(false)
    expect(markersCarryAmounts('BUY 100')).toBe(false)
  })

  it('one array is read once: the chart asks on every render, and the answer is kept for that array', () => {
    let reads = 0
    const counted = (text) => ({ get text() { reads += 1; return text } })
    const markers = [counted('BOUGHT'), counted('SELL Win')]
    expect(markersCarryAmounts(markers)).toBe(false)
    const first = reads
    expect(first, 'NON-VACUITY: the markers were read').toBeGreaterThan(0)
    expect(markersCarryAmounts(markers)).toBe(false)
    expect(reads).toBe(first)
    // another array with the same markers is read again
    expect(markersCarryAmounts([...markers])).toBe(false)
    expect(reads).toBe(first * 2)
    // and so is the same array once a trade has been added to it
    markers.push({ text: 'BUY 100' })
    expect(markersCarryAmounts(markers)).toBe(true)
  })
})
