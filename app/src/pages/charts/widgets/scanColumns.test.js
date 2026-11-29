import { describe, it, expect } from 'vitest'
import { criteriaColumns, columnsToFetch, scanColumnsFor, defaultColsFor, specKey } from './scanColumns'
import { parseAmount, showAmount } from './scanLibrary'

const META = {
  market_cap: { key: 'market_cap', label: 'Market Cap', type: 'range', unit: '$', column: 'market_cap' },
  adr_pct: { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%', column: 'adr_pct' },
  adr_pct_1w: { key: 'adr_pct_1w', label: 'ADR % (5-day)', type: 'range', unit: '%', column: 'adr_pct_1w' },
  ema20_rising: { key: 'ema20_rising', label: 'EMA20 Rising', type: 'bool', column: 'ema20_rising' },
  close_cv_pct: { key: 'close_cv_pct', label: 'Close Tightness (CV)', type: 'range', unit: '%', column: 'close_cv_pct' },
  uct_composite: { key: 'uct_composite', label: 'UCT Composite', type: 'range', column: 'uct_composite' },
}

describe('a scan’s criteria become its first-open columns (owner 11-28)', () => {
  const spec = {
    filters: [
      { key: 'market_cap', op: 'gte', min: 2e9 },
      { key: 'ema20_rising', op: 'eq', value: 1 },
      { key: 'adr_pct_1w', op: 'lt_col', other: 'adr_pct' },
      { key: 'close_cv_pct', op: 'lte', max: 1.5 },
      { key: 'security_type', op: 'in', values: ['stock'] },
    ],
    sort: { key: 'close_cv_pct', dir: 'asc' },
  }
  const crit = criteriaColumns(spec, META)

  it('reuses a watchlist column when one shows the same value', () => {
    expect(crit[0]).toMatchObject({ key: 'mcap', filterKey: 'market_cap' })
  })
  it('a yes/no criterion and a field-vs-field one are ✓ columns', () => {
    expect(crit[1].scan).toMatchObject({ check: true, label: 'EMA20 Rising' })
    expect(crit[2].scan).toMatchObject({ check: true, label: 'ADR % (5-day) below ADR %' })
  })
  it('any other measured criterion is a value column fetched with the scan', () => {
    expect(crit[3]).toMatchObject({ key: 'sc:close_cv_pct', column: 'close_cv_pct' })
    expect(columnsToFetch(crit)).toEqual(['close_cv_pct'])
  })
  it('a scope filter (security type) is never a column', () => {
    expect(crit.some((c) => String(c.key).includes('security_type'))).toBe(false)
  })
  it('cells: ✓ for every listed stock, the measured value otherwise', () => {
    const cols = scanColumnsFor(crit, [{ ticker: 'abc', close_cv_pct: 1.234 }, { ticker: 'XYZ', close_cv_pct: null }])
    expect(cols['sc:ema20_rising'].cells).toEqual({ ABC: true, XYZ: true })
    expect(cols['sc:close_cv_pct'].cells.ABC.v).toBeCloseTo(1.234)
    expect(cols['sc:close_cv_pct'].cells.XYZ).toBeUndefined()
    expect(cols['sc:close_cv_pct'].fmt).toBeUndefined()
  })
  it('default columns: base columns then each criterion; the scan’s own sort leads', () => {
    const d = defaultColsFor(spec, crit)
    expect(d.order).toEqual(['flag', 'sym', 'chg', 'price', 'mcap', 'sc:ema20_rising', 'sc:adr_pct_1w:lt_col:adr_pct', 'sc:close_cv_pct'])
    expect(d.sort).toEqual({ key: 'sc:close_cv_pct', dir: 'asc' })
  })
  it('a ranked scan sorts by its ranking column; no sort falls back to % change', () => {
    const ranked = { filters: [], rank: { criteria: [{ key: 'uct_composite' }], top_n: 50 } }
    const rc = criteriaColumns(ranked, META)
    expect(defaultColsFor(ranked, rc).sort).toEqual({ key: 'sc:uct_composite', dir: 'desc' })
    expect(defaultColsFor({ filters: [] }, []).sort).toEqual({ key: 'chg', dir: 'desc' })
  })
  it('specKey ignores key order', () => {
    expect(specKey({ filters: [{ op: 'gte', key: 'a', min: 1 }] })).toBe(specKey({ filters: [{ key: 'a', min: 1, op: 'gte' }] }))
  })
})

describe('builder amounts', () => {
  it('parses what a member types', () => {
    expect(parseAmount('20M')).toBe(20e6)
    expect(parseAmount('$2B')).toBe(2e9)
    expect(parseAmount('25%')).toBe(25)
    expect(parseAmount('1,500')).toBe(1500)
    expect(parseAmount('-3.5')).toBe(-3.5)
    expect(parseAmount('abc')).toBeNull()
    expect(parseAmount('')).toBeNull()
  })
  it('shows stored dollars the way they were typed', () => {
    expect(showAmount(2e9, '$')).toBe('2B')
    expect(showAmount(20e6, '$')).toBe('20M')
    expect(showAmount(3.5, '%')).toBe('3.5')
  })
})
