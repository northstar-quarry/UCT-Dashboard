// G11: an indicator column over the real Watchlists component. The server's cells are asked ONLY while an
// `ind:` column is shown; a value renders with its bar date as the tooltip, a refusal renders its word with the
// server's sentence as the tooltip (never a number). Scaffold copied from Watchlists.rsExit.test.jsx. LOCAL, jsdom.
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect, describe } from 'vitest'

const exp = vi.hoisted(() => ({ quota: null, downloads: [] }))
vi.mock('../lib/dataExport', () => ({ exportQuota: async () => exp.quota, downloadExport: async (path, opts) => { exp.downloads.push([path, opts]); return true } }))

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
// AAPL carries a note the user WROTE — it is the field the declutter orphaned, so
// seeing it in the editor is half the point of this restore.
const WL = {
  id: 'wl1', name: 'Momentum Plays', description: '',
  items: [{ id: 'i1', sym: 'AAPL', notes: 'waiting on the 50d reclaim' }, { id: 'i2', sym: 'MSFT', notes: '' }],
}
const COMMUNITY_WL = {
  id: 'cw1', name: "Ravi's Board", description: '', owner_name: 'Ravi',
  items: [{ id: 'ci1', sym: 'TSLA', notes: 'his note, not yours' }],
}
const mutateMine = vi.fn()
// Prebuilt rows are swapped per test (an alias pick needs one carrying `alias`).
const hoisted = vi.hoisted(() => ({ prebuilt: [], role: 'user', copyOrLink: false, toggleShare: null, flagged: ['NVDA'] }))
// Keys are matched on the PATH: the prebuilt catalogue is now requested as the
// slim directory (`?include_items=0`), and a prebuilt list's MEMBERSHIP arrives
// through a separate array-keyed fetch. Matching whole URL strings made this mock
// silently answer `[]` the moment a flag was added — which is how the page under
// test lost its rows without any production code being wrong.
const _key = (k) => (typeof k === 'string' ? k.split('?')[0] : null)
vi.mock('swr', () => ({
  default: (key) => {
    if (_key(key) === '/api/watchlists') return { data: [WL], mutate: mutateMine }
    if (_key(key) === '/api/watchlists/public') return { data: [COMMUNITY_WL], mutate: () => {} }
    if (_key(key) === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    return { data: undefined, mutate: () => {} }
  },
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: hoisted.role, display_name: 'Pat' }, watchlistCopyOrLinkEnabled: hoisted.copyOrLink }),
}))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: hoisted.flagged, toggle: () => {}, remove: () => {}, isFlagged: () => false,
    isShared: false, toggleShare: (...a) => hoisted.toggleShare?.(...a), flaggedName: 'Flagged', renameFlagged: () => {},
  }),
}))
vi.mock('../hooks/useTickerTags', () => ({
  default: () => ({
    tags: {}, setTag: () => {}, removeTag: () => {}, getTag: () => null,
    shared: [], isColorShared: () => false, toggleShareColor: () => {}, communityTags: [],
  }),
}))
const createAlert = vi.fn()
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({
    alerts: [], createAlert, deleteAlert: () => {}, getAlertsForSym: () => [], hasAlert: () => false,
  }),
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
vi.mock('../hooks/useWatchlistRsExit', () => ({ default: () => ({ rsExitData: {}, isLoading: false }) }))
// The indicator columns, as the server answers them: AAPL has a value, MSFT's data is late.
const KEY = 'ind:u_0123456789ab.value'
const ind = vi.hoisted(() => ({ asked: [] }))
vi.mock('../hooks/useIndicatorColumns', () => ({
  default: (keys, syms) => {
    ind.asked.push([keys, syms])
    return syms.length ? { 'ind:u_0123456789ab.value': { label: 'CM', cells: {
      AAPL: { state: 'value', value: 198, t: '2025-05-30' },
      MSFT: { state: 'refused', reason: 'data-late', word: 'Late', why: 'the newest daily bar on this server is 2025-05-27' },
    } } } : null
  },
  useIndicatorColumnCatalog: () => [],
}))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => ({ sym: null, setSym: () => {} }),
}))
const navigateMock = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }))

const Watchlists = (await import('./Watchlists')).default

let fetchMock
beforeEach(() => {
  hoisted.prebuilt = []
  mutateMine.mockClear()
  createAlert.mockClear()
  navigateMock.mockClear()
  localStorage.clear()
  fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

const { COL_LABELS } = await import('./watchlist/watchlistColumns')
const COLS = 'uct.watchlist.cols'
const cols = () => JSON.parse(localStorage.getItem(COLS) || 'null')
// a header by its column: its full label, or the abbreviation it shows when narrow (COL_LABELS), never a retyped string
const head = (key) => screen.getByRole('button', { name: new RegExp(`^Sort by (?:${COL_LABELS[key].join('|')})$`) })   // sym / price / vol / chg: no regex characters
const renderList = () => render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" listView={{ type: 'watchlist', color: 'N', key: 'user:wl1' }} />)
afterEach(() => { cleanup() })
const dt = () => ({ effectAllowed: '', setData: () => {}, getData: () => '' })


describe('an indicator column', () => {
  test('hidden, the server is asked for nothing', async () => {
    ind.asked = []
    renderList()
    await waitFor(() => expect(screen.getAllByText('AAPL').length).toBeGreaterThan(0))
    expect(ind.asked.every(([keys, syms]) => keys.length === 0 && syms.length === 0)).toBe(true)
    expect(screen.queryByRole('button', { name: 'Sort by CM' })).toBe(null)
  })

  test('shown, a value carries its bar date and a refusal its word and sentence, never a number', async () => {
    ind.asked = []
    localStorage.setItem(COLS, JSON.stringify({ order: ['flag', 'sym', 'price', 'vol', 'chg', KEY] }))
    renderList()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sort by CM' })).toBeTruthy())
    expect(ind.asked.some(([keys, syms]) => keys.join() === KEY && syms.includes('AAPL') && syms.includes('MSFT'))).toBe(true)
    const value = screen.getByText('198.0')
    expect(value.getAttribute('title')).toBe('On the 2025-05-30 close')
    const late = screen.getByText('Late')
    expect(late.getAttribute('title')).toBe('the newest daily bar on this server is 2025-05-27')
  })
})
