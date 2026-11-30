// One read of the member's lists per open: the widget shares the app shell's key (pages/Watchlists.jsx myListsKey).
// Harness: Watchlists.liveSortHold.test.jsx's.
import { render } from '@testing-library/react'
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
const seen = vi.hoisted(() => ({ keys: [], role: 'user', listsBody: null }))
vi.mock('swr', () => ({
  default: (key) => {
    seen.keys.push(key)
    if (key === '/api/watchlists?include_prebuilt=0' || key === '/api/watchlists') return { data: seen.listsBody, mutate: () => {} }
    return { data: [], mutate: () => {} }
  },
  mutate: () => Promise.resolve(),
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: seen.role == null ? null : { id: 'u1', role: seen.role, display_name: 'Pat' } }),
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
const { USER_LISTS_URL } = await import('../hooks/useUserTickerSet')
const rows = () => [...document.querySelectorAll('[data-watch-sym]')].map((e) => e.getAttribute('data-watch-sym'))
// the member's list OF LISTS with items (not one list, not the public / prebuilt directories, not a slim count read)
const fullListsKeys = () => [...new Set(seen.keys.filter((k) => typeof k === 'string'
  && (k === '/api/watchlists' || k.startsWith('/api/watchlists?')) && !/[?&]include_items=(0|false)\b/.test(k)))]

beforeEach(() => {
  localStorage.clear(); seen.keys = []; seen.role = 'user'; seen.listsBody = [WL]; live.prices = {}; live.loading = true
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

// (2026-11-29, speed rig 46319469152: four /api/watchlists reads per cold /charts open, each queued behind the burst)
test('a member: the widget reads its lists under the app shell key, so one request serves both', () => {
  expect(USER_LISTS_URL).toBe('/api/watchlists?include_prebuilt=0')
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  expect(fullListsKeys()).toEqual([USER_LISTS_URL])
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
})

test('an admin keeps the full read (the prebuilt index lists are owned by the admin account, drawn with Publish)', () => {
  seen.role = 'admin'
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  expect(fullListsKeys()).toEqual(['/api/watchlists'])
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
})

test('the shared key holding the MON panel envelope ({ body, receivedAt }) still draws the lists', () => {
  seen.listsBody = { body: [WL], receivedAt: 1 }
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  expect(rows()).toEqual(['AAPL', 'MSFT', 'NVDA'])
})

test('the member not known yet: no lists key at all (an admin never reads the member key first)', () => {
  seen.role = null
  const r = render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  expect(fullListsKeys()).toEqual([])
  seen.role = 'admin'
  r.rerender(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  expect(fullListsKeys()).toEqual(['/api/watchlists'])
})
