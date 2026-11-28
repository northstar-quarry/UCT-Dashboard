// ⛔ (review of #3064) TWO REAL EMBEDDED LISTS ON ONE BOARD: each list's urgent next rows are its own, and a list that
// unmounts gives its own up. Driven through the real Watchlists.jsx (its warm effect, its listUrgentWarm calls), the
// warmers (utils/barsWarm) recorded:
//   W1 list A's timeframe changes (D -> 60m): the family A dropped (D) is aborted AS LIST A, never as list B
//   W2 list B unmounts: B's family is given up as list B, and list A's is not
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AuthContext } from '../context/AuthContext'
import { ChartsSymContext } from './charts/ChartsSymContext'

const warm = vi.hoisted(() => ({ urgent: [], aborts: [] }))
vi.mock('../utils/barsWarm', async (orig) => ({
  ...(await orig()),
  prefetchBars: (syms, tf, o = {}) => { if (o.urgent) warm.urgent.push({ syms: [...syms], tf, owner: o.owner }) },
  abortUrgentFamily: (tf, vw, owner) => { warm.aborts.push({ tf, vw, owner }); return 0 },
  prefetchAllTimeframes: () => {}, prefetchBarOnIntent: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {},
  prefetchBarsToIDB: () => {}, createNeighborHold: () => ({ set: () => {}, clear: () => {} }),
}))
// jsdom does no layout, so the real virtualizer draws no rows: a stand-in that draws every row (as Watchlists.scanRowsScroll)
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    useVirtualizer: (opts) => {
      const n = opts.count
      const m0 = opts.scrollMargin || 0
      const rows = Array.from({ length: n }, (_, i) => ({ index: i, key: i, start: m0 + i * 30, end: m0 + (i + 1) * 30, size: 30, lane: 0 }))
      return { scrollOffset: 0, scrollRect: { width: 200, height: 300 }, measurementsCache: rows, getVirtualItems: () => rows,
        getTotalSize: () => n * 30, measureElement: () => {}, scrollToIndex: () => {} }
    },
  }
})
vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../lib/chartReadoutStore', () => ({ subscribeChartReadouts: () => () => {}, getChartReadout: () => null, hasFreshReadouts: () => false }))
vi.mock('swr', async (orig) => ({ ...(await orig()), default: () => ({ data: [], mutate: () => {} }) }))
vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ tags: {}, setTag: () => {}, removeTag: () => {}, getTag: () => null, shared: [], isColorShared: () => false, toggleShareColor: () => {}, communityTags: [] }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {}, getAlertsForSym: () => [], hasAlert: () => false }) }))
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [], tagByKey: {}, setTagLabel: () => {} }) }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }), parsePref: (raw, fallback) => fallback }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }) }))
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => ({ perfData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => ({ metaData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: {}, isLoading: false }) }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true, useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
vi.mock('./charts/useListSubscribeEnabled', () => ({ default: () => false }))

const { default: Watchlists } = await import('./Watchlists')

const List = ({ id, syms, tf, sym }) => (
  <ChartsSymContext.Provider value={{ sym, setSym: () => {}, tf, tfs: [tf] }}>
    <div data-testid={id}>
      <Watchlists embedded pickList="__scan__" pickName={id} scanSymbols={syms} colStorageKey={`uct.test.${id}`} listView={{ type: 'scanner', color: 'A', key: id }} />
    </div>
  </ChartsSymContext.Provider>
)
const Board = ({ tfA = 'D', withB = true, sym = 'TSLA' }) => (
  <MemoryRouter>
    <AuthContext.Provider value={{ user: { id: 1, role: 'admin' } }}>
      <List id="A" syms={['NVDA', 'TSLA', 'AMD', 'AAPL']} tf={tfA} sym={sym} />
      {withB ? <List id="B" syms={['MSFT', 'TSLA', 'CRM', 'ADBE']} tf="D" sym={sym} /> : null}
    </AuthContext.Provider>
  </MemoryRouter>
)
async function mounted() {
  const view = render(<Board sym="NVDA" />)
  await waitFor(() => expect(document.querySelectorAll('[data-watch-sym]').length).toBeGreaterThan(3))
  view.rerender(<Board sym="TSLA" />)                               // the press: both lists select TSLA
  await waitFor(() => { expect(ownerOf('AMD'), JSON.stringify(warm.urgent)).toBeTruthy(); expect(ownerOf('CRM')).toBeTruthy() })
  return view
}
const ownerOf = (sym) => warm.urgent.find((c) => c.syms.includes(sym))?.owner

afterEach(() => { cleanup(); warm.urgent.length = 0; warm.aborts.length = 0 })

describe('two real lists over one board: urgent rows are owned per list', () => {
  it('W1 list A drops its D family: aborted as list A, never as list B', async () => {
    const view = await mounted()
    const A = ownerOf('AMD'); const B = ownerOf('CRM')
    expect(A, 'non-vacuity: two owners').not.toBe(B)
    view.rerender(<Board tfA="60" />)
    await waitFor(() => expect(warm.aborts.some((a) => a.tf === 'D' && a.owner === A)).toBe(true))
    expect(warm.aborts.some((a) => a.owner === B), 'list B gave up rows on list A\'s change').toBe(false)
  })
  it('W2 list B unmounts: its D family is given up as list B; list A keeps its own', async () => {
    const view = await mounted()
    const A = ownerOf('AMD'); const B = ownerOf('CRM')
    view.rerender(<Board withB={false} />)
    await waitFor(() => expect(warm.aborts.some((a) => a.tf === 'D' && a.owner === B)).toBe(true))
    expect(warm.aborts.some((a) => a.owner === A)).toBe(false)
  })
})
