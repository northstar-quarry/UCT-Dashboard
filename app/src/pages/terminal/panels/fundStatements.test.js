// The statements conversion: what it refuses, and that a gap is never filled.
import { describe, it, expect } from 'vitest'
import { hasQuarterlyFilings, statementSeries, statementsUrl } from './fundStatements'
import { statementsAnswer, T_ENDS } from './__fixtures__/fundMetricsFixture'

const last = (st, id) => st.series[id].at(-1)[1]
const held = (...ends) => ({ quarters: { byBucket: new Map(ends.map((pe) => [pe, { pe }])) } })
const NOW = Date.UTC(2026, 10, 21) / 1000

describe('statementSeries', () => {
  it('sums four quarters in a row, and gives no trailing figure across a missing quarter or a missing value', () => {
    const st = statementSeries(statementsAnswer())
    expect(last(st, 'revenue_ttm')).toBe(660e9)
    expect(last(st, 'roe_ttm')).toBeCloseTo((264e9 / 1.2e12) * 100, 6)
    expect(st.series.revenue_ttm.slice(0, 3).map((p) => p[1])).toEqual([null, null, null])
    const holed = statementsAnswer()
    holed.series.revenue[7] = null
    expect(last(statementSeries(holed), 'revenue_ttm')).toBeNull()
    const skipped = statementsAnswer()
    const cut = (v) => v.filter((_, i) => i !== 6)
    expect(last(statementSeries({ ...skipped, dates: cut(T_ENDS), periods: cut(skipped.periods), series: Object.fromEntries(Object.entries(skipped.series).map(([k, v]) => [k, cut(v)])) }), 'revenue_ttm')).toBeNull()
  })

  it('no growth on a zero or negative base', () => {
    const st = statementsAnswer()
    st.series.eps_diluted = [-1, -1, -1, -1, 1, 1, 1, 1, 2]
    expect(statementSeries(st).series.eps_growth_ttm).toBeUndefined()
  })

  it('refuses half-years, dates out of order, and an answer with no figures', () => {
    const st = statementsAnswer()
    expect(statementSeries({ ...st, dates: ['2025-06-30', '2025-12-31', '2026-06-30'] })).toBeNull()
    expect(statementSeries({ ...st, dates: [...T_ENDS].reverse() })).toBeNull()
    expect(statementSeries({ sym: 'X', periods: [], series: {} })).toBeNull()
    expect(statementSeries(null)).toBeNull()
  })
})

describe('hasQuarterlyFilings', () => {
  it('a recent run of quarters, or a new listing; not one filing a year, and not a run that stopped', () => {
    expect(hasQuarterlyFilings(held('2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'), NOW)).toBe(true)
    expect(hasQuarterlyFilings(held('2026-06-30', '2026-09-30'), NOW)).toBe(true)
    expect(hasQuarterlyFilings(held('2023-09-30', '2024-09-30', '2025-09-30', '2026-09-30'), NOW)).toBe(false)
    expect(hasQuarterlyFilings(held('2024-03-31', '2024-06-30', '2024-09-30'), NOW)).toBe(false)
    expect(hasQuarterlyFilings(held(), NOW)).toBe(false)
  })
})

it('asks for quarters by ticker', () => {
  expect(statementsUrl(' tsm ')).toBe('/api/research/financial-history/TSM?period=quarter')
  expect(statementsUrl('')).toBeNull()
})
