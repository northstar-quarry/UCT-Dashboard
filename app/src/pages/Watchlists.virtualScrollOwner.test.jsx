/**
 * A ROW OF A VIRTUALIZED LIST IS ScanRows' TO SCROLL (section 3.3 change 5, 2026-11-28).
 *
 * Watchlists' selection effect called `scrollIntoView({ block: 'nearest' })` on the selected row after ScanRows had
 * already placed it from the virtualizer's measurements (`rowPlacement`): for a row in view it scrolls nothing, and
 * asking forces a synchronous layout of the board in the switch's key task (6.3 ms of an arrow press, CPU profiles of a
 * local build of master mapped to source: scrollIntoView < Watchlists.jsx selection effect).
 *   V1 (red before the change) a selected row of a virtualized list is never scrollIntoView'd: ScanRows placed it
 *   V2 control: the same selection far down the list still moves it, through ScanRows (centred), so the list is not
 *      left un-scrolled
 *   V3 control: a row of a list rendered outright (no ScanRows) is still scrollIntoView'd, as before
 *   V4 (review of #2982) a CLICK on a virtualized row nudges it into view (as on a short list), never in the click's
 *      task; an arrow-style selection (the hub symbol) still is not nudged. (2026-12-29, red before) nor in the frame
 *      that shows the press: the observer's answer after it says whether the row was cut off (V4b: one in view is left)
 *   V5 (2026-11-28, the zoomed-out tc flip profile: 8.4 ms of scrollIntoView in the key task) a row of a list rendered
 *      outright is never scrolled in the selection's task: an IntersectionObserver answers after the frame, and only a
 *      row not wholly visible is scrolled (V5b: one in view is not scrolled at all)
 */
import { render, screen, fireEvent, act } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

// the virtualizer as a stand-in (jsdom lays nothing out): a 300 px view of 30 px rows at the top, the first 20 rows
// mounted, every scrollToIndex recorded (the scanRowsScroll rail's double)
const V = vi.hoisted(() => ({ calls: [] }))
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    useVirtualizer: (opts) => {
      const n = opts.count
      const m0 = opts.scrollMargin || 0
      const rows = Array.from({ length: n }, (_, i) => ({ index: i, key: i, start: m0 + i * 30, end: m0 + (i + 1) * 30, size: 30, lane: 0 }))
      return {
        scrollOffset: 0, scrollRect: { width: 200, height: 300 }, measurementsCache: rows,
        getVirtualItems: () => rows.slice(0, Math.min(n, 20)), getTotalSize: () => n * 30, measureElement: () => {},
        scrollToIndex: (index, o) => { V.calls.push({ index, align: o && o.align }) },
      }
    },
  }
})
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

// LONG = above VIRTUALIZE_MIN_ROWS (120): it renders through ScanRows. SHORT renders outright.
const LONG = { id: 'wl1', name: 'Long List', description: '', items: Array.from({ length: 200 }, (_, i) => ({ id: `i${i}`, sym: `S${i}`, notes: '' })) }
const SHORT = { id: 'wl2', name: 'Short List', description: '', items: ['AAPL', 'MSFT', 'NVDA', 'AMD', 'AVGO', 'MU'].map((s, i) => ({ id: `j${i}`, sym: s, notes: '' })) }
vi.mock('swr', () => ({
  default: (key) => {
    if (key === '/api/watchlists?include_prebuilt=0') return { data: [LONG, SHORT], mutate: () => {} }
    if (key === '/api/watchlists/public') return { data: [], mutate: () => {} }
    return { data: [], mutate: () => {} }
  },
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
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [], tagByKey: {}, setTagLabel: () => {} }) }))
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
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => false, useIsPhone: () => false, useIsTablet: () => false, useIsDesktop: () => true,
  useHasCoarsePointer: () => false, useHasNoHover: () => false,
}))

// The hub symbol IS the return signal: on re-mount the chart's current review
// symbol arrives here, and the list must land on it.
let HUB = null
vi.mock('./charts/ChartsSymContext', () => ({
  ChartsSymContext: { Provider: ({ children }) => children },
  useChartsSym: () => ({ sym: HUB, setSym: () => {} }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))

const Watchlists = (await import('./Watchlists')).default

let scrolled
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  scrolled = []
  V.calls.length = 0
  window.HTMLElement.prototype.scrollIntoView = function scrollIntoViewSpy() { scrolled.push(this.getAttribute('data-watch-sym')) }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals(); HUB = null })

/** An IntersectionObserver double: records what is observed; `fire(ratio)` answers every observer as the browser would
 *  after the frame. */
function stubIO() {
  const obs = []
  class IO {
    constructor(cb) { this.cb = cb; this.targets = []; this.off = false; obs.push(this) }
    observe(t) { this.targets.push(t) }
    disconnect() { this.off = true }
  }
  vi.stubGlobal('IntersectionObserver', IO)
  return { obs, fire: (ratio) => { for (const o of obs) if (!o.off) o.cb(o.targets.map((target) => ({ target, intersectionRatio: ratio }))) } }
}

test("V1 a selected row of a virtualized list is not scrollIntoView'd (ScanRows placed it)", async () => {
  const io = stubIO()                               // (the suite's own observer never answers: it would hide a nudge)
  HUB = 'S5'
  render(<Watchlists embedded pickList="user:wl1" pickName="Long List" />)
  await screen.findAllByText('Long List')
  await new Promise((r) => setTimeout(r, 50))
  const row = document.querySelector('[data-watch-sym="S5"]')
  expect(row, 'the row never mounted').toBeTruthy()
  expect(row.closest('[data-index]'), 'the row is not in the virtualized window').toBeTruthy()
  act(() => io.fire(0.4))
  expect(scrolled).toEqual([])
  expect(V.calls).toEqual([])                       // in view: ScanRows moved nothing either
})

test('V2 control: a selection far down the virtualized list is still brought into view, by ScanRows', async () => {
  HUB = 'S150'
  render(<Watchlists embedded pickList="user:wl1" pickName="Long List" />)
  await screen.findAllByText('Long List')
  await new Promise((r) => setTimeout(r, 50))
  expect(V.calls).toContainEqual({ index: 150, align: 'center' })
})

test("V3 control: a row of a list rendered outright, out of view, is still scrollIntoView'd", async () => {
  const io = stubIO()
  HUB = 'AVGO'
  render(<Watchlists embedded pickList="user:wl2" pickName="Short List" />)
  await screen.findAllByText('Short List')
  await new Promise((r) => setTimeout(r, 50))
  expect(document.querySelector('[data-watch-sym="AVGO"]')?.closest('[data-index]')).toBeNull()
  act(() => io.fire(0))
  expect(scrolled[scrolled.length - 1]).toBe('AVGO')
})

test('V5 a row of a list rendered outright is scrolled only after the frame, and only when it is out of view', async () => {
  const io = stubIO()
  HUB = 'AVGO'
  render(<Watchlists embedded pickList="user:wl2" pickName="Short List" />)
  await screen.findAllByText('Short List')
  await new Promise((r) => setTimeout(r, 50))
  expect(document.querySelector('[data-watch-sym="AVGO"]')?.closest('[data-index]')).toBeNull()
  expect(scrolled, 'scrolled before the observer answered (a layout read in the selection task)').toEqual([])
  expect(io.obs.some((o) => !o.off && o.targets.some((t) => t.getAttribute('data-watch-sym') === 'AVGO')), 'NON-VACUITY: the row is observed').toBe(true)
  act(() => io.fire(0.4))
  expect(scrolled).toEqual(['AVGO'])
})

test('V5b ...a row wholly in view is not scrolled at all', async () => {
  const io = stubIO()
  HUB = 'AVGO'
  render(<Watchlists embedded pickList="user:wl2" pickName="Short List" />)
  await screen.findAllByText('Short List')
  await new Promise((r) => setTimeout(r, 50))
  act(() => io.fire(1))
  expect(scrolled).toEqual([])
})

test('V4 a click on a virtualized row nudges it into view after the frame that shows the press, not in the click task', async () => {
  const io = stubIO()
  const view = render(<Watchlists embedded pickList="user:wl1" pickName="Long List" />)
  await screen.findAllByText('Long List')
  await new Promise((r) => setTimeout(r, 50))
  const row = document.querySelector('[data-watch-sym="S7"]')
  expect(row?.closest('[data-index]'), 'S7 is not in the virtualized window').toBeTruthy()
  scrolled.length = 0
  let inTask = null
  act(() => { fireEvent.click(row); inTask = scrolled.slice() })
  expect(inTask).toEqual([])                                   // nothing scrolled inside the click task
  await act(async () => { await new Promise((r) => requestAnimationFrame(() => r())); await new Promise((r) => setTimeout(r, 20)) })
  expect(scrolled, 'scrolled in the press\'s own frame (one more layout of the board)').toEqual([])
  expect(io.obs.some((o) => !o.off && o.targets.includes(row)), 'NON-VACUITY: the clicked row is observed').toBe(true)
  act(() => io.fire(0.4))
  expect(scrolled).toEqual(['S7'])                             // cut off: nudged
  // an arrow-style selection afterwards (the hub's symbol, no click) is not nudged
  scrolled.length = 0
  HUB = 'S9'
  view.rerender(<Watchlists embedded pickList="user:wl1" pickName="Long List" />)
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect(document.querySelector('[data-watch-sym="S9"][class*="listRowSelected"]'), 'NON-VACUITY: S9 is the selected row').toBeTruthy()
  act(() => io.fire(0.4))
  expect(scrolled).toEqual([])
})

test('V4b ...a clicked row wholly in view is not scrolled at all', async () => {
  const io = stubIO()
  render(<Watchlists embedded pickList="user:wl1" pickName="Long List" />)
  await screen.findAllByText('Long List')
  await new Promise((r) => setTimeout(r, 50))
  const row = document.querySelector('[data-watch-sym="S7"]')
  scrolled.length = 0
  act(() => { fireEvent.click(row) })
  await act(async () => { await new Promise((r) => requestAnimationFrame(() => r())); await new Promise((r) => setTimeout(r, 20)) })
  expect(io.obs.some((o) => !o.off && o.targets.includes(row)), 'NON-VACUITY: the clicked row is observed').toBe(true)
  act(() => io.fire(1))
  expect(scrolled).toEqual([])
})
