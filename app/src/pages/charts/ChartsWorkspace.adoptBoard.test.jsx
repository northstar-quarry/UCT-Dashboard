// review-6504 #10 / review-6508 through the REAL workspace: a board replaced in another window is ADOPTED on screen.
// Same mock shape as VersionHistory.workspace.test.jsx (heavy children stubbed, prefs hook controlled); the event
// module (lib/workspaceConflict) is real.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./WidgetHost', () => ({
  default: ({ widget }) => <div data-testid={`body-${widget.type}`}>{widget.type}</div>,
}))
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children, onLayoutChange }) => (
    <div data-testid="rgl-responsive">
      <button data-testid="rgl-fire-change" onClick={() => onLayoutChange && onLayoutChange([{ i: 'fake', x: 0, y: 0, w: 6, h: 6 }])}>fire</button>
      {children}
    </div>
  ),
  WidthProvider: (C) => C,
}))

const setPref = vi.fn()
let mockPrefs = {}
const refreshPreferences = vi.fn()
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref, loading: false }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
  refreshPreferences: (...a) => refreshPreferences(...a),
}))
let mqMatches = false
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => mqMatches }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({
    global: [], mine: [], isLoading: false,
    saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {},
  }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { emitWorkspaceAdopt, setBoardSeedHandlers } from '../../lib/workspaceConflict'

const CHART_BOARD = JSON.stringify({ widgets: [{ id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
const SCANNER_BOARD = JSON.stringify({ widgets: [{ id: 's1', type: 'scanner', color: 'C', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })

function renderWS() {
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
async function flush() {
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() })
}
const layoutWrites = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout')

beforeEach(() => {
  setPref.mockReset()
  refreshPreferences.mockReset()
  mockPrefs = {}
  mqMatches = false
})
afterEach(() => { vi.useRealTimers() })

// review-6522 R3-3 ("Q5"): the board tells the preferences hook which keys it seeded ONCE and holds its own copy of, so
// a refresh that does not re-seed it leaves their base alone; and that it no longer holds them once it is gone.
describe('the board holds the keys it seeded once', () => {
  test('mount: the layout, its origin and the linked symbols, with the values the board was built from; unmount: released', () => {
    const seeded = []
    const released = []
    setBoardSeedHandlers({ seeded: (h, v) => seeded.push([h, v]), released: (h) => released.push(h) })
    try {
      const PTR = JSON.stringify({ id: 7, name: 'Mine', scope: 'user' })
      const GROUPS = JSON.stringify({ A: 'AAPL', B: null, C: null, D: null })
      mockPrefs = { charts_workspace_layout: CHART_BOARD, charts_active_template: PTR, charts_workspace_groups: GROUPS }
      const { unmount } = renderWS()
      expect(screen.getByTestId('body-chart')).toBeInTheDocument()
      const all = Object.assign({}, ...seeded.map(([, v]) => v))
      expect(all).toEqual({ charts_workspace_layout: CHART_BOARD, charts_active_template: PTR, charts_workspace_groups: GROUPS })
      const holder = seeded[0][0]
      expect(seeded.every(([h]) => h === holder)).toBe(true)     // one board, one holder
      expect(released).toEqual([])
      unmount()
      expect(released).toEqual([holder])
    } finally { setBoardSeedHandlers(null) }
  })
})

// review-6504 #10 / review-6508: usePreferences refused to re-apply this window's pending save onto a board another
// window REPLACED (adoptReplacedBoard) and reports three phases: pending (held), loaded (the server copy), kept.
const KEY = 'charts_workspace_layout'
const pending = () => emitWorkspaceAdopt({ key: KEY, phase: 'pending' })
const loaded = (fresh) => emitWorkspaceAdopt({ key: KEY, phase: 'loaded', fresh })
const kept = (k) => emitWorkspaceAdopt({ key: KEY, phase: 'kept', kept: k })
const notice = () => screen.getByTestId('workspace-notice').textContent

describe('a board replaced in another window is adopted on screen', () => {
  test('pending: the member is told nothing here is saved until the board loads; loaded: re-seeded; kept: where the change went', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()
    let listeners
    await act(async () => { listeners = pending() })
    expect(listeners).toBe(1)                                     // the workspace listens (and only once)
    expect(notice()).toMatch(/changes made here are not saved until it has loaded/)
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()  // nothing re-seeded yet
    await act(async () => { loaded({ charts_workspace_layout: SCANNER_BOARD, charts_active_template: '{"id":2,"name":"L2"}' }) })
    await flush()
    expect(screen.getByTestId('body-scanner')).toBeInTheDocument()
    expect(screen.queryByTestId('body-chart')).toBeNull()
    expect(notice()).toBe('Your board was changed in another window or device, so this window now shows that board. Your last change here is being kept in Version History.')
    await act(async () => { kept(true) })
    expect(notice()).toBe('Your board was changed in another window or device, so this window now shows that board. Your last change here is kept in Version History.')
    expect(refreshPreferences).not.toHaveBeenCalled()             // the hook re-reads; the board only re-seeds
    expect(layoutWrites()).toEqual([])
  })

  test('a board that could not be kept says so, in words', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { pending(); kept(false) })
    await act(async () => { loaded({ charts_workspace_layout: SCANNER_BOARD }) })
    expect(notice()).toMatch(/could not be kept in Version History\.$/)
  })

  test('(R2-3) with several boards queued, one that could not be kept stays said, even when a later one is kept', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { pending(); loaded({ charts_workspace_layout: SCANNER_BOARD }) })
    await act(async () => { kept(false); kept(true) })
    expect(notice()).toMatch(/could not be kept in Version History\.$/)
  })

  test('a pending autosave of the old board is cancelled at "pending": it never fires', async () => {
    vi.useFakeTimers()
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    act(() => { screen.getByTestId('rgl-fire-change').click() })   // a change: its save is pending (500 ms)
    await act(async () => { pending() })
    act(() => { vi.advanceTimersByTime(5000) })
    expect(layoutWrites()).toEqual([])
  })

  test('(review-6508 #5) the server board\'s Watchlist columns come with it, as a restore puts them back', async () => {
    localStorage.setItem('uct.watchlist.cols', JSON.stringify({ order: ['old'] }))
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { pending(); loaded({ charts_workspace_layout: SCANNER_BOARD, watchlist_columns: JSON.stringify({ order: ['sym', 'chg'] }) }) })
    expect(JSON.parse(localStorage.getItem('uct.watchlist.cols'))).toEqual({ order: ['sym', 'chg'] })
    localStorage.removeItem('uct.watchlist.cols')
  })

  test('⛔ CONTROL: another key, or an event without the fresh copy, re-seeds nothing', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => {
      emitWorkspaceAdopt({ key: 'chart_settings', phase: 'loaded', fresh: { charts_workspace_layout: SCANNER_BOARD } })
      emitWorkspaceAdopt({ key: KEY, phase: 'loaded' })
    })
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()
  })

  test('⛔ CONTROL: unmounted, the workspace no longer listens', () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    const { unmount } = renderWS()
    unmount()
    expect(pending()).toBe(0)
  })
})
