// App defect D15 (2026-12-19): on touch a list's delete × was always on screen, one tap from deleting the list. On
// touch it is in the list's long-press menu ("Delete list…", still confirmed); a mouse keeps the ×.
// (Mock set copied from Watchlists.copyorlink.test.jsx.)
import { render, screen, fireEvent, within } from '@testing-library/react'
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
const PLAIN = { id: 'wl1', user_id: 'u1', name: 'Momentum Plays', description: '', items: [{ id: 'i1', sym: 'AAPL', notes: '' }] }
const LINKED = {
  id: 'wl2', user_id: 'u1', name: 'Leaders (linked)', description: '', items: [{ id: 'i2', sym: 'NVDA', notes: '' }],
  origin: { mode: 'link', source_id: 'c1', source_name: 'Leaders', created_at: '2026-09-01T14:00:00+00:00', synced_at: '2026-09-01T14:00:00+00:00', state: 'source_unavailable' },
}
const COMMUNITY = { id: 'c1', user_id: 'u9', name: 'Leaders', owner_name: 'Ravi', is_public: 1, items: [{ id: 'c1i', sym: 'NVDA', notes: '' }] }
let mockMine = [PLAIN]
vi.mock('swr', () => ({
  default: (key) => {
    if (key === '/api/watchlists?include_prebuilt=0') return { data: mockMine, mutate: () => {} }
    if (key === '/api/watchlists/public') return { data: [COMMUNITY], mutate: () => {} }
    return { data: [], mutate: () => {} }
  },
}))
let mockFlag = false
let mockTouch = false
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'user', display_name: 'Pat' }, watchlistCopyOrLinkEnabled: mockFlag }),
}))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: [], toggle: () => {}, remove: () => {},
    isFlagged: () => false,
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
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => ({ perfData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => ({ metaData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: {}, isLoading: false }) }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => mockTouch, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => ({ sym: null, setSym: () => {} }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
const Watchlists = (await import('./Watchlists')).default

beforeEach(() => {
  localStorage.clear()
  mockTouch = false
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const xBtn = () => document.querySelector('button[title="Delete watchlist"]')

test('a mouse keeps the delete ×', () => {
  render(<Watchlists />)
  expect(screen.getByText('Momentum Plays')).toBeInTheDocument()
  expect(xBtn()).not.toBeNull()
})

test('touch: no × on the row; the list menu offers Delete list…, which confirms before deleting', () => {
  mockTouch = true
  const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(<Watchlists />)
  expect(screen.getByText('Momentum Plays')).toBeInTheDocument()   // non-vacuity: the row IS drawn
  expect(xBtn()).toBeNull()
  fireEvent.contextMenu(screen.getByText('Momentum Plays'))
  fireEvent.click(screen.getByTestId('watchlist-delete-touch'))
  expect(confirmSpy).toHaveBeenCalledWith('Delete this watchlist?')
  expect(global.fetch.mock.calls.some(([, o]) => o && o.method === 'DELETE')).toBe(false)   // declined => nothing deleted
})
