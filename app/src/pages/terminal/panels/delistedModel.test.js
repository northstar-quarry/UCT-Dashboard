// DLST's pure half: rows (the fetch clamp `first_date` is never a fact), the search, the sort columns, one name.
import { describe, it, expect } from 'vitest'
import { applySort } from '../../../components/terminal/PanelTable'
import {
  DLST_COLUMNS, DLST_DEFAULT_SORT, dlstCountLine, dlstFailure, dlstFilter, dlstList, dlstOne, dlstOneUrl, dlstRow,
} from './delistedModel'

const RAW = [
  { ticker: 'QQZA', provider_symbol: 'QQZA', name: 'Quillfeather Mills', sector: 'Industrials', industry: 'Mills', delisted_date: '2019-10-07', last_date: '2019-10-07', first_date: '1990-01-01', source: 'massive' },
  { ticker: 'QQZB-OLD', provider_symbol: 'QQZB', name: 'Bramble Bank', sector: 'Financial Services', delisted_date: '2008-05-30', reason: 'Acquired', bare_live: true },
  { ticker: 'QQZC', name: 'Fernhollow', delisted_date: '2024-01-12' },
  { name: 'No symbol' },
]

describe('DLST rows', () => {
  it('a reused symbol keeps both names; first_date is never carried (a fetch clamp, not a fact)', () => {
    const r = dlstRow(RAW[1])
    expect(r).toMatchObject({ key: 'QQZB-OLD', traded: 'QQZB', reused: true, bareLive: true, reason: 'Acquired', date: '2008-05-30' })
    expect(Object.keys(dlstRow(RAW[0]))).not.toContain('firstDate')
    expect(dlstRow(RAW[3])).toBeNull()
  })

  it('the list: dropped entries counted; a server count above the rows is a cut', () => {
    expect(dlstList({ count: 4, results: RAW })).toMatchObject({ count: 4, dropped: 1, cut: false })
    expect(dlstList({ count: 10, results: RAW }).cut).toBe(true)
    expect(dlstList({ results: 'x' })).toBeNull()
  })

  it('the search: a symbol\'s start (key or traded), or words in name, sector, industry', () => {
    const rows = dlstList({ results: RAW }).rows
    expect(dlstFilter(rows, '').length).toBe(3)
    expect(dlstFilter(rows, 'qqzb').map((r) => r.key)).toEqual(['QQZB-OLD'])
    expect(dlstFilter(rows, 'bank').map((r) => r.key)).toEqual(['QQZB-OLD'])
    expect(dlstFilter(rows, 'mills').map((r) => r.key)).toEqual(['QQZA'])
    expect(dlstFilter(rows, 'ZZZ')).toEqual([])
    // a key that does not start with the symbol it traded under is still found by that symbol
    const odd = dlstList({ results: [{ ticker: 'ZZQQ-1999', provider_symbol: 'QQZE', name: 'Elder Works' }] }).rows
    expect(dlstFilter(odd, 'QQZE').map((r) => r.key)).toEqual(['ZZQQ-1999'])
  })

  it('newest delisting first by default; a blank sinks', () => {
    const rows = dlstList({ results: [...RAW, { ticker: 'QQZD' }] }).rows
    expect(applySort(rows, DLST_DEFAULT_SORT, DLST_COLUMNS).map((r) => r.key)).toEqual(['QQZC', 'QQZA', 'QQZB-OLD', 'QQZD'])
    expect(applySort(rows, { key: 'stock', dir: 'asc' }, DLST_COLUMNS).map((r) => r.key)).toEqual(['QQZA', 'QQZB-OLD', 'QQZC', 'QQZD'])
    expect(DLST_COLUMNS.find((c) => c.key === 'reason').defaultHidden).toBe(true)
  })
})

describe('DLST one name and words', () => {
  it('delisted, not delisted, or not the shape', () => {
    expect(dlstOne({ ...RAW[0], delisted: true })).toMatchObject({ state: 'delisted', row: { key: 'QQZA' } })
    expect(dlstOne({ ticker: 'nvda', delisted: false })).toEqual({ state: 'listed', ticker: 'NVDA' })
    expect(dlstOne({ ticker: 'X' }).state).toBe('bad_shape')
    expect(dlstOneUrl(' leh ')).toBe('/api/delisted/LEH')
  })

  it('the count line and the failures', () => {
    expect(dlstCountLine({ shown: 6175, total: 6175, q: '' })).toBe('6,175 delisted names')
    expect(dlstCountLine({ shown: 2, total: 6175, q: 'bank' })).toBe('2 of 6,175 delisted names match "bank"')
    expect(dlstFailure({ status: 402 })).toMatchObject({ state: 'plan', kind: 'locked', retry: false })
    expect(dlstFailure({ status: 500 })).toMatchObject({ state: 'error', retry: true })
  })
})
