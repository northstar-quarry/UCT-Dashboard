// Watchlists: a list made where this page did not see it opens with its rows, not "0 stocks" (lib/watchlistCache and
// the read-again-once fallback in the scoped widget). Harness: Watchlists.addfail.test.jsx's.
import { render, screen, waitFor, act } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

// ── Heavy leaves that never render in embedded mode but cost real import time ──
vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prewarmVisibleList: () => {},
}))
vi.mock('../lib/chartReadoutStore', () => ({
  subscribeChartReadouts: () => () => {}, getChartReadout: () => null, hasFreshReadouts: () => false,
}))

// ── Data hooks ──
const WL = { id: 'wl1', name: 'Momentum Plays', description: '', items: [{ id: 'i1', sym: 'AAPL', notes: '' }] }
const NEW = { id: 'wl2', name: 'Made elsewhere', description: '', items: [{ id: 'j1', sym: 'KO', notes: '' }, { id: 'j2', sym: 'PEP', notes: '' }] }
// the full read the scoped widget draws from: what the page loaded, and what the next read answers
let lists = [WL]
let nextLists = [WL]
let settle = null
const mutateMine = vi.fn(() => new Promise((resolve) => { settle = () => { lists = nextLists; resolve(lists) } }))
vi.mock('swr', () => ({
  default: (key) => (key === '/api/watchlists?include_prebuilt=0'
    ? { data: lists, mutate: mutateMine }
    : { data: [], mutate: () => {} }),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'user', display_name: 'Pat' } }),
}))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: [], toggle: () => {}, remove: () => {}, isFlagged: () => false,
    isShared: false, toggleShare: () => {}, flaggedName: 'Flagged', renameFlagged: () => {},
  }),
}))
vi.mock('../hooks/useTickerTags', () => ({
  default: () => ({
    tags: {}, setTag: () => {}, removeTag: () => {}, getTag: () => null,
    shared: [], isColorShared: () => false, toggleShareColor: () => {}, communityTags: [],
  }),
}))
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {}, getAlertsForSym: () => [], hasAlert: () => false }),
}))
vi.mock('../hooks/useTagColors', () => ({
  default: () => ({ tagColors: [], tagByKey: {}, setTagLabel: () => {} }),
}))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => fallback,
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => ({ perfData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => ({ metaData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: {}, isLoading: false }) }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => ({ sym: null, setSym: () => {} }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))

const Watchlists = (await import('./Watchlists')).default


beforeEach(() => {
  lists = [WL]; nextLists = [WL]; settle = null
  mutateMine.mockClear()
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

const footer = () => document.querySelector('[class*="wlCountText"]')?.textContent

// ⭐⭐ (2026-11-28, the speed rig's list-switch pass) A LIST THE LOADED READ DOES NOT HOLD (made on another device or by a
// write this page never saw) is read again ONCE and shows as LOADING meanwhile, never "0 stocks"; its rows land with
// that read. A list still absent after it is gone, and shows empty as before.
test('a scoped list the loaded read lacks: read again once, "Loading" (never "0 stocks"), then its rows', async () => {
  nextLists = [WL, NEW]
  const { rerender } = render(<Watchlists embedded pickList="user:wl2" pickName="Made elsewhere" />)
  await waitFor(() => expect(mutateMine).toHaveBeenCalledTimes(1))
  expect(footer()).toBe('Loading…')
  expect(footer()).not.toMatch(/stocks/)
  await act(async () => { settle() })
  rerender(<Watchlists embedded pickList="user:wl2" pickName="Made elsewhere" />)
  await waitFor(() => expect(footer()).toBe('2 stocks'))
  expect(document.querySelector('[data-watch-sym="KO"]')).toBeTruthy()
  rerender(<Watchlists embedded pickList="user:wl2" pickName="Made elsewhere" />)
  expect(mutateMine).toHaveBeenCalledTimes(1)                        // once per list, never a loop
})

test('CONTROL: a scoped list the read holds is never read again for it, and counts its rows', async () => {
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  await waitFor(() => expect(footer()).toBe('1 stock'))
  expect(mutateMine).not.toHaveBeenCalled()
})

test('a list still absent after the second read is gone: it shows empty (0 stocks), and is not asked again', async () => {
  nextLists = [WL]
  const { rerender } = render(<Watchlists embedded pickList="user:gone" pickName="Gone" />)
  await waitFor(() => expect(mutateMine).toHaveBeenCalledTimes(1))
  await act(async () => { settle() })
  rerender(<Watchlists embedded pickList="user:gone" pickName="Gone" />)
  await waitFor(() => expect(footer()).toBe('0 stocks'))
  expect(mutateMine).toHaveBeenCalledTimes(1)
})
