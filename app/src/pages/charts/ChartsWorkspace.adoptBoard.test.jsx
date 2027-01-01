// review-6504 #10 / review-6508 through the REAL workspace: a board replaced in another window is ADOPTED on screen.
// Same mock shape as VersionHistory.workspace.test.jsx (heavy children stubbed, prefs hook controlled); the event
// module (lib/workspaceConflict) is real.
import { render, screen, act } from '@testing-library/react'
import { Activity, StrictMode, useEffect, useRef } from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const board = vi.hoisted(() => ({ ws: null }))      // what a widget of the board gets from it
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  return {
    default: function Widget({ widget, onMaximize }) {
      board.ws = useWorkspace()
      return <div data-testid={`body-${widget.type}`} onClick={onMaximize}>{widget.type}</div>
    },
  }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: ({ mc }) => <div data-testid="multichart-grid" onClick={() => mc.setMaxId((id) => (id ? null : 'g1'))}>GRID</div> }))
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
  // a log of what the hook is told, in order: ['seed', holder, values] | ['release', holder]
  function seedLog() {
    const log = []
    setBoardSeedHandlers({ seeded: (h, v) => log.push(['seed', h, v]), released: (h) => log.push(['release', h]) })
    return log
  }
  const heldAfter = (log, h) => {
    let held = false
    for (const [what, who] of log) if (who === h) held = what === 'seed'
    return held
  }
  const releasedOnce = (log, h) => log.filter(([w, who]) => w === 'release' && who === h).length
  // the release waits one task after the cleanup (the unmount flush is queued first)
  const tick = () => act(async () => { await new Promise((r) => { setTimeout(r, 5) }) })
  // The host as ChartsDeskHost is: it tells the workspace 'hidden' in ITS render, before the commit whose <Activity> hide
  // tears the workspace's effects down; its unmount while the workspace is hidden calls `dispose`; `drop()` (the age-out)
  // calls `dispose`, forgets it, and unmounts the workspace. `withDispose: false` models a path that never calls it.
  function makeHost({ withDispose = true } = {}) {
    const api = {}
    function Host({ hidden, kept = true }) {
      const disposeRef = useRef(null)
      const last = useRef(false)
      const hiddenRef = useRef(hidden)
      hiddenRef.current = hidden
      useEffect(() => () => { if (withDispose && hiddenRef.current) disposeRef.current?.() }, [])
      if (hidden !== last.current) { last.current = hidden; disposeRef.current?.setRouteHidden?.(hidden) }
      api.drop = () => { if (withDispose) disposeRef.current?.(); disposeRef.current = null }
      if (!kept) return null
      return <Activity mode={hidden ? 'hidden' : 'visible'}><ChartsWorkspace routeHidden={hidden} disposeRef={disposeRef} /></Activity>
    }
    api.ui = (hidden, kept = true) => <MemoryRouter><Host hidden={hidden} kept={kept} /></MemoryRouter>
    return api
  }

  test('mount: the layout, its origin and the linked symbols, with the values the board was built from; unmount: released', async () => {
    const log = seedLog()
    try {
      const PTR = JSON.stringify({ id: 7, name: 'Mine', scope: 'user' })
      const GROUPS = JSON.stringify({ A: 'AAPL', B: null, C: null, D: null })
      mockPrefs = { charts_workspace_layout: CHART_BOARD, charts_active_template: PTR, charts_workspace_groups: GROUPS }
      const { unmount } = renderWS()
      expect(screen.getByTestId('body-chart')).toBeInTheDocument()
      const seeds = log.filter(([w]) => w === 'seed')
      expect(Object.assign({}, ...seeds.map(([, , v]) => v))).toEqual({ charts_workspace_layout: CHART_BOARD, charts_active_template: PTR, charts_workspace_groups: GROUPS })
      const holder = seeds[0][1]
      expect(seeds.every(([, h]) => h === holder)).toBe(true)    // one board, one holder
      expect(holder.isAlive()).toBe(true)
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
      expect(holder.isAlive()).toBe(false)                       // its root element left the document
    } finally { setBoardSeedHandlers(null) }
  })

  // (2027-01-01) before a page reloads itself it asks the board: would the stored one come back as it is on the screen? (lib/quietReload.js)
  test('it says whether the stored board would come back as it is on the screen, in the workspace and in the grid', async () => {
    const log = seedLog(), view = 'uct.charts.lastMode.1.desktop'
    const grid = (sym) => JSON.stringify({ mode: 'grid', layout: '1x1', cells: [{ id: 'g1', sym, tf: '5' }] })
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD, charts_workspace_groups: '{"A":"AAPL"}', multichart_state: grid('TSLA') }
      const mine = mockPrefs, saved = (k) => mockPrefs[k]
      const says = (other) => log.findLast(([w]) => w === 'seed')[1].asShown({ ...mine, ...other }, saved)
      const first = renderWS()
      expect([says({}), says({ charts_workspace_groups: '{"A":"AMD"}' }), says({ multichart_state: grid('NVDA') })]).toEqual([true, false, true])
      mockPrefs = { ...mine, charts_workspace_groups: '{"A":"AMD"}' }        // a popup on another page saved its ticker; the open board keeps the one it shows
      first.rerender(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
      await flush()
      expect([says({}), says({ charts_workspace_groups: '{"A":"AMD"}' })]).toEqual([true, false])
      act(() => board.ws.setGroupSym('A', 'NVDA'))                           // the member picks another ticker: what counts is the one on the screen
      await flush()
      expect([says({}), says({ charts_workspace_groups: '{"A":"NVDA"}' })]).toEqual([false, true])
      first.unmount()
      mockPrefs = mine; sessionStorage.setItem(view, 'grid')
      renderWS()
      expect([says({}), says({ charts_workspace_groups: '{"A":"AMD"}' }), says({ multichart_state: grid('NVDA') })]).toEqual([true, true, false])
    } finally { sessionStorage.removeItem(view); setBoardSeedHandlers(null) }
  })

  // what the board shows and keeps nowhere: the reload would lose it, so the board gives no answer, and the page stays (lib/quietReload.js `boardInFront`)
  test('it answers for itself only in front, and only while all it shows is stored', async () => {
    const log = seedLog(), view = 'uct.charts.lastMode.1.desktop'
    const answers = () => typeof log.findLast(([w]) => w === 'seed')[1].asShown === 'function'
    const press = async (id) => { screen.getByTestId(id).click(); await flush() }
    const page = (props) => <MemoryRouter><ChartsWorkspace {...props} /></MemoryRouter>
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD, charts_workspace_groups: '{"A":"AAPL"}' }
      let shown = render(page())
      expect(answers()).toBe(true)
      await press('body-chart')                                              // one chart fills the board
      expect(answers(), 'maximized').toBe(false)
      await press('body-chart')
      expect(answers(), 'the whole board again').toBe(true)
      shown.rerender(page({ routeLayer: true, routeHidden: true }))          // another page is in front, this board stays mounted behind it
      expect(answers(), 'behind another page').toBe(false)
      shown.rerender(page({ routeLayer: true }))
      expect(answers(), 'in front again').toBe(true)
      shown.rerender(page({ hidden: true }))                                 // kept behind another page for its popped-out board
      expect(answers(), 'kept for a pop-out').toBe(false)
      shown.unmount()
      const host = makeHost()                                                // the other way to keep it: its effects are torn down
      shown = render(host.ui(false))
      expect(answers()).toBe(true)
      shown.rerender(host.ui(true))
      expect(answers(), 'put aside').toBe(false)
      shown.rerender(host.ui(false))
      expect(answers(), 'back').toBe(true)
      shown.unmount()
      sessionStorage.setItem(view, 'grid')
      shown = render(page())
      expect(answers()).toBe(true)
      await press('multichart-grid')
      expect(answers(), 'one cell of the grid maximized').toBe(false)
      shown.unmount()
      mockPrefs = { ...mockPrefs, multichart_state: JSON.stringify({ mode: 'grid', layout: '1x1', cells: [{ id: 'g1', sym: 'TSLA', tf: '5' }], page: { src: { kind: 'theme', id: 't1', name: 'Chips' }, at: 1 } }) }
      shown = render(page())
      expect(answers(), 'the grid flips through a list').toBe(false)
      shown.unmount()
      sessionStorage.removeItem(view)
      shown = render(page())
      expect(answers(), 'the same grid, behind the workspace').toBe(true)
      shown.unmount()
      mqMatches = true                                                       // the phone: which of its pages is open is kept nowhere
      shown = render(page())
      expect(answers(), 'the phone').toBe(false)
    } finally { sessionStorage.removeItem(view); setBoardSeedHandlers(null) }
  })

  test('(review-6531 F3) under StrictMode (mount, unmount, mount) the living board is never released; its real unmount is', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const { unmount } = render(<StrictMode><MemoryRouter><ChartsWorkspace /></MemoryRouter></StrictMode>)
      await tick()
      const holder = log.find(([w]) => w === 'seed')[1]
      expect(releasedOnce(log, holder)).toBe(0)
      expect(heldAfter(log, holder)).toBe(true)
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 F3) the phone layout (no board root element) under StrictMode: still held after the simulated unmount', async () => {
    const log = seedLog()
    try {
      mqMatches = true
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const { unmount } = render(<StrictMode><MemoryRouter><ChartsWorkspace /></MemoryRouter></StrictMode>)
      await tick()
      const holder = log.find(([w]) => w === 'seed')[1]
      expect(heldAfter(log, holder)).toBe(true)
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 F2) the <Activity> route keep: hiding the board keeps the hold; reveal keeps it; the real unmount releases', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const host = makeHost()
      const { rerender, unmount } = render(host.ui(false))
      const holder = log.find(([w]) => w === 'seed')[1]
      act(() => { rerender(host.ui(true)) })                     // hidden: every effect torn down
      await tick()
      expect(releasedOnce(log, holder)).toBe(0)
      expect(holder.isAlive()).toBe(true)                        // hidden, not gone
      act(() => { rerender(host.ui(false)) })                    // revealed
      await tick()
      expect(heldAfter(log, holder)).toBe(true)
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 F2) the phone layout (no board root element) under the <Activity> route keep: a hide keeps the hold', async () => {
    const log = seedLog()
    try {
      mqMatches = true
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const host = makeHost()
      const { rerender, unmount } = render(host.ui(false))
      const holder = log.find(([w]) => w === 'seed')[1]
      act(() => { rerender(host.ui(true)) })
      await tick()
      expect(releasedOnce(log, holder)).toBe(0)
      act(() => { rerender(host.ui(false)) })
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 R2-1) unmounted WHILE hidden (sign-out, the host going): dispose releases it', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const host = makeHost()
      const { rerender, unmount } = render(host.ui(false))
      const holder = log.find(([w]) => w === 'seed')[1]
      act(() => { rerender(host.ui(true)) })
      await tick()
      expect(releasedOnce(log, holder)).toBe(0)
      unmount()
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
      expect(heldAfter(log, holder)).toBe(false)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 R2-1) the route keep ages the hidden board out (drop: dispose, forget, unmount): released', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const host = makeHost()
      const { rerender } = render(host.ui(false))
      const holder = log.find(([w]) => w === 'seed')[1]
      act(() => { rerender(host.ui(true)) })
      await tick()
      act(() => { host.drop() })
      act(() => { rerender(host.ui(false, false)) })             // setKept(false): the workspace unmounts
      await tick()
      expect(releasedOnce(log, holder)).toBe(1)
      expect(holder.isAlive()).toBe(false)
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 R2-1) belt and braces: a board gone by a path that never calls dispose reads as not alive', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      const host = makeHost({ withDispose: false })
      const { rerender, unmount } = render(host.ui(false))
      const holder = log.find(([w]) => w === 'seed')[1]
      act(() => { rerender(host.ui(true)) })
      await tick()
      expect(holder.isAlive()).toBe(true)
      unmount()
      await tick()
      expect(holder.isAlive()).toBe(false)                       // usePreferences drops this holder when it next looks
    } finally { setBoardSeedHandlers(null) }
  })

  test('(review-6531 F1) an adopt re-seed says exactly what it drew: the layout and pointer, and the groups when the answer has them', async () => {
    const log = seedLog()
    try {
      mockPrefs = { charts_workspace_layout: CHART_BOARD }
      renderWS()
      const PTR = JSON.stringify({ id: 9, name: 'Theirs', scope: 'user' })
      act(() => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', phase: 'pending' }) })
      log.length = 0
      act(() => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', phase: 'loaded', fresh: { charts_workspace_layout: SCANNER_BOARD, charts_active_template: PTR } }) })
      const drawn = Object.assign({}, ...log.filter(([w]) => w === 'seed').map(([, , v]) => v))
      expect(drawn).toEqual({ charts_workspace_layout: SCANNER_BOARD, charts_active_template: PTR })   // no groups in the answer: none named
      log.length = 0
      const G = JSON.stringify({ A: 'NVDA' })
      act(() => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', phase: 'pending' }) })
      act(() => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', phase: 'loaded', fresh: { charts_workspace_layout: CHART_BOARD, charts_workspace_groups: G } }) })
      const drawn2 = Object.assign({}, ...log.filter(([w]) => w === 'seed').map(([, , v]) => v))
      expect(drawn2.charts_workspace_groups).toBe(G)
      expect(drawn2.charts_workspace_layout).toBe(CHART_BOARD)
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
