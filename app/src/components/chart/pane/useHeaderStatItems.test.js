import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

// (the snapshot is one object, as SWR's `data` is: a fresh object per render would rebuild the items every render)
const H = vi.hoisted(() => ({ snapshotCalls: [], quoteCalls: [], warmCalls: [], quote: null, fund: { metrics: { market_cap: 2.5e12 }, next_earnings: '2027-01-20T00:00:00' } }))
vi.mock('./useHeaderSnapshot', () => ({
  default: (sym, on) => { H.snapshotCalls.push([sym, on]); return { data: on ? H.fund : null } },
}))
vi.mock('./useHeaderExtrasWarm', () => ({ default: (o) => { H.warmCalls.push(o) } }))
vi.mock('../restedReaders', () => ({
  useChartPerformance: () => ({ perfData: {} }),
  useChartMeta: () => ({ metaData: {} }),
  useChartVolumeCurve: () => null,
  useChartThemes: () => ({ themeData: {} }),
  useChartColumnFacts: () => ({}),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: (syms) => { H.quoteCalls.push(syms); return H.quote ? H.quote(syms) : { prices: {} } } }))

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

// ⚡ (2026-12-13, the flip's renders) THE ITEMS ARE BUILT AGAIN ONLY WHEN WHAT THEY SHOW CHANGED: a pane render with nothing
// new hands ChartMetaRow (memo'd) the same array
describe('useHeaderStatItems: the same items for the same inputs', () => {
  it('B1 no colours set (the default): a re-render keeps the very same items', () => {
    const { result, rerender } = renderHook((p) => useHeaderStatItems(p), { initialProps: { ...base, enabled: true } })
    const a = result.current.metaItems
    rerender({ ...base, enabled: true })
    rerender({ ...base, enabled: true })
    expect(result.current.metaItems).toBe(a)
  })
  it('B2 a new price map whose entry for this symbol is the same object keeps them; a new entry builds them', () => {
    const row = { price: 10, change_pct: 1.5 }
    let mine = row
    H.quote = () => ({ prices: { NVDA: mine, OTHER: { price: Math.random() } } })
    const cs = { header: { fields: ['mcap', 'price'], colors: { mcap: '#ff0000' } } }
    const { result, rerender } = renderHook((p) => useHeaderStatItems(p), { initialProps: { ...base, cs, enabled: true } })
    const a = result.current.metaItems
    rerender({ ...base, cs, enabled: true })
    expect(result.current.metaItems, 'another symbol ticked: the same items').toBe(a)
    mine = { price: 11, change_pct: 2.5 }
    rerender({ ...base, cs, enabled: true })
    expect(result.current.metaItems, 'NON-VACUITY: this symbol ticked: new items').not.toBe(a)
    H.quote = null
  })
})
