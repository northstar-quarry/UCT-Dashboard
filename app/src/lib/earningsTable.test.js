import { describe, it, expect } from 'vitest'
import { earningsTable } from './earningsTable'

const q = (fy, fq, x = {}) => ({ fiscal_year: fy, fiscal_quarter: fq, period_end: '2026-10-31', ...x })
const NOW = Date.parse('2026-12-10T12:00:00Z')

describe('earningsTable', () => {
  it('is null with no record, and empty lists when a record has nothing', () => {
    expect(earningsTable(undefined)).toBe(null)
    expect(earningsTable({})).toBe(null)
    const t = earningsTable({ ticker: 'SPY', quarters: [], estimates: [], annual: { reported: [], estimates: [] } })
    expect([t.quarterly, t.annual, t.reported_through, t.stale_quarters]).toEqual([[], [], null, 0])
  })

  it('reads oldest first: eight results, then the next four estimates', () => {
    const quarters = Array.from({ length: 12 }, (_, i) => q(2027 - Math.floor((i + 1) / 4), 4 - (i + 1) % 4))
    const estimates = [q(2028, 3), q(2028, 2), q(2028, 1), q(2027, 4), q(2028, 4)]
    const t = earningsTable({ quarters, estimates, annual: {} }, NOW)
    expect(t.quarterly.map(x => x.label)).toEqual(['2025 Q4', '2026 Q1', '2026 Q2', '2026 Q3', '2026 Q4', '2027 Q1', '2027 Q2',
      '2027 Q3', '2027 Q4', '2028 Q1', '2028 Q2', '2028 Q3'])
    expect(t.quarterly.map(x => x.reported)).toEqual([...Array(8).fill(true), ...Array(4).fill(false)])
    expect(t.reported_through).toBe('2027 Q3')
  })

  it('carries a result and an estimate under the names the tables read', () => {
    const t = earningsTable({
      currency: 'TWD',
      quarters: [q(2027, 3, { eps_actual: -0.5, eps_estimate: -0.7, eps_surprise_pct: 28.571, revenue_actual: 5, revenue_estimate: null, rev_surprise_pct: null })],
      estimates: [q(2027, 4, { report_date: '2027-02-24', eps_estimate: 2, revenue_estimate: 9, eps_yoy_pct: 76.603, rev_yoy_pct: 0 })],
    }, NOW)
    expect([t.currency, t.quarters_currency]).toEqual(['TWD', 'TWD'])
    expect(earningsTable({ currency: 'TWD', quarters_currency: 'USD', quarters: [] }).quarters_currency).toBe('USD')
    expect(t.quarterly).toEqual([
      { label: '2027 Q3', reported: true, eps_actual: -0.5, eps_estimate: -0.7, eps_surprise_pct: 28.6, rev_actual: 5, rev_estimate: null, rev_surprise_pct: null },
      { label: '2027 Q4', reported: false, report_date: '2027-02-24', period_end: '2026-10-31', eps_estimate: 2, rev_estimate: 9, eps_est_chg_pct: 76.6, rev_est_chg_pct: 0 },
    ])
  })

  it('reads the years oldest first, estimates last', () => {
    const y = (fy, x) => ({ fiscal_year: fy, eps: 1, revenue: 2, eps_yoy_pct: 15.6, rev_yoy_pct: null, ...x })
    const t = earningsTable({ annual: { reported: [y(2026), y(2025)], estimates: [y(2027, { estimate: true, eps_revision: 'up' })] } }, NOW)
    expect(t.annual.map(r => [r.year, r.estimate, r.eps_chg_pct, r.sales_chg_pct, r.eps_revision])).toEqual([
      [2025, false, 16, null, null], [2026, false, 16, null, null], [2027, true, 16, null, 'up']])
  })

  it.each([['2026-10-31', 0], ['2026-07-31', 0], ['2026-07-11', 1], ['2025-12-31', 3], [null, 0]])(
    'a newest quarter ending %s is %i behind', (period_end, n) => {
      expect(earningsTable({ quarters: [q(2026, 1, { period_end })] }, NOW).stale_quarters).toBe(n)
    })
})

describe('a twice-a-year reporter', () => {
  it('labels its halves as halves', () => {
    const q = (fy, fq) => ({ fiscal_year: fy, fiscal_quarter: fq, period_months: 6, reported: true, period_end: '2026-06-30', eps_actual: 1, revenue_actual: 1 })
    const t = earningsTable({ quarters: [q(2025, 4), q(2026, 2)], estimates: [] })
    expect(t.quarterly.map(r => r.label)).toEqual(['2025 H2', '2026 H1'])
    expect(t.reported_through).toBe('2026 H1')
  })
})
