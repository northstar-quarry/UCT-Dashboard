import { describe, it, expect } from 'vitest'
import { chartSummary, chartSeconds, isIntradayTf, scrubSpoken, trendWords, visibleBars } from './chartSummary'
import { toChartTime } from './barTime'

const NOW = new Date('2026-12-22T17:00:00Z')

// A daily series, Sep 1 .. Dec 22 2026 (weekdays are not the point; every day is a bar).
function daily(from, n, fn) {
  const out = []
  const d0 = Date.UTC(...from)
  for (let i = 0; i < n; i++) {
    const d = new Date(d0 + i * 86400000)
    const iso = d.toISOString().slice(0, 10)
    const { o, h, l, c } = fn(i)
    out.push({ t: iso, o, h, l, c, v: 1000 })
  }
  return out
}

describe('chartSeconds / visibleBars', () => {
  it('reads a date string, a business day and chart seconds on one axis', () => {
    expect(chartSeconds('2026-12-03')).toBe(Date.UTC(2026, 11, 3) / 1000)
    expect(chartSeconds({ year: 2026, month: 12, day: 3 })).toBe(Date.UTC(2026, 11, 3) / 1000)
    expect(chartSeconds(1700000000)).toBe(1700000000)
    expect(Number.isNaN(chartSeconds(null))).toBe(true)
  })
  it('keeps only the bars inside the reported range, and says nothing without one', () => {
    const bars = daily([2026, 8, 1], 10, (i) => ({ o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i }))
    expect(visibleBars(bars, null)).toBe(null)
    const shown = visibleBars(bars, { from: '2026-09-03', to: { year: 2026, month: 9, day: 5 } })
    expect(shown.map((b) => b.t)).toEqual(['2026-09-03', '2026-09-04', '2026-09-05'])
  })
  it('intraday bars (unix seconds) are compared in the chart\'s ET-shifted seconds', () => {
    const t0 = Date.UTC(2026, 11, 21, 14, 30) / 1000   // 9:30 AM ET
    const bars = [0, 1, 2, 3].map((k) => ({ t: t0 + k * 300, o: 1, h: 1, l: 1, c: 1 }))
    const shown = visibleBars(bars, { from: toChartTime(t0 + 300), to: toChartTime(t0 + 600) })
    expect(shown.map((b) => b.t)).toEqual([t0 + 300, t0 + 600])
  })
})

describe('chartSummary', () => {
  const bars = daily([2026, 8, 22], 92, (i) => {
    // 140.20 -> 181.25 over the window, with a high on Dec 3 and a low on Oct 7
    const c = 140.2 + (41.05 * i) / 91
    return { o: i === 0 ? 140.2 : c - 0.1, h: c + 0.5, l: c - 0.5, c: i === 91 ? 181.25 : c }
  })
  bars[72].h = 183.4   // 2026-12-03
  bars[15].l = 138.1   // 2026-10-07

  it('says the symbol, the span, the last price, the move, the high and low with dates, and the trend', () => {
    const out = chartSummary({ sym: 'NVDA', tf: 'D', bars, range: { from: '2026-09-22', to: '2026-12-22' }, now: NOW })
    expect(out.text).toBe(
      'NVDA daily chart, Sep 22 to Dec 22. Last 181.25, up 41.05 or 29.28 percent since Sep 22. '
      + 'High 183.40 on Dec 3, low 138.10 on Oct 7. Trend: rising strongly, near the high.',
    )
  })

  it('a view that ends before the newest bar says "closed at" on its own last day, not "last"', () => {
    const out = chartSummary({ sym: 'NVDA', tf: 'D', bars, range: { from: '2026-09-22', to: '2026-10-07' }, now: NOW })
    expect(out.text).toMatch(/^NVDA daily chart, Sep 22 to Oct 7\. Closed at [\d.,]+ on Oct 7, (up|down) /)
    expect(out.text).not.toMatch(/Last /)
  })

  it('a falling range reads "down" with the true minus nowhere in speech', () => {
    const fall = daily([2026, 11, 1], 10, (i) => ({ o: 100 - i, h: 100.5 - i, l: 99.5 - i, c: 99.8 - i }))
    const out = chartSummary({ sym: 'XYZ', tf: 'D', bars: fall, range: { from: '2026-12-01', to: '2026-12-10' }, now: NOW })
    expect(out.text).toContain('Last 90.80, down 9.20 or 9.20 percent since Dec 1.')
    expect(out.text).toContain('Trend: falling, near the low.')
    expect(out.text).not.toMatch(/[\u2212-]\d/)
  })

  it('the key ignores a tick (same days on screen) and changes with the range, the symbol and the timeframe', () => {
    const r = { from: '2026-09-22', to: '2026-12-22' }
    const a = chartSummary({ sym: 'NVDA', tf: 'D', bars, range: r, now: NOW })
    const ticked = bars.map((b, i) => (i === bars.length - 1 ? { ...b, c: b.c + 1.37 } : b))
    const b = chartSummary({ sym: 'NVDA', tf: 'D', bars: ticked, range: r, now: NOW })
    expect(b.text).not.toBe(a.text)
    expect(b.key).toBe(a.key)
    expect(chartSummary({ sym: 'NVDA', tf: 'D', bars, range: { from: '2026-10-01', to: r.to }, now: NOW }).key).not.toBe(a.key)
    expect(chartSummary({ sym: 'AMD', tf: 'D', bars, range: r, now: NOW }).key).not.toBe(a.key)
    expect(chartSummary({ sym: 'NVDA', tf: 'W', bars, range: r, now: NOW }).key).not.toBe(a.key)
  })

  it('no range yet: only the newest price, never a made-up window', () => {
    const out = chartSummary({ sym: 'NVDA', tf: 'D', bars, range: null, now: NOW })
    expect(out.text).toBe('NVDA daily chart. Last 181.25, Dec 22.')
  })

  it('nothing to say without bars or a symbol', () => {
    expect(chartSummary({ sym: 'NVDA', tf: 'D', bars: [], now: NOW })).toBe(null)
    expect(chartSummary({ sym: '', tf: 'D', bars, now: NOW })).toBe(null)
  })

  it('intraday dates and times are New York time with "ET"', () => {
    const t0 = Date.UTC(2026, 11, 21, 14, 30) / 1000   // Dec 21, 9:30 AM ET
    const ib = [0, 1, 2].map((k) => ({ t: t0 + k * 300, o: 10, h: k === 1 ? 12 : 10.5, l: 9.5, c: 10 + k * 0.1 }))
    const out = chartSummary({ sym: 'SPY', tf: '5', bars: ib, range: { from: toChartTime(t0), to: toChartTime(t0 + 600) }, now: NOW })
    expect(out.text).toContain('SPY 5-minute chart, Dec 21.')
    expect(out.text).toContain('High 12.00 on Dec 21, 9:35 AM ET')
  })
})

describe('trendWords / isIntradayTf / scrubSpoken', () => {
  it('words for the move and where the price sits', () => {
    expect(trendWords(0.2, 10, 11, 9)).toBe('roughly flat')
    expect(trendWords(3, 10.95, 11, 9)).toBe('rising, near the high')
    expect(trendWords(-12, 9.02, 11, 9)).toBe('falling steeply, near the low')
  })
  it('intraday timeframes', () => {
    expect(isIntradayTf('5')).toBe(true)
    expect(isIntradayTf('60')).toBe(true)
    expect(isIntradayTf('D')).toBe(false)
    expect(isIntradayTf('W')).toBe(false)
  })
  it('the scrub line: date, price, move, in words', () => {
    expect(scrubSpoken({ price: 183.4, changePct: 4.2, label: 'Dec 3, 2026' })).toBe('Dec 3, 2026, 183.40, up 4.20 percent')
    expect(scrubSpoken({ price: 10, changePct: null, label: 'Dec 3, 2026' })).toBe('Dec 3, 2026, 10.00')
    expect(scrubSpoken(null)).toBe(null)
  })
})
