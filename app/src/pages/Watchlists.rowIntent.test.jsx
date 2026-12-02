// ⭐ (2026-12-01, the 9-chart board's watchlist click) THE ROW UNDER THE POINTER IS NAMED AS THE CHARTS' NEXT ROW
// (neighborFrames.publishIntentNext), so a click lands on a prepared row:
//   R1 (red first) a press on a row names it at once (the press precedes its click by ~80-150 ms)
//   R2 a pointer resting on a row names it after ROW_INTENT_DWELL_MS, never before (a sweep across rows names none)
//   R3 a pointer that moves on before the dwell names only the row it rests on
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => null }))
const calls = { toIDB: [], mem: [], urgent: [] }
vi.mock('../utils/prefetchBars', () => ({
  prefetchBarsToIDB: (syms, tf, opts) => { calls.toIDB.push({ syms: [...syms], tf, priority: !!opts?.priority }) },
  prefetchAllTimeframes: () => {},
  prefetchListAllTimeframes: () => {},
  warmMemFromIDB: (syms, tfs) => { calls.mem.push({ syms: [...syms], tfs }) },
  prefetchBars: (syms, tf, opts) => { if (opts?.urgent) calls.urgent.push({ syms: [...syms], tf }) },
  prefetchBarOnIntent: () => {}, prewarmVisibleList: () => {},
}))
const intents = []   // every publishIntentNext(center, sym)
vi.mock('../components/chart/neighborFrames', async (importOriginal) => ({
  ...(await importOriginal()),
  publishScanNeighbors: () => {},
  publishIntentNext: (center, sym) => { intents.push([center, sym]) },
}))
vi.mock('../lib/chartReadoutStore', () => ({
  subscribeChartReadouts: () => () => {}, getChartReadout: () => null, hasFreshReadouts: () => false,
}))

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ']
const WL = {
  id: 'wl1', name: 'Momentum Plays', description: '',
  items: SYMS.map((sym, i) => ({ id: `i${i}`, sym, notes: '' })),
}
// ⛔ EVERY MOCKED HOOK ANSWERS WITH THE SAME OBJECT ON EVERY RENDER, as the real ones do between data
// changes. The effect under test is keyed on the list derived from them: a mock that built a new array per
// render would re-run it on every re-render, which is not the product and not what is measured here.
const NOOP = () => {}
const SWR_LISTS = { data: [WL], mutate: NOOP }
const SWR_NONE = { data: [], mutate: NOOP }
vi.mock('swr', () => ({
  default: (key) => (key === '/api/watchlists?include_prebuilt=0' ? SWR_LISTS : SWR_NONE),
}))
const AUTH = { user: { id: 'u1', role: 'user', display_name: 'Pat' } }
vi.mock('../context/AuthContext', () => ({ useAuth: () => AUTH }))
const FLAGGED = {
  flagged: [], toggle: NOOP, remove: NOOP, isFlagged: () => false,
  isShared: false, toggleShare: NOOP, flaggedName: 'Flagged', renameFlagged: NOOP,
}
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => FLAGGED }))
const TAGS = {
  tags: {}, setTag: NOOP, removeTag: NOOP, getTag: () => null,
  shared: [], isColorShared: () => false, toggleShareColor: NOOP, communityTags: [],
}
vi.mock('../hooks/useTickerTags', () => ({ default: () => TAGS }))
const ALERTS = { alerts: [], createAlert: NOOP, deleteAlert: NOOP, getAlertsForSym: () => [], hasAlert: () => false }
vi.mock('../hooks/useWatchlistAlerts', () => ({ default: () => ALERTS }))
const TAG_COLORS = { tagColors: [], tagByKey: {}, setTagLabel: NOOP }
vi.mock('../hooks/useTagColors', () => ({ default: () => TAG_COLORS }))
const PREFS = { prefs: {}, setPref: NOOP, loading: false }
vi.mock('../hooks/usePreferences', () => ({
  default: () => PREFS,
  parsePref: (raw, fallback) => fallback,
}))
const PRICES = { prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => PRICES }))
const PERF = { perfData: {}, isLoading: false }
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => PERF }))
const META = { metaData: {}, isLoading: false }
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => META }))
const THEMES = { themeData: {}, isLoading: false }
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => THEMES }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))
const hub = { sym: null, setSym: NOOP, tf: '5' }
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => hub,
}))
const NAVIGATE = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => NAVIGATE }))

const { default: Watchlists, ROW_INTENT_DWELL_MS } = await import('./Watchlists')
const row = (sym) => document.querySelector(`[data-watch-sym="${sym}"]`)
async function mounted() {
  hub.sym = 'CCC'
  render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
  await screen.findByText('FFF')
  intents.length = 0
}
afterEach(() => { vi.useRealTimers() })

test('R1 (red first) a press on a row names it as the next row of the symbol the charts show, at once', async () => {
  await mounted()
  fireEvent.pointerDown(row('FFF'))
  expect(intents.at(-1)?.[1], 'the pressed row was not named').toBe('FFF')
})

test('R2 a pointer resting on a row names it after the dwell, never before', async () => {
  await mounted()
  vi.useFakeTimers()
  fireEvent.pointerEnter(row('GGG'))
  vi.advanceTimersByTime(ROW_INTENT_DWELL_MS - 5)
  expect(intents.length, 'named before the dwell').toBe(0)
  vi.advanceTimersByTime(10)
  expect(intents.at(-1)?.[1]).toBe('GGG')
})

test('R3 a pointer sweeping across rows names only the row it rests on', async () => {
  await mounted()
  vi.useFakeTimers()
  fireEvent.pointerEnter(row('DDD'))
  vi.advanceTimersByTime(20)
  fireEvent.pointerEnter(row('EEE'))
  vi.advanceTimersByTime(20)
  fireEvent.pointerEnter(row('HHH'))
  vi.advanceTimersByTime(ROW_INTENT_DWELL_MS + 5)
  expect(intents.map((x) => x[1])).toEqual(['HHH'])
})
