import { describe, it, expect } from 'vitest'
import { fmtWeekRange } from './weekLabel'

describe('fmtWeekRange: the week header label', () => {
  it('a week that crosses New Year names both years (was "Dec 28 – Jan 1, 2026")', () => {
    expect(fmtWeekRange('2026-12-28', '2027-01-01')).toBe('Dec 28, 2026 – Jan 1, 2027')
  })
  it('the first full week of a year carries that year', () => {
    expect(fmtWeekRange('2027-01-04', '2027-01-08')).toBe('Jan 4–8, 2027')
  })
  it('within one month', () => {
    expect(fmtWeekRange('2026-12-07', '2026-12-11')).toBe('Dec 7–11, 2026')
  })
  it('across two months of one year', () => {
    expect(fmtWeekRange('2026-11-30', '2026-12-04')).toBe('Nov 30 – Dec 4, 2026')
  })
})
