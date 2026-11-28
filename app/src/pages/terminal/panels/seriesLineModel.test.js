// The shared line picture (CAP, ECOS, NHNL): a null lifts the pen (never 0), thinning keeps the ends and every
// break, one value is not a line, and the span words.
import { describe, it, expect } from 'vitest'
import {
  SPAN_YEARS, dayWords, dayX, etDay, isoOfX, lineChart, parseSpan, pathThrough, spanStart, thinPoints, yearsBefore,
} from './seriesLineModel'

describe('the line', () => {
  it('a null lifts the pen: two strokes, never a line through zero', () => {
    expect(pathThrough([{ x: 0, y: 1 }, { x: 1, y: 2 }, null, { x: 3, y: 4 }])).toBe('M0 1 L1 2 M3 4')
    const c = lineChart([{ key: 'a', points: [{ x: 0, v: 10 }, { x: 1, v: 20 }, { x: 2, v: null }, { x: 3, v: 30 }] }])
    expect(c.series[0].path.match(/M/g)).toHaveLength(2)
    expect(c.min).toBe(10)                           // the null is not a value: the range starts at 10, not 0
    expect(c.series[0].count).toBe(3)
    expect(c.series[0].low).toEqual({ x: 0, v: 10 })
    expect(c.series[0].high).toEqual({ x: 3, v: 30 })
    expect(c.series[0].last).toEqual({ x: 3, v: 30 })
  })

  it('one value is not a line; withZero puts zero in the range', () => {
    expect(lineChart([{ key: 'a', points: [{ x: 0, v: 5 }] }])).toBeNull()
    expect(lineChart([])).toBeNull()
    expect(lineChart([{ key: 'a', points: [{ x: 0, v: 5 }, { x: 1, v: 9 }] }], { withZero: true }).min).toBe(0)
  })

  it('x is laid out by its own value (a time scale), not by index', () => {
    const c = lineChart([{ key: 'a', points: [{ x: 0, v: 1 }, { x: 1, v: 2 }, { x: 10, v: 3 }] }], { w: 102, padX: 1 })
    expect(c.series[0].path).toBe('M1 112 L11 60 L101 8')
  })

  it('thinning keeps the first, the last, and both sides of every break', () => {
    const pts = Array.from({ length: 1000 }, (_, i) => ({ x: i, v: i === 500 ? null : i }))
    const t = thinPoints(pts, 100)
    expect(t.length).toBeLessThan(140)
    expect(t[0]).toBe(pts[0])
    expect(t[t.length - 1]).toBe(pts[999])
    expect(t).toContain(pts[499])
    expect(t).toContain(pts[500])
    expect(t).toContain(pts[501])
    expect(thinPoints(pts.slice(0, 50), 100)).toHaveLength(50)
  })
})

describe('days and spans', () => {
  it('a day as x and back; words always carry the year', () => {
    expect(isoOfX(dayX('2031-03-03'))).toBe('2031-03-03')
    expect(dayX('2031-3-3')).toBeNull()
    expect(dayWords('2031-03-03')).toBe('Mar 3, 2031')
  })

  it('the span words; ALL and MAX are listed stocks, so they are not span words', () => {
    expect(Object.keys(SPAN_YEARS)).toEqual(['1Y', '2Y', '5Y', '10Y', '20Y', 'HISTORY'])
    expect(parseSpan('10y')).toBe('10Y')
    for (const no of ['ALL', 'MAX', '3Y', '', 'toString']) expect(parseSpan(no)).toBeNull()
    expect(spanStart('5Y', '2031-03-03')).toBe('2026-03-03')
    expect(spanStart('HISTORY', '2031-03-03')).toBeNull()
    expect(yearsBefore('2032-02-29', 1)).toBe('2031-02-28')
  })

  it('today in New York, not in UTC', () => {
    expect(etDay(Date.UTC(2031, 2, 4, 3, 0))).toBe('2031-03-03')   // 22:00 ET on the 3rd
    expect(etDay(Date.UTC(2031, 2, 4, 15, 0))).toBe('2031-03-04')
  })
})
