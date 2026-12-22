// Top-tier audit #2 (2026-12-22): a member can reorder a watchlist on every device. The list menu's "Edit order" opens
// the list's rows with drag handles (ReorderList); a move writes PUT /api/watchlists/{id}/reorder with the whole order,
// and "Done" goes back to the list. The menu does not offer it on a linked list (its members are its source's) or on a
// list with fewer than two symbols. (Mock set copied from Watchlists.touchDelete.test.jsx.)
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
  mockTouch = true
  mockMine = [PLAIN]
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const reorderCalls = () => globalThis.fetch.mock.calls.filter(([url, o]) => String(url).endsWith('/reorder') && o?.method === 'PUT')
const openEditOrder = () => {
  fireEvent.click(screen.getByText('Momentum Plays'))          // expand the list
  fireEvent.contextMenu(screen.getByText('Momentum Plays'))    // its menu (a long-press on touch, right-click on desktop)
  fireEvent.click(screen.getByTestId('watchlist-edit-order'))
}
const handleOf = (sym) => document.querySelector(`[data-reorder-row="${sym}"] [data-reorder-handle]`)
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

test('Edit order opens the handles; a move writes the whole new order to the reorder endpoint; Done closes it', async () => {
  render(<Watchlists />)
  openEditOrder()
  expect(screen.getByTestId('watchlist-reorder')).toBeInTheDocument()
  fireEvent.keyDown(handleOf('AAPL'), { key: 'ArrowDown' })
  await flush()
  const calls = reorderCalls()
  expect(calls).toHaveLength(1)
  expect(calls[0][0]).toBe('/api/watchlists/wl1/reorder')
  expect(JSON.parse(calls[0][1].body)).toEqual({ item_ids: ['i2', 'i1', 'i3'] })
  fireEvent.click(screen.getByTestId('watchlist-reorder-done'))
  expect(screen.queryByTestId('watchlist-reorder')).toBeNull()
})

test('a refused write puts the rows back and says so', async () => {
  globalThis.fetch.mockImplementation((url) => Promise.resolve(
    String(url).endsWith('/reorder') ? { ok: false, status: 500, json: () => Promise.resolve({}) } : { ok: true, status: 200, json: () => Promise.resolve({}) }))
  render(<Watchlists />)
  openEditOrder()
  fireEvent.keyDown(handleOf('NVDA'), { key: 'Home' })
  await flush()
  const order = [...document.querySelectorAll('[data-reorder-row]')].map((el) => el.getAttribute('data-reorder-row'))
  expect(order).toEqual(['AAPL', 'MSFT', 'NVDA'])
  expect(screen.getByTestId('watchlist-reorder').textContent).toMatch(/Could not save the new order/)
})

test('not offered on a list with one symbol', () => {
  mockMine = [{ ...PLAIN, items: PLAIN.items.slice(0, 1) }]
  render(<Watchlists />)
  fireEvent.contextMenu(screen.getByText('Momentum Plays'))
  expect(screen.getByText('Copy list to clipboard')).toBeInTheDocument()   // non-vacuity: the menu IS open
  expect(screen.queryByTestId('watchlist-edit-order')).toBeNull()
})

test('not offered on a linked list (its members belong to its source)', () => {
  mockMine = [{ ...LINKED, items: [...LINKED.items, { id: 'i9', sym: 'AMD', notes: '' }] }]
  render(<Watchlists />)
  fireEvent.contextMenu(screen.getByText('Leaders (linked)'))
  expect(screen.getByText('Copy list to clipboard')).toBeInTheDocument()
  expect(screen.queryByTestId('watchlist-edit-order')).toBeNull()
})

test('a mouse gets the same Edit order door', async () => {
  mockTouch = false
  render(<Watchlists />)
  openEditOrder()
  expect(handleOf('MSFT')).not.toBeNull()
})
