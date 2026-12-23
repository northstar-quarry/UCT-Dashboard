// Watchlists on touch (Lane Y5 / continuity analysis X9; iOS's swipe order since lane M): the row's swipe actions, the % Chg cell's tap-to-cycle,
// (No manual reorder: the shipping list is always column-sorted, WATCHLIST_DEFAULT_SORT, on every client.) Same scoped (pickList) harness as Watchlists.rowmenu.test.jsx.
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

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
  items: [{ id: 'i1', sym: 'AAPL', notes: '' }, { id: 'i2', sym: 'MSFT', notes: '' }],
}
const COMMUNITY_WL = {
  id: 'cw1', name: "Ravi's Board", description: '', owner_name: 'Ravi',
  items: [{ id: 'ci1', sym: 'TSLA', notes: 'his note, not yours' }],
}
const mutateMine = vi.fn()
const toggleFlag = vi.fn()
// Prebuilt rows are swapped per test (an alias pick needs one carrying `alias`).
const hoisted = vi.hoisted(() => ({ prebuilt: [], mineError: false }))
// Keys are matched on the PATH: the prebuilt catalogue is now requested as the
// slim directory (`?include_items=0`), and a prebuilt list's MEMBERSHIP arrives
// through a separate array-keyed fetch. Matching whole URL strings made this mock
// silently answer `[]` the moment a flag was added — which is how the page under
// test lost its rows without any production code being wrong.
const _key = (k) => (typeof k === 'string' ? k.split('?')[0] : null)
vi.mock('swr', () => ({
  default: (key) => {
    if (_key(key) === '/api/watchlists') return hoisted.mineError
      ? { data: undefined, error: new Error('503'), mutate: mutateMine }
      : { data: [WL], mutate: mutateMine }
    if (_key(key) === '/api/watchlists/public') return { data: [COMMUNITY_WL], mutate: () => {} }
    if (_key(key) === '/api/watchlists/prebuilt') return { data: hoisted.prebuilt, mutate: () => {} }
    return { data: undefined, mutate: () => {} }
  },
}))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'user', display_name: 'Pat' } }),
}))
vi.mock('../hooks/useFlagged', () => ({
  useFlagged: () => ({
    flagged: [], toggle: toggleFlag, remove: () => {}, isFlagged: () => false,
    isShared: false, toggleShare: () => {}, flaggedName: 'Flagged', renameFlagged: () => {},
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
  default: () => ({ prices: { AAPL: { price: 101.5, change_pct: 1.5, change: 1.5, prev_close: 100 } }, isLoading: false, isStreaming: false, staleSymbols: new Set() }),
}))
vi.mock('../hooks/useWatchlistPerformance', () => ({ default: () => ({ perfData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistMeta', () => ({ default: () => ({ metaData: {}, isLoading: false }) }))
vi.mock('../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: {}, isLoading: false }) }))
vi.mock('../hooks/useBreakpoint', () => ({
  useIsTouch: () => true, useIsPhone: () => true, useIsTablet: () => false, useIsDesktop: () => false,
  useHasCoarsePointer: () => true, useHasNoHover: () => true,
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
  hoisted.mineError = false
  mutateMine.mockClear()
  toggleFlag.mockClear()
  createAlert.mockClear()
  localStorage.clear()
  fetchMock = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals() })

const renderOwned = () => render(<Watchlists embedded pickList="user:wl1" pickName="Momentum Plays" />)
const symCell = (sym) => screen.getByText(sym).closest('[class*="symCell"]')
function drag(el, x0, y0, x1, y1) {
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: x0, clientY: y0, button: 0 })
  fireEvent.pointerMove(el, { pointerType: 'touch', clientX: (x0 + x1) / 2, clientY: (y0 + y1) / 2 })
  fireEvent.pointerMove(el, { pointerType: 'touch', clientX: x1, clientY: y1 })
  fireEvent.pointerUp(el, { pointerType: 'touch', clientX: x1, clientY: y1 })
  fireEvent.click(el)
}
const calls = (method) => fetchMock.mock.calls.filter(([, init]) => (init?.method || 'GET') === method)

// Lane M (top-tier audit round 2): iOS's order. A short swipe LEFT reveals Remove and removes nothing; a tap on it
// removes, with Undo. Swipe RIGHT flags (a long one sets an alert). It used to be: swipe right and the row was gone.
const removeButton = () => screen.queryByRole('button', { name: 'Remove AAPL' })

test('swipe LEFT reveals Remove and removes nothing; tapping it removes the row, and Undo puts it back', async () => {
  renderOwned()
  drag(symCell('AAPL'), 200, 20, 110, 22)
  expect(removeButton()).not.toBeNull()
  expect(calls('DELETE')).toHaveLength(0)
  // A finger on the revealed Remove: its press must not close the row before the tap lands.
  fireEvent.pointerDown(removeButton(), { pointerType: 'touch' })
  fireEvent.click(removeButton())
  await waitFor(() => expect(calls('DELETE').map(([u]) => u)).toContain('/api/watchlists/wl1/items/i1'))
  const undo = await screen.findByTestId('wl-swipe-undo')
  expect(undo.textContent).toMatch(/Removed AAPL/)
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(calls('POST').some(([u, init]) => u === '/api/watchlists/wl1/items' && JSON.parse(init.body).sym === 'AAPL')).toBe(true))
})

test('an open row closes on the next press anywhere else, and a press on the row itself is spent (it selects nothing)', () => {
  renderOwned()
  const row = () => document.querySelector('[data-watch-sym="AAPL"]')
  drag(symCell('AAPL'), 200, 20, 110, 22)
  expect(removeButton()).not.toBeNull()
  fireEvent.pointerDown(symCell('AAPL'), { pointerType: 'touch', clientX: 100, clientY: 20, button: 0 })
  fireEvent.pointerUp(symCell('AAPL'), { pointerType: 'touch', clientX: 100, clientY: 20 })
  fireEvent.click(symCell('AAPL'))
  expect(removeButton()).toBeNull()
  expect(row().className).not.toMatch(/listRowSelected/)
  expect(calls('DELETE')).toHaveLength(0)
  drag(symCell('AAPL'), 200, 20, 110, 22)
  fireEvent.pointerDown(document.body, { pointerType: 'touch' })
  expect(removeButton()).toBeNull()
})

test('a long FULL swipe left removes at once, and still offers Undo', async () => {
  renderOwned()
  drag(symCell('AAPL'), 230, 20, 50, 22)
  await waitFor(() => expect(calls('DELETE').map(([u]) => u)).toContain('/api/watchlists/wl1/items/i1'))
  expect(await screen.findByTestId('wl-swipe-undo')).toBeInTheDocument()
})

test('the hint names what the release will do', () => {
  renderOwned()
  const cell = symCell('AAPL')
  fireEvent.pointerDown(cell, { pointerType: 'touch', clientX: 200, clientY: 20, button: 0 })
  fireEvent.pointerMove(cell, { pointerType: 'touch', clientX: 110, clientY: 21 })
  expect(document.querySelector('[data-watch-sym="AAPL"]').dataset.swipe).toBe('left')
  expect(document.querySelector('[class*="swipeHint"]').textContent).toBe('Remove')
  fireEvent.pointerCancel(cell, { pointerType: 'touch' })
  fireEvent.pointerDown(cell, { pointerType: 'touch', clientX: 60, clientY: 20, button: 0 })
  fireEvent.pointerMove(cell, { pointerType: 'touch', clientX: 140, clientY: 21 })
  expect(document.querySelector('[class*="swipeHint"]').textContent).toBe('Flag')
  fireEvent.pointerMove(cell, { pointerType: 'touch', clientX: 230, clientY: 21 })
  expect(document.querySelector('[class*="swipeHint"]').textContent).toBe('Set alert')
  fireEvent.pointerCancel(cell, { pointerType: 'touch' })
})

// Top-tier audit round 2 (Lane E): "Removed AAPL · Undo" only once the server has removed it. A refused or failed
// remove says so in the app toast, and the row's Undo never offers to put back something that was never taken out.
test('Remove on a remove the server refuses: no "Removed" toast, the app toast says it failed', async () => {
  const { subscribeAppToast, dismissAppToast } = await import('../lib/appToast')
  let toast = null
  const off = subscribeAppToast((t) => { toast = t })
  fetchMock.mockImplementation((u, init) => Promise.resolve(
    (init?.method === 'DELETE') ? { ok: false, status: 500, json: () => Promise.resolve({}) }
      : { ok: true, status: 200, json: () => Promise.resolve({}) }))
  try {
    renderOwned()
    drag(symCell('AAPL'), 200, 20, 110, 22)
    fireEvent.click(removeButton())
    await waitFor(() => expect(toast?.message).toMatch(/Couldn't remove AAPL/))
    expect(screen.queryByTestId('wl-swipe-undo')).toBeNull()
  } finally { off(); dismissAppToast() }
})

test('a failed read of the lists says so with Retry, never "Loading…" for ever', () => {
  hoisted.mineError = true
  renderOwned()
  expect(screen.getByText("Your lists didn't load.")).toBeInTheDocument()
  expect(screen.queryByText('Loading…')).toBeNull()
  mutateMine.mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(mutateMine).toHaveBeenCalled()
})

test('swipe RIGHT flags the symbol; a LONG swipe right opens its price alert instead', async () => {
  renderOwned()
  drag(symCell('AAPL'), 60, 20, 160, 22)
  expect(toggleFlag).toHaveBeenCalledWith('AAPL')
  expect(calls('DELETE')).toHaveLength(0)
  toggleFlag.mockClear()
  drag(symCell('AAPL'), 50, 20, 230, 22)
  expect(toggleFlag).not.toHaveBeenCalled()
  expect(await screen.findByText(/Alert for AAPL/)).toBeInTheDocument()
})

// QA pass 3 follow-up (O4): the long-swipe alert starts at the row's last price (was an empty "$0.00"), and Escape
// closes it.
test('a long swipe opens the alert at the last price; Escape closes it', async () => {
  renderOwned()
  drag(symCell('AAPL'), 50, 20, 230, 22)
  expect(await screen.findByText(/Alert for AAPL/)).toBeInTheDocument()
  expect(screen.getByRole('spinbutton', { name: 'Alert price' })).toHaveValue(101.5)
  fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Alert price' }), { key: 'Escape' })
  expect(screen.queryByText(/Alert for AAPL/)).toBeNull()
})

test('a mostly VERTICAL drag (a scroll) and a press from the iOS back-swipe edge do nothing', () => {
  renderOwned()
  drag(symCell('AAPL'), 100, 20, 160, 140)
  drag(symCell('AAPL'), 8, 20, 160, 22)
  expect(toggleFlag).not.toHaveBeenCalled()
  expect(calls('DELETE')).toHaveLength(0)
  expect(screen.queryByTestId('wl-swipe-undo')).toBeNull()
})

test('a finger TAP on the % Chg cell cycles %, $ change, price', () => {
  renderOwned()
  const cell = () => document.querySelector('[data-watch-sym="AAPL"] [data-chg-cycle]')
  expect(cell()).not.toBeNull()
  const before = cell().textContent
  expect(before).toMatch(/%$/)
  const tap = () => { fireEvent.pointerDown(cell(), { pointerType: 'touch' }); fireEvent.click(cell()) }
  tap()
  expect(cell().textContent).not.toMatch(/%$/)
  expect(cell().textContent).toMatch(/^[+-]/)
  tap()
  expect(cell().textContent).toBe('101.50')
  tap()
  expect(cell().textContent).toBe(before)
})

test('a swipe never also selects the row (its release click is swallowed); a plain tap still does', () => {
  renderOwned()
  const row = () => document.querySelector('[data-watch-sym="AAPL"]')
  drag(symCell('AAPL'), 60, 20, 160, 22)
  expect(row().className).not.toMatch(/listRowSelected/)
  fireEvent.pointerDown(symCell('AAPL'), { pointerType: 'touch', clientX: 100, clientY: 20, button: 0 })
  fireEvent.pointerUp(symCell('AAPL'), { pointerType: 'touch', clientX: 100, clientY: 20 })
  fireEvent.click(symCell('AAPL'))
  expect(row().className).toMatch(/listRowSelected/)
})
