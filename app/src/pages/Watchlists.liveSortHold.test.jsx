// (2026-11-29, zero shifts: rig 46313061437, rows moved y -247 ~2 s after open as the default live sort (% Chg) took its
// first quotes) while a LIVE-column sort waits for its keys, the rows are laid out in the stored order but hidden
// ([data-row-hold], aria-hidden); when the quotes land they are drawn in their sorted place as NEW rows (never moved);
// after LIVE_SORT_HOLD_MAX_MS without quotes, the stored order shows. Harness: Watchlists.flagkey.test.jsx's.
import { render, act } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => null }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prewarmVisibleList: () => {},
}))
vi.mock('../lib/chartReadoutStore', () => ({
  subscribeChartReadouts: () => () => {}, getChartReadout: () => null, hasFreshReadouts: () => false,
}))

const WL = { id: 'wl1', name: 'Momentum Plays', description: '', items: [{ id: 'i1', sym: 'AAPL', notes: '' }, { id: 'i2', sym: 'MSFT', notes: '' }, { id: 'i3', sym: 'NVDA', notes: '' }] }
const lists = vi.hoisted(() => ({ value: null }))
vi.mock('swr', () => ({
  default: (key) => {
    if (key === '/api/watchlists?include_prebuilt=0') return { data: lists.value, mutate: () => {} }
    if (key === '/api/watchlists/public') return { data: [], mutate: () => {} }
    return { data: [], mutate: () => {} }
  },
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'user', display_name: 'Pat' } }),
}))

// ── The hook under observation. `flagged` starts EMPTY: the scanning case. ──
const flagSpy = { toggle: vi.fn(), remove: vi.fn(), flagged: [] }
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: flagSpy.flagged, toggle: flagSpy.toggle, remove: flagSpy.remove,
    isFlagged: (s) => flagSpy.flagged.includes(s),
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
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [], tagByKey: {}, setTagLabel: () => {} }) }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => fallback,
}))
const live = vi.hoisted(() => ({ prices: {}, loading: true }))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: live.prices, isLoading: live.loading, isStreaming: false, staleSymbols: new Set() }),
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

const mod = await import('./Watchlists')
const Watchlists = mod.default
const rows = () => [...document.querySelectorAll('[data-watch-sym]')].map((e) => e.getAttribute('data-watch-sym'))
const held = () => document.querySelectorAll('[data-row-hold]').length

beforeEach(() => {
  localStorage.clear(); live.prices = {}; live.loading = true; lists.value = [WL]
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const Q = { AAPL: { price: 1, change_pct: 1 }, MSFT: { price: 1, change_pct: 3 }, NVDA: { price: 1, change_pct: 2 } }

test('held (laid out, hidden) in the stored order until the quotes land; then drawn sorted, unheld', () => {
  vi.useFakeTimers()
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
  expect(held()).toBe(3)
  expect([...document.querySelectorAll('[data-row-hold]')].every((e) => e.getAttribute('aria-hidden') === 'true')).toBe(true)
  live.prices = Q; live.loading = false
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(0)
  expect(rows()).toEqual(['MSFT', 'NVDA', 'AAPL'])   // % Chg, high to low
})

test('no quotes within LIVE_SORT_HOLD_MAX_MS: the stored order shows', () => {
  vi.useFakeTimers()
  render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(3)
  act(() => { vi.advanceTimersByTime(mod.LIVE_SORT_HOLD_MAX_MS - 50) })
  expect(held()).toBe(3)
  act(() => { vi.advanceTimersByTime(100) })
  expect(held()).toBe(0)
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
})

test('the feed answered with nothing (a closed market): nothing is held, the stored order shows', () => {
  live.loading = false
  render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(0)
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
})

test('quotes already in at mount: nothing is held', () => {
  live.prices = Q; live.loading = false
  render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(0)
  expect(rows()).toEqual(['MSFT', 'NVDA', 'AAPL'])
})

// ⛔ (2026-11-29, rig 46319469152) the first quotes the page gets are often OTHER tickers' (the charts', ~0.5 s): the list
// must stay held, and its snapshot untaken, until ITS OWN tickers have quotes; only then is it drawn, sorted, once
test('quotes for other tickers only, the list’s own request still loading: still held; its quotes land: drawn sorted, once', () => {
  vi.useFakeTimers()
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  live.prices = { SPY: { price: 500, change_pct: 0.5 }, AAPL: Q.AAPL }   // the charts' quotes (and one of ours), ours loading
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(3)
  live.prices = { SPY: { price: 500, change_pct: 0.5 }, ...Q }; live.loading = false
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(0)
  expect(rows()).toEqual(['MSFT', 'NVDA', 'AAPL'])
})

// (review of #3328, F1) a ticker that is never quoted does not hold the list: once its request has answered, the rows show
test('one ticker never quoted: the request answers, and the rows show at once', () => {
  vi.useFakeTimers()
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(3)
  live.prices = { MSFT: Q.MSFT, NVDA: Q.NVDA }; live.loading = false   // AAPL: no quote, ever
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(0)
  expect(rows().slice(0, 2)).toEqual(['MSFT', 'NVDA'])
})

// (review of #3328, F2) a cold open renders before the lists land: that first render is not a release
test('mounted with the lists loading (none yet), the list arrives with a live sort and quotes loading: held', () => {
  vi.useFakeTimers()
  lists.value = undefined
  live.loading = false            // no tickers yet: the price hook has nothing to load (the first render's real state)
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  lists.value = [WL]
  live.loading = true             // the list's tickers join: their quotes are loading
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(3)
})

test('a list already shown is never hidden again by the hold (no flicker)', () => {
  live.loading = false   // the feed answered with nothing: the stored order shows
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(0)
  live.prices = { AAPL: Q.AAPL }   // a partial answer later: the rows stay on screen
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(0)
})

// (review of #3329, LOW) the list's request answering WITHOUT changing the prices still ends the wait (not the 2 s cap)
// ...and the charts' quotes already in the store when the list mounts are not its keys (no snapshot on them at mount)
test('the request answers with no new price (prices unchanged): the snapshot is taken at once', () => {
  vi.useFakeTimers()
  live.prices = { MSFT: Q.MSFT, NVDA: Q.NVDA }   // already there before the list's own request answers
  const r = render(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  expect(held()).toBe(3)
  live.loading = false                            // it answers: AAPL never quoted, nothing else changed
  r.rerender(<Watchlists pickList="user:wl1" pickName="Momentum Plays" />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(held()).toBe(0)
  expect(rows().slice(0, 2)).toEqual(['MSFT', 'NVDA'])
})
