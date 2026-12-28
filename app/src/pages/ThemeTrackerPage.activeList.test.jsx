// The theme tracker on a board takes the arrows only as the board's ACTIVE list (2026-12-01). See AL1-AL4 below.
import { render, screen, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

// ── Heavy leaves ──
vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => null }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBar: () => {}, prefetchBars: () => {}, prefetchBarsToIDB: () => {},
  prefetchAllTimeframes: () => {}, prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {},
  prewarmVisibleList: () => {}, warmMemFromIDB: () => {},
}))

// ── Data hooks — one theme, one holding, exactly as the chartmount harness ──
const THEME_DATA = {
  themes: [
    {
      ticker: 'TESTTHEME',
      name: 'Test Theme',
      etf_name: null,
      group_return: { '1d': 1.5 },
      holdings: [
        { sym: 'AAPL', name: 'Apple Inc', returns: { '1d': 1.5 }, ref_prices: { '1d': 100 } },
        { sym: 'MSFT', name: 'Microsoft', returns: { '1d': 1.0 }, ref_prices: { '1d': 100 } },
        { sym: 'NVDA', name: 'Nvidia', returns: { '1d': 0.5 }, ref_prices: { '1d': 100 } },
      ],
    },
  ],
}
vi.mock('../hooks/useMobileSWR', () => ({
  default: (key) => {
    if (key === '/api/theme-performance') return { data: THEME_DATA, isLoading: false }
    if (key === '/api/theme-rotation') return { data: { rankings: {} } }
    return { data: undefined, isLoading: false }
  },
}))

// ── The hook under observation ──
const flagSpy = { toggle: vi.fn(), flagged: [] }
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: flagSpy.flagged,
    toggle: flagSpy.toggle,
    isFlagged: (s) => flagSpy.flagged.includes(s),
  }),
}))

vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null }) }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (raw, fallback) => fallback,
}))
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
// the board's symbol is AAPL (nobody picked it in this widget); setSym is the colour group's
const hub = { sym: 'AAPL', setSym: vi.fn() }
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => hub,
}))
const scanSpy = vi.fn()
vi.mock('../components/chart/neighborFrames', async (orig) => ({ ...(await orig()), publishScanNeighbors: (...a) => scanSpy(...a) }))

const ThemeTrackerPage = (await import('./ThemeTrackerPage')).default

// ⭐⭐ (2026-12-01, the owner's board: ABBA 46656883809 and his own session) THE ARROWS GO TO THE LIST THE MEMBER LAST
// PRESSED OR FOCUSED. On a board the tracker shares the board's active-list ref with the watchlists. With no list active
// yet its window keydown took the arrows whenever the board's symbol sat in ANY theme (its universe is every holding), so
// a walk down the member's list jumped into a theme's holdings, rows nothing had prepared: 1-2 s a press.
//   AL1 (red first) on a board, a tracker that is not the active list takes no arrow (none active yet, or another one)
//   AL2 active (pressed), it walks its rows, as before
//   AL3 (red first) the active tracker names its next rows for the charts to prepare (publishScanNeighbors), as the
//       watchlist does; an inactive one names none
//   AL4 off a board (no shared ref: the theme tracker page) it answers the arrows as before
beforeEach(() => { hub.setSym.mockClear(); scanSpy.mockClear(); localStorage.clear() })
afterEach(() => { vi.unstubAllGlobals() })
const press = () => { const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }); window.dispatchEvent(ev); return ev }

test('AL1 (red first) on a board, a tracker that is not the active list takes no arrow', async () => {
  const activeRef = { current: null }
  render(<ThemeTrackerPage embedded activeRef={activeRef} widgetKey="th1" />)
  await screen.findByText('Test Theme', {}, { timeout: 8000 })
  const ev = press()
  expect(ev.defaultPrevented, 'the tracker took the arrow with no list active').toBe(false)
  expect(hub.setSym).not.toHaveBeenCalled()
  activeRef.current = 'wl-other'
  expect(press().defaultPrevented, 'the tracker took the arrow from the active watchlist').toBe(false)
  expect(hub.setSym).not.toHaveBeenCalled()
})

test('AL2 active (pressed), it walks its rows', async () => {
  const activeRef = { current: null }
  const user = userEvent.setup()
  render(<ThemeTrackerPage embedded activeRef={activeRef} widgetKey="th1" />)
  await user.click(await screen.findByText('Test Theme', {}, { timeout: 8000 }))
  await user.click(await screen.findByText('AAPL', {}, { timeout: 8000 }))
  expect(activeRef.current).toBe('th1')
  hub.setSym.mockClear()
  expect(press().defaultPrevented).toBe(true)
  expect(hub.setSym).toHaveBeenCalledWith('MSFT', { byPress: 'arrow' })   // (the arrow key's own step says it is a press)
})

test('AL3 (red first) the active tracker names its next rows; an inactive one names none', async () => {
  const activeRef = { current: null }
  const user = userEvent.setup()
  render(<ThemeTrackerPage embedded activeRef={activeRef} widgetKey="th1" />)
  await screen.findByText('Test Theme', {}, { timeout: 8000 })
  await act(async () => {})
  expect(scanSpy, 'an inactive tracker named rows').not.toHaveBeenCalled()
  await user.click(screen.getByText('Test Theme'))
  await user.click(await screen.findByText('MSFT', {}, { timeout: 8000 }))
  await act(async () => {})
  const last = scanSpy.mock.calls.at(-1)
  expect(last, 'the active tracker named no rows').toBeTruthy()
  expect(last[0]).toBe('MSFT')
  expect(last[1][0], 'the row ahead first').toBe('NVDA')
})

test('AL4 off a board (no shared ref) it answers the arrows as before', async () => {
  render(<ThemeTrackerPage />)
  await screen.findByText('Test Theme', {}, { timeout: 8000 })
  expect(press().defaultPrevented).toBe(true)
  expect(hub.setSym).toHaveBeenCalledWith('MSFT', { byPress: 'arrow' })   // (the arrow key's own step says it is a press)
})
