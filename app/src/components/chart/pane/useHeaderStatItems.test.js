import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const H = vi.hoisted(() => ({ snapshotCalls: [], quoteCalls: [], warmCalls: [] }))
vi.mock('./useHeaderSnapshot', () => ({
  default: (sym, on) => { H.snapshotCalls.push([sym, on]); return { data: on ? { metrics: { market_cap: 2.5e12 }, next_earnings: '2027-01-20T00:00:00' } : null } },
}))
vi.mock('./useHeaderExtrasWarm', () => ({ default: (o) => { H.warmCalls.push(o) } }))
vi.mock('../restedReaders', () => ({
  useChartPerformance: () => ({ perfData: {} }),
  useChartMeta: () => ({ metaData: {} }),
  useChartVolumeCurve: () => null,
  useChartThemes: () => ({ themeData: {} }),
  useChartColumnFacts: () => ({}),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: (syms) => { H.quoteCalls.push(syms); return { prices: {} } } }))

import useHeaderStatItems from './useHeaderStatItems'
import { headerStatItems, statLabelsOf } from '../headerStatCatalog'

const CS = { header: { fields: ['mcap', 'earn'] } }
const base = { sym: 'NVDA', cs: CS, isEcon: false, isFundLike: false, isDelisted: false, companyName: 'NVIDIA' }

beforeEach(() => { H.snapshotCalls = []; H.quoteCalls = []; H.warmCalls = [] })

describe('useHeaderStatItems: the header stats ChartPane shows, for one symbol', () => {
  it('returns the member\'s two fields, labelled as the catalog labels them', () => {
    const { result } = renderHook(() => useHeaderStatItems({ ...base, enabled: true }))
    const want = headerStatItems(['mcap', 'earn'], statLabelsOf(CS.header), {}, {
      fund: { metrics: { market_cap: 2.5e12 }, next_earnings: '2027-01-20T00:00:00' }, name: 'NVIDIA', isFundLike: false, header: CS.header, sym: 'NVDA',
    })
    expect(result.current.metaItems.map((i) => i.key)).toEqual(['mcap', 'earn'])
    expect(result.current.metaItems.map((i) => i.label)).toEqual(want.map((i) => i.label))
    expect(result.current.metaItems[0].value).toBeTruthy()
    expect(result.current.nextEarningsHintDate).toBe('2027-01-20')
    expect(result.current.shownCustomStats).toBe(null)
  })
  it('disabled: no items, and no data hook is asked for the symbol', () => {
    const { result } = renderHook(() => useHeaderStatItems({ ...base, cs: { header: { fields: ['mcap', 'earn', 'price'] } }, enabled: false }))
    expect(result.current.metaItems.every((i) => i.value == null)).toBe(true)
    expect(H.snapshotCalls.every(([, on]) => on === false)).toBe(true)
    expect(H.quoteCalls.every((s) => s.length === 0)).toBe(true)
    expect(H.warmCalls.every((o) => !o.perf && !o.theme && !o.meta && !o.curve && !o.delisted)).toBe(true)
  })
  it('an economic series asks for nothing and shows nothing', () => {
    const { result } = renderHook(() => useHeaderStatItems({ ...base, sym: 'ECON:USCPI', isEcon: true, enabled: true }))
    expect(result.current.metaItems).toEqual([])
    expect(H.snapshotCalls.every(([, on]) => on === false)).toBe(true)
  })
})
