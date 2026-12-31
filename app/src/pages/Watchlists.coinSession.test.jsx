// A coin in a watchlist set to EXT (extended hours): it trades around the clock, so it keeps its plain day change, price and
// volume there. It read as three dashes (owner 12-30).
import { render, screen } from '@testing-library/react'
import { vi, test, expect } from 'vitest'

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

// Made-up quotes, after the close: the stock moved after hours, the coin has no session at all.
const PRICES = {
  AAPL: { price: 101, change_pct: 1, change: 1, volume: 5000, prev_close: 100, day_close: 101, rth_close: 101, market_session: 'post_market', ext_fresh: true, ext_price: 103.02, ext_volume: 40 },
  BTCUSD: { price: 40000, change_pct: 2.5, change: 975.61, volume: 280000000, market_session: 'regular', asset_class: 'crypto' },
}

// ── Data hooks ──
const WL = { id: 'wl1', name: 'Momentum Plays', description: '', items: [{ id: 'i1', sym: 'AAPL', notes: '' }, { id: 'i2', sym: 'BTCUSD', notes: '' }] }
const mutateMine = vi.fn()
vi.mock('swr', () => ({
  default: (key) => (key === '/api/watchlists?include_prebuilt=0'
    ? { data: [WL], mutate: mutateMine }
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
  default: () => ({ prices: PRICES, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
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
const row = (sym) => screen.getByText(sym).closest('[role="option"], [data-sym], [class*="wlRow"], [class*="tickerRow"]')

test.each(['ext', 'rth'])('a coin keeps its day change, price and volume in %s mode; a stock follows the mode', (mode) => {
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" sessionMode={mode} onSessionMode={() => {}} />)
  const coin = row('BTCUSD').textContent
  expect(coin).toContain('+2.50%')
  expect(coin).toMatch(/40,?000/)
  expect(coin).toMatch(/7(\.0)?K/)      // coins (280 million dollars at 40,000), not the dollars
  expect(coin).not.toMatch(/280/)
  expect(coin).not.toContain('—')
  expect(row('AAPL').textContent).toContain(mode === 'ext' ? '+2.00%' : '+1.00%')
})
