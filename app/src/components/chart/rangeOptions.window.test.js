// rangeWindow: the bars a range button frames (what StockChart prepareRange widens the render window to).
//   W1 1Y on two years of daily-spaced rows: about half of them, counted back from the newest
//   W2 YTD: back to Jan 1 of the newest bar's year
//   W3 a range longer than the history: from 0 (never left of the first bar), the span still the range's
//   W4 'origin', one row, unordered times: null
import { describe, it, expect } from 'vitest'
import { rangeWindow, RANGE_OPTS, RANGE_REST_MS } from './rangeOptions'

const DAY = 86400000
const last = Date.UTC(2026, 11, 4)
describe('rangeWindow', () => {
  it('W1 1Y of two years of rows: half of them back from the newest', () => {
    const first = Date.UTC(2024, 11, 4)
    const n = 731
    const w = rangeWindow(first, last, n - 1, 12)
    expect(Math.round(w.span)).toBe(365)
    expect(Math.round(w.from)).toBe(n - 1 - 365)
  })
  it('W2 YTD: back to Jan 1 of the newest bar year', () => {
    const first = Date.UTC(2024, 11, 4)
    const w = rangeWindow(first, last, 730, 'ytd')
    expect(Math.round(w.span)).toBe(Math.round((last - Date.UTC(2026, 0, 1)) / DAY))
  })
  it('W3 a range longer than the history starts at the first bar', () => {
    const first = Date.UTC(2026, 5, 4)
    const w = rangeWindow(first, last, 183, 60)
    expect(w.from).toBe(0)
    expect(w.span).toBeGreaterThan(183)
  })
  it('W4 origin, one row and unordered times answer null', () => {
    expect(rangeWindow(0, last, 100, 'origin')).toBe(null)
    expect(rangeWindow(0, last, 0, 12)).toBe(null)
    expect(rangeWindow(last, last, 100, 12)).toBe(null)
    expect(rangeWindow(NaN, last, 100, 12)).toBe(null)
  })
  it('every button of the bar but Origin has a window; the rest is a positive time', () => {
    for (const [, val] of RANGE_OPTS) expect(rangeWindow(Date.UTC(2010, 0, 1), last, 4000, val) === null).toBe(val === 'origin')
    expect(RANGE_REST_MS).toBeGreaterThan(0)
  })
})
