// Lane R1 #5 (2026-12-22): Flagged gets the same "Edit order" as every list (Lane L's ReorderList), written through
// the flagged door (`reorderFlagged` -> PUT /api/watchlists/flagged/reorder, an order of the symbols, never a set).
// (Mock set copied from Watchlists.editOrder.test.jsx.)
import { render, screen, fireEvent, act } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
vi.mock('../lib/nativeBridge', async (orig) => ({ ...(await orig()), haptic: () => {}, reloadNativeWidgets: vi.fn() }))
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
const PLAIN = { id: 'wl1', user_id: 'u1', name: 'Momentum Plays', description: '', items: [{ id: 'i1', sym: 'AAPL', notes: '' }, { id: 'i2', sym: 'MSFT', notes: '' }, { id: 'i3', sym: 'NVDA', notes: '' }] }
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
const reorderFlagged = vi.fn(async () => true)
let mockFlagged = ['AAPL', 'MSFT', 'NVDA']
vi.mock('../hooks/useFlagged', () => ({
  reorderFlagged: (...a) => reorderFlagged(...a),
  useFlagged: () => ({
    flagged: mockFlagged, toggle: () => {}, remove: () => {},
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
  mockTouch = true
  mockMine = [PLAIN]
  mockFlagged = ['AAPL', 'MSFT', 'NVDA']
  reorderFlagged.mockClear()
  reorderFlagged.mockImplementation(async () => true)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

const flaggedName = () => screen.getAllByText('Flagged').find((el) => el.tagName === 'SPAN')
const openFlaggedEditOrder = () => {
  fireEvent.click(flaggedName())
  fireEvent.contextMenu(flaggedName())
  fireEvent.click(screen.getByTestId('watchlist-edit-order'))
}
const handleOf = (sym) => document.querySelector(`[data-reorder-row="${sym}"] [data-reorder-handle]`)
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

test('Edit order on Flagged: the handles, and a move writes the symbols in their new order through the flagged door', async () => {
  render(<Watchlists />)
  openFlaggedEditOrder()
  expect(screen.getByTestId('watchlist-reorder')).toBeInTheDocument()
  fireEvent.keyDown(handleOf('AAPL'), { key: 'ArrowDown' })
  await flush()
  expect(reorderFlagged).toHaveBeenCalledTimes(1)
  expect(reorderFlagged).toHaveBeenCalledWith(['MSFT', 'AAPL', 'NVDA'])
  // ⛔ never the generic list route, which would read "flagged" as a list id
  expect(globalThis.fetch.mock.calls.some(([u]) => String(u) === '/api/watchlists/flagged/reorder' || String(u).endsWith('/flagged/reorder'))).toBe(false)
  fireEvent.click(screen.getByTestId('watchlist-reorder-done'))
  expect(screen.queryByTestId('watchlist-reorder')).toBeNull()
})

test('a refused Flagged reorder puts the rows back and says so', async () => {
  reorderFlagged.mockImplementation(async () => false)
  render(<Watchlists />)
  openFlaggedEditOrder()
  fireEvent.keyDown(handleOf('NVDA'), { key: 'Home' })
  await flush()
  const order = [...document.querySelectorAll('[data-reorder-row]')].map((el) => el.getAttribute('data-reorder-row'))
  expect(order).toEqual(['AAPL', 'MSFT', 'NVDA'])
  expect(screen.getByTestId('watchlist-reorder').textContent).toMatch(/Could not save the new order/)
})

test('CONTROL: not offered on a Flagged list of one', () => {
  mockFlagged = ['AAPL']
  render(<Watchlists />)
  fireEvent.contextMenu(flaggedName())
  expect(screen.getByText('Copy list to clipboard')).toBeInTheDocument()   // the menu IS open
  expect(screen.queryByTestId('watchlist-edit-order')).toBeNull()
})
