import { describe, it, expect } from 'vitest'
import { periodRange, REPORT_PERIODS } from './reportParts'

describe('the days of a report’s period, in New York', () => {
  it.each([
    ['week', '2026-12-28', { from: '2026-12-28', to: '2026-12-28' }],        // a Monday is the first day of its week
    ['week', '2026-12-27', { from: '2026-12-21', to: '2026-12-27' }],        // a Sunday is the last
    ['week', '2026-01-01', { from: '2025-12-29', to: '2026-01-01' }],
    ['month', '2026-02-28', { from: '2026-02-01', to: '2026-02-28' }],
    ['last-month', '2026-03-31', { from: '2026-02-01', to: '2026-02-28' }],
    ['last-month', '2026-01-15', { from: '2025-12-01', to: '2025-12-31' }],
    ['last-month', '2028-03-01', { from: '2028-02-01', to: '2028-02-29' }],
    ['ytd', '2026-12-28', { from: '2026-01-01', to: '2026-12-28' }],
    ['all', '2026-12-28', { from: null, to: null }],
  ])('%s on %s', (period, today, range) => { expect(periodRange(period, today)).toEqual(range) })

  it('every period offered has days, and only "all" has no ends', () => {
    for (const [key] of REPORT_PERIODS) expect(Boolean(periodRange(key, '2026-12-28').from)).toBe(key !== 'all')
  })
})
