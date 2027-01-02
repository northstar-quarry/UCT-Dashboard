// Lane AL (top-tier audit round 3, #10): "press Shift+F" is a keyboard hint; a phone or tablet has no Shift key. On
// touch the header's "Shift+F" badge is not drawn, and the empty Flagged list names a control that is really there.
// (2027-01-01) It said "tap the flag button on any chart", and no touch chart has one: it says Today's words now, the
// star beside a ticker in search (today/Today.jsx FLAG_HINT_TOUCH, corrected there on 2026-12-29).
// (Mock set copied from Watchlists.touchDelete.test.jsx.)
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { render, screen, fireEvent } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
// Today's sentence, read from Today's source and not imported: the Watchlists page is drawn inside the Charts board and
// must not load another page's module, and neither should its test (under this file's mocks).
const HERE = dirname(fileURLToPath(import.meta.url))
const TODAY_HINT = /export const FLAG_HINT_TOUCH = '([^']+)'/.exec(readFileSync(join(HERE, 'today', 'Today.jsx'), 'utf8'))?.[1]
const PAGE_SRC = readFileSync(join(HERE, 'Watchlists.jsx'), 'utf8')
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
let mockMine = []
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

test('a keyboard (mouse) member keeps the Shift+F hint', () => {
  const { container } = render(<Watchlists />)
  fireEvent.click(screen.getByText('Flagged'))
  expect(container.textContent).toMatch(/No flagged tickers|Flagged is empty/)
  expect(container.textContent).toMatch(/Shift\+?F/)
  expect(container.textContent).toMatch(/press Shift\+F on any chart\./i)   // the keyboard sentence, as it was
  expect(container.textContent).not.toMatch(/tap the star/i)
})

test('touch: no Shift+F anywhere; the empty Flagged list names the star in search, in the words Today uses', () => {
  expect(TODAY_HINT).toMatch(/tap the star beside it in search/)   // non-vacuity: Today's sentence was found
  mockTouch = true
  const { container } = render(<Watchlists />)
  expect(screen.getAllByText(/Flagged/).length).toBeGreaterThan(0)   // non-vacuity: the Flagged list IS drawn
  fireEvent.click(screen.getByText('Flagged'))   // open the list: its empty state is the hint
  expect(container.textContent).not.toMatch(/Shift/)
  expect(container.textContent).not.toMatch(/flag button/i)
  expect(container.textContent).toContain(TODAY_HINT)
})

// The board's empty card (inside the Charts board) says it too; it is not drawn in this file, so its words are read.
test('both empty Flagged hints carry the touch sentence of Today, and neither names a flag button', () => {
  expect(PAGE_SRC.split(`'${TODAY_HINT}'`).length - 1).toBe(2)
  expect(PAGE_SRC).not.toMatch(/tap the flag button/i)
  // the keyboard sentences are as they were
  expect(PAGE_SRC).toContain('<>Add tickers here, or press <kbd>Shift</kbd>+<kbd>F</kbd> on any chart.</>')
  expect(PAGE_SRC).toContain('<>Press <strong>Shift+F</strong> on any chart.</>')
})
