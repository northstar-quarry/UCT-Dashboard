import { describe, it, expect } from 'vitest'
import {
  daysBetween, rangeTarget, minDate, indexWindow, toPercent, fromPercent, easeInOutCubic,
  interpolateWindow, zoomDuration, ZOOM_MS, matchRange, tickSpanFor, spanWords, rangeReadout,
} from './viewWindow'

// Weekday sessions from a start date — synthetic, no market values.
function sessions(from, n) {
  const out = []
  const d = new Date(`${from}T00:00:00Z`)
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const DATES = sessions('2020-01-01', 1600)
const TODAY = DATES[DATES.length - 1]
const RANGES = [
  { id: '90d', days: 90 }, { id: '1y', days: 365 }, { id: '5y', days: 1825 }, { id: 'Max', days: null },
]

describe('the target and the loaded window', () => {
  it('a range targets `days` back from today, Max targets the start of the record', () => {
    expect(rangeTarget({ days: 90 }, '2026-12-01', '2008-01-02')).toEqual({ from: '2026-09-02', to: '2026-12-01' })
    expect(rangeTarget({ days: null }, '2026-12-01', '2008-01-02').from).toBe('2008-01-02')
  })

  it('the loaded window only widens (minDate)', () => {
    expect(minDate('2025-01-01', '2026-01-01')).toBe('2025-01-01')
    expect(minDate(null, '2026-01-01')).toBe('2026-01-01')
    expect(minDate('2026-01-01', null)).toBe('2026-01-01')
  })

  it('daysBetween counts calendar days', () => {
    expect(daysBetween('2026-01-01', '2026-01-31')).toBe(30)
    expect(daysBetween('x', '2026-01-31')).toBeNull()
  })
})

describe('indexWindow maps dates to sessions', () => {
  it('first session on/after from, last on/before to', () => {
    const w = indexWindow(['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'], '2026-01-03', '2026-01-06')
    expect(w).toEqual({ start: 1, end: 2 })
  })
  it('an open end runs to the newest session', () => {
    expect(indexWindow(DATES, DATES[10], null)).toEqual({ start: 10, end: DATES.length - 1 })
  })
  it('⛔ a window holding no session falls back to everything, never to an empty chart', () => {
    expect(indexWindow(DATES, '2031-01-01', '2032-01-01')).toEqual({ start: 0, end: DATES.length - 1 })
    expect(indexWindow(['d000000', 'd000001'], '2026-01-01', '2026-02-01')).toEqual({ start: 0, end: 1 })
  })
})

describe('percent windows round-trip', () => {
  it('toPercent / fromPercent', () => {
    const n = 101
    expect(toPercent({ start: 25, end: 100 }, n)).toEqual({ start: 25, end: 100 })
    expect(fromPercent({ start: 25.4, end: 99.6 }, n)).toEqual({ start: 25, end: 100 })
    expect(fromPercent({ start: -5, end: 140 }, n)).toEqual({ start: 0, end: 100 })
  })
})

describe('the zoom animation', () => {
  it('easeInOutCubic: 0 → 0, ½ → ½, 1 → 1, symmetric and monotonic', () => {
    expect(easeInOutCubic(0)).toBe(0)
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5)
    expect(easeInOutCubic(1)).toBe(1)
    expect(easeInOutCubic(0.25) + easeInOutCubic(0.75)).toBeCloseTo(1)
    let prev = -1
    for (let t = 0; t <= 1; t += 0.05) { const v = easeInOutCubic(t); expect(v).toBeGreaterThanOrEqual(prev); prev = v }
    expect(easeInOutCubic(2)).toBe(1)
  })
  it('interpolates both edges from a to b', () => {
    const a = { start: 0, end: 100 }
    const b = { start: 80, end: 100 }
    expect(interpolateWindow(a, b, 0)).toEqual(a)
    expect(interpolateWindow(a, b, 1)).toEqual(b)
    expect(interpolateWindow(a, b, 0.5).start).toBeCloseTo(40)
  })
  it('runs ~350 ms, and not at all for a reader who asked for reduced motion', () => {
    expect(zoomDuration(false)).toBe(ZOOM_MS)
    expect(ZOOM_MS).toBeGreaterThanOrEqual(250)
    expect(ZOOM_MS).toBeLessThanOrEqual(450)
    expect(zoomDuration(true)).toBe(0)
  })
})

describe('the range tabs follow the view', () => {
  const opts = { today: TODAY, maxFrom: DATES[0], loadedFrom: DATES[0] }
  it('a window exactly on a range matches it', () => {
    const w = indexWindow(DATES, rangeTarget({ days: 365 }, TODAY, DATES[0]).from, TODAY)
    expect(matchRange(w, DATES, RANGES, opts)).toBe('1y')
  })
  it('a few sessions off still matches (weekends, holidays)', () => {
    const w = indexWindow(DATES, rangeTarget({ days: 90 }, TODAY, DATES[0]).from, TODAY)
    expect(matchRange({ ...w, start: w.start + 2 }, DATES, RANGES, opts)).toBe('90d')
  })
  it('the whole loaded record matches Max when it starts at the record start', () => {
    expect(matchRange({ start: 0, end: DATES.length - 1 }, DATES, RANGES, opts)).toBe('Max')
    expect(matchRange({ start: 0, end: DATES.length - 1 }, DATES, RANGES, { ...opts, loadedFrom: DATES[5] })).not.toBe('Max')
  })
  it('⛔ dragged off the newest session, or to an odd width, no tab is lit', () => {
    const w = indexWindow(DATES, rangeTarget({ days: 365 }, TODAY, DATES[0]).from, TODAY)
    expect(matchRange({ start: w.start - 40, end: w.end - 40 }, DATES, RANGES, opts)).toBeNull()
    expect(matchRange({ start: w.start + 30, end: w.end }, DATES, RANGES, opts)).toBeNull()
  })
})

describe('the visible-range readout', () => {
  it('tick granularity buckets by visible span', () => {
    expect(tickSpanFor(90)).toBe(tickSpanFor(150))
    expect(tickSpanFor(365)).not.toBe(tickSpanFor(90))
    expect(tickSpanFor(6900)).toBeGreaterThan(2200)
  })
  it('span in words', () => {
    expect(spanWords('2026-11-10', '2026-11-30')).toBe('21 days')
    expect(spanWords('2026-06-01', '2026-12-01')).toBe('6.0 mo')
    expect(spanWords('2008-01-02', '2026-11-30')).toBe('18.9 yrs')
  })
  it('"Jan 2, 2008 → Nov 30, 2026" and "18.9 yrs · 4,762 sessions"', () => {
    const dates = sessions('2008-01-02', 4762)
    const r = rangeReadout(dates, { start: 0, end: dates.length - 1 })
    expect(r.range).toMatch(/^Jan 2, 2008 → /)
    expect(r.extent).toMatch(/yrs · 4,762 sessions$/)
  })
})

describe('history behind the view (owner 2026-12-04: drag anywhere)', () => {
  it('loads one more span, at least a year, never before the floor', async () => {
    const { historyBehind } = await import('./viewWindow')
    expect(historyBehind('2026-09-05', '2026-12-04', '2008-01-02')).toBe('2025-09-05')
    expect(historyBehind('2021-12-04', '2026-12-04', '2008-01-02') < '2017-01-01').toBe(true)
    expect(historyBehind('2009-01-01', '2026-12-04', '2008-01-02')).toBe('2008-01-02')
  })
  it('fetches more only when the view nears the oldest loaded session', async () => {
    const { extendFloor } = await import('./viewWindow')
    expect(extendFloor({ start: 10, end: 260 }, 500, '2024-12-04', '2026-12-04', '2008-01-02')).toBe('2022-12-05')
    expect(extendFloor({ start: 250, end: 499 }, 500, '2024-12-04', '2026-12-04', '2008-01-02')).toBeNull()
    expect(extendFloor({ start: 0, end: 200 }, 500, '2008-01-02', '2026-12-04', '2008-01-02')).toBeNull()
  })
})
