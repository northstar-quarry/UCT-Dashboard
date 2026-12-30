// Top-tier audit #14: a watchlist row is read by VoiceOver / TalkBack as one element, "NVDA, 181.20, up 2.30
// percent", the words a Today row uses (watchlist/rowSpokenLabel.js). (Mock set copied from Watchlists.touchDelete.test.jsx.)
import { render, screen, fireEvent } from '@testing-library/react'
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
let mockPrices = {}
let mockStale = new Set()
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
  default: () => ({ prices: mockPrices, isLoading: false, isStreaming: false, staleSymbols: mockStale }),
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
  mockPrices = {}
  mockStale = new Set()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const row = () => document.querySelector('[data-watch-sym="AAPL"]')
const show = () => { render(<Watchlists />); fireEvent.click(screen.getByText('Momentum Plays')) }   // expand the list

// Audit #14: a screen reader reads a ticker row as ONE element, its price and day change in words.
test('the row is read as one element: symbol, price and the day change in words', () => {
  mockPrices = { AAPL: { price: 181.2, change_pct: 2.3 } }
  show()
  expect(row()).not.toBeNull()
  expect(row().getAttribute('aria-label')).toMatch(/^AAPL, 181\.20, up 2\.30 percent/)
})

test('before a quote lands the row says just its symbol, never a 0', () => {
  show()
  expect(row().getAttribute('aria-label')).toBe('AAPL')
})

// Audit #5: a symbol the price server says stopped updating is dimmed and said to be delayed, never shown as live.
test('a stale symbol: the row is marked stale (its price and change dim) and its label says the price is delayed', () => {
  mockPrices = { AAPL: { price: 181.2, change_pct: 2.3 } }
  mockStale = new Set(['AAPL'])
  show()
  expect(row().hasAttribute('data-stale')).toBe(true)
  expect(row().getAttribute('aria-label')).toMatch(/delayed/)
})

// (2026-12-27) A coin nobody has traded for an hour or more: dimmed, and it says when it last traded.
test('a coin that stopped trading: the row is dimmed and says how long ago, with no change', () => {
  mockPrices = { AAPL: { price: 181.2, change_pct: null, old: true, observed_at: Math.floor(Date.now() / 1000) - 38 * 86400 - 60 } }
  show()
  expect(row().hasAttribute('data-stale')).toBe(true)
  expect(row().getAttribute('title')).toBe('Last traded 38 days ago')
  expect(row().getAttribute('aria-label')).toBe('AAPL, 181.20, last traded 38 days ago')
})

// (2026-12-27) CoinGecko's plan asks for its credit wherever its price stands: a list row says it on hover.
test('a coin CoinGecko prices carries its credit on hover, another price does not', () => {
  mockPrices = { AAPL: { price: 2, change_pct: 1, source: 'CoinGecko' } }
  show()
  expect(row().getAttribute('title')).toBe('Data provided by CoinGecko')
})

test('CONTROL: a live symbol is not marked', () => {
  mockPrices = { AAPL: { price: 181.2, change_pct: 2.3 } }
  show()
  expect(row().hasAttribute('data-stale')).toBe(false)
  expect(row().getAttribute('title')).toBe(null)
  expect(row().getAttribute('aria-label')).not.toMatch(/delayed/)
})

// (2026-12-30) A finger has no hover: the list itself shows the credit, on the page, while a row ON SCREEN has a
// CoinGecko price. It sits under the scrolling list (never inside it, so it cannot be scrolled away), links to
// CoinGecko, and is not a footer a board setting can hide.
const credit = () => screen.queryByTestId('coingecko-credit')

test('a list that shows a CoinGecko price shows the credit on the page, linked, pinned under the list', () => {
  mockTouch = true
  mockPrices = { AAPL: { price: 2, change_pct: 1, source: 'CoinGecko' } }
  show()
  expect(credit()).not.toBeNull()
  expect(credit().textContent).toBe('Data provided by CoinGecko')
  expect(credit().getAttribute('href')).toBe('https://www.coingecko.com')
  const scroller = document.querySelector('[data-scan-scroller]')
  expect(scroller).not.toBeNull()
  expect(scroller.contains(credit())).toBe(false)                              // pinned: not a row of the scroller
  expect(scroller.parentElement.contains(credit())).toBe(true)                 // and in the list's own panel
  expect(credit().closest('[data-chrome="footer"]')).toBeNull()                // never hidden with the footers
})

test('a mouse layout shows it too (the hover title stays on the row)', () => {
  mockPrices = { AAPL: { price: 2, change_pct: 1, source: 'CoinGecko' } }
  show()
  expect(credit()).not.toBeNull()
  expect(row().getAttribute('title')).toBe('Data provided by CoinGecko')
})

test('CONTROL: a price from another source draws no credit', () => {
  mockTouch = true
  mockPrices = { AAPL: { price: 181.2, change_pct: 2.3, source: 'FMP' } }
  show()
  expect(row()).not.toBeNull()
  expect(credit()).toBeNull()
})

test('CONTROL: a CoinGecko price in the store with its list closed (no row on screen) draws no credit', () => {
  mockTouch = true
  mockPrices = { AAPL: { price: 2, change_pct: 1, source: 'CoinGecko' } }
  render(<Watchlists />)                                                       // the list is not expanded
  expect(row()).toBeNull()
  expect(credit()).toBeNull()
})
