import { describe, it, expect } from 'vitest'
import { fmtDay, fmtPe, fmtPrice, fmtVolume, keyStats } from './stockPageModel'

describe('stock page key stats (audit #13)', () => {
  it('every cell, in reading order, from the live row and /api/fundamentals', () => {
    const live = { day_open: 180.1, day_high: 183.25, day_low: 179, volume: 212345678 }
    const fund = { avg_vol: 198000000, market_cap: '$4.41T', forward_pe: 31.27, week52_high: 212.19, week52_low: 86.62,
      next_earnings: '2027-02-25' }
    const now = new Date('2026-12-22T15:00:00Z')
    expect(keyStats(live, fund, now).map((s) => [s.label, s.value])).toEqual([
      ['Open', '180.10'], ['High', '183.25'], ['Low', '179.00'], ['Volume', '212.3M'], ['Avg vol', '198.0M'],
      ['Mkt cap', '$4.41T'], ['P/E (fwd)', '31.3'], ['52W high', '212.19'], ['52W low', '86.62'],
      ['Next earnings', 'Feb 25, 2027'],
    ])
  })
  it('what is not known is a dash, never a 0, and the grid keeps its shape', () => {
    const empty = keyStats(null, null)
    expect(empty).toHaveLength(10)
    expect(empty.every((s) => s.value === '—')).toBe(true)
    expect(keyStats({ day_open: 0, volume: 0 }, { forward_pe: -4, market_cap: '  ' }).slice(0, 7).map((s) => s.value))
      .toEqual(['—', '—', '—', '—', '—', '—', '—'])
  })
  it('formats', () => {
    expect(fmtPrice(1234.5)).toBe('1,234.50')
    expect(fmtVolume(950)).toBe('950')
    expect(fmtVolume(12_340)).toBe('12K')
    expect(fmtVolume(999_999)).toBe('1.0M') // was "1000.0K"
    expect(fmtVolume(3.2e9)).toBe('3.20B')
    expect(fmtPrice(0.0045)).toBe('0.0045') // was "0.00"
    expect(fmtPe(null)).toBe('—')
    // a calendar date is never shifted by a time zone; this year's drops the year
    expect(fmtDay('2026-03-01', new Date('2026-01-05T00:00:00Z'))).toBe('Mar 1')
    expect(fmtDay('not a date')).toBe('—')
  })
})
