// ⚡ (2026-11-30, the 40 ms scoreboard 46516651324: a return to /charts 0.8-1.3 s, its first frame +635..+895 ms behind one
// <Activity> reveal) THE LAYER ROUTE KEEP (ChartsDeskHost `routeLayer`, ChartsWorkspace `routeLayer`): hidden behind another
// page, the workspace stays mounted and CONNECTED, its board paused through its handle; the return is a flip.
//   RL1 (red first) the hide and the return re-run no effect of the board (connects unchanged) and mount nothing; the
//       board's handle says 'hidden' while away and 'visible' from the return's own commit
//   RL2 nothing of the WORKSPACE's own runs while away: no timer or idle callback is left pending, none fires, no fetch,
//       no animation frame, over two minutes of the page away. ⛔ Not a claim about the board's data: a kept board stays
//       CURRENT (the lead's ruling for #3513): its bar store keys keep their tail polls and stream at their normal low
//       priority while away, so the return's first frame shows current bars; its widgets' own polls, loops and paint
//       pause through the board handle (measured in a real browser: rig pageswitch-away)
//   RL3 the URL door is read again on the return (a /charts?symbol= link followed from another page)
//   RL4 the Ctrl+Alt+J hint and the compare door answer nothing while away
import { render, act, cleanup } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { getAlertSpotlight, setAlertSpotlight } from '../../lib/alertSpotlight'

// every WidgetHost INSTANCE: a state initialiser runs once per mount, and not again at an <Activity> show
const hosts = vi.hoisted(() => ({ created: {}, renders: [], disposed: {}, cleanupState: {}, connects: {}, vis: {} }))
vi.mock('./WidgetHost', async () => {
  const { useState, useContext, useEffect } = await import('react')
  const { BoardVisibilityContext } = await import('../../components/chart/boardVisibility')
  return {
    default: ({ widget, mounted }) => {
      const vis = useContext(BoardVisibilityContext)
      hosts.vis[widget.id] = vis
      useState(() => {
        hosts.created[widget.id] = (hosts.created[widget.id] || 0) + 1
        // like a kept chart: its teardown waits on the board's handle
        vis?.onDispose?.(() => { hosts.disposed[widget.id] = (hosts.disposed[widget.id] || 0) + 1 })
        return 0
      })
      // what the board's handle says when this widget's effects are torn down (a chart keeps its instance on 'hidden')
      useEffect(() => { hosts.connects[widget.id] = (hosts.connects[widget.id] || 0) + 1; return () => { hosts.cleanupState[widget.id] = vis ? vis.state : null } }, [vis, widget.id])
      hosts.renders.push({ id: widget.id, mounted: mounted !== false })
      return <div data-testid={`host-${widget.id}`}>{widget.id}</div>
    },
  }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
// the grid (its node carries `react-grid-layout`, as the real one's does): every COMMIT records the node's classes and the
// layout it was given; a button stands in for a member's drag
const gridCommits = []
vi.mock('react-grid-layout', async () => {
  const { useLayoutEffect, useRef } = await import('react')
  return {
    Responsive: ({ children, onLayoutChange, className, layouts }) => {
      const ref = useRef(null)
      const lg = (layouts && layouts.lg) || []
      useLayoutEffect(() => { gridCommits.push({ classes: String(ref.current?.className || ''), lg, el: ref.current }) })
      return (
        <div ref={ref} data-testid="rgl-responsive" className={`react-grid-layout ${className || ''}`}>
          <button data-testid="rgl-drag" onClick={() => onLayoutChange && onLayoutChange([{ i: 'watchlist-1', x: 10, y: 2, w: 6, h: 8 }])}>drag</button>
          {children}
        </div>
      )
    },
    WidthProvider: (C) => C,
  }
})
vi.mock('../journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const prefStore = (() => {
  let prefs = {}
  const subs = new Set()
  return {
    get: () => prefs,
    set: (p) => { prefs = p; subs.forEach(f => f()) },
    write: (k, v) => { prefs = { ...prefs, [k]: v }; subs.forEach(f => f()) },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
})()
const setPref = vi.fn((k, v) => { prefStore.write(k, v); return Promise.resolve(true) })
vi.mock('../../hooks/usePreferences', () => ({
  default: function usePreferences() { return { prefs: useSyncExternalStore(prefStore.subscribe, prefStore.get), setPref, loading: false } },
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const value = { user: { id: 1, role: 'admin', plan: 'pro' }, addressSpaceEnabled: false }
  return { AuthContext: createContext(value), useAuth: () => value }
})


let MAIN_LAYOUT = null
const mainLayout = (x = 0) => ({ widgets: [{ id: 'watchlist-1', type: 'watchlist', color: 'A', x, y: 0, w: 6, h: 8, opts: {} }], cols: 24 })
const MAIN = { id: 1, name: 'Main Trading', scope: 'user', groups: null, get layout() { return MAIN_LAYOUT } }
const TWO = { id: 2, name: 'Two Charts', scope: 'user', groups: null, layout: { widgets: [
  { id: 'chart-1', type: 'chart', color: 'A', x: 0, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
  { id: 'chart-2', type: 'chart', color: 'B', x: 8, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
], cols: 24 } }
const INTRA = { id: 3, name: 'Intraday Pair', scope: 'user', groups: null, layout: { widgets: [
  { id: 'chart-5a', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: '5' } },
], cols: 24 } }
const DUP = { id: 4, name: 'Dup Board', scope: 'user', groups: null, layout: { widgets: [
  { id: 'watchlist-1', type: 'watchlist', color: 'A', x: 12, y: 0, w: 6, h: 8, opts: {} },
], cols: 24 } }
const QUAD = { id: 5, name: 'Quad Board', scope: 'user', groups: null, layout: { widgets: ['q1', 'q2', 'q3', 'q4'].map((id, i) => (
  { id, type: 'watchlist', color: 'A', x: i * 6, y: 0, w: 6, h: 8, opts: {} })), cols: 24 } }
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [MAIN, TWO, INTRA, DUP, QUAD], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'

beforeEach(() => {
  hosts.cleanupState = {}
  hosts.created = {}
  hosts.renders = []
  hosts.disposed = {}
  gridCommits.length = 0
  MAIN_LAYOUT = mainLayout(0)
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/watchlists')) return json([])
    if (String(url).startsWith('/api/auth/preferences')) return new Response('', { status: 503 })
    return json({})
  })
})
afterEach(() => { cleanup(); delete globalThis.fetch })

function mount({ keepAlive = true } = {}) {
  // '0' pinned for the OFF case: the default may be on (boardKeepAlive.js; the '2' lane runs the suite that way)
  localStorage.setItem('uct.boardKeepAlive', keepAlive ? '1' : '0')
  prefStore.set({
    charts_workspace_layout: JSON.stringify(MAIN.layout),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
    charts_workspace_groups: JSON.stringify({ A: 'AAPL', B: 'MSFT', C: null, D: null }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const dockButton = (name) => [...document.querySelectorAll('[role="toolbar"][aria-label="Saved layouts"] button')].find(b => b.textContent.trim() === name) || null
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const go = async (name) => { await act(async () => { dockButton(name).click() }); await settle() }
// shown: no ancestor hidden by <Activity> (it sets display: none on the board's slot)
const shown = (el) => { for (let n = el; n; n = n.parentElement) if (n.style && n.style.display === 'none') return false; return true }
const host = (id) => document.querySelector(`[data-testid="host-${id}"]`)

async function layerKept({ layout = MAIN.layout, groups = { A: 'AAPL', B: 'MSFT', C: null, D: null } } = {}) {
  localStorage.setItem('uct.boardKeepAlive', '2')
  hosts.connects = {}
  hosts.vis = {}
  prefStore.set({
    charts_workspace_layout: JSON.stringify(layout),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
    charts_workspace_groups: JSON.stringify(groups),
  })
  const disposeRef = { current: null }
  // the host writes the route state in its own render (ChartsDeskHost); the layer route keep has no <Activity>
  const ui = (h) => <MemoryRouter><ChartsWorkspace routeHidden={h} routeLayer disposeRef={disposeRef} /></MemoryRouter>
  const view = render(ui(false))
  await settle()
  const hide = async (h) => { disposeRef.current?.setRouteHidden?.(h); view.rerender(ui(h)); await settle() }
  return { view, ui, disposeRef, hide }
}

test('RL1 (red first) the hide and the return re-run no effect and mount nothing; the handle follows the route', async () => {
  const { hide } = await layerKept()
  expect(host('watchlist-1'), 'NON-VACUITY').not.toBeNull()
  const connects = hosts.connects['watchlist-1']
  const vis = hosts.vis['watchlist-1']
  expect(vis?.layer, 'NON-VACUITY: a layer handle').toBe(true)
  expect(vis.state).toBe('visible')
  await hide(true)
  expect(hosts.created['watchlist-1'], 'the hide remounted the board').toBe(1)
  expect(hosts.connects['watchlist-1'], 'the hide tore the board\'s effects down').toBe(connects)
  expect(vis.state, 'the board is not paused while away').toBe('hidden')
  expect(vis.away, 'the board handle does not say the workspace is away (its shadows would be dropped)').toBe(true)
  await hide(false)
  expect(hosts.created['watchlist-1'], 'the return mounted the board again').toBe(1)
  expect(hosts.connects['watchlist-1'], 'the return re-ran the board\'s effects').toBe(connects)
  expect(vis.state).toBe('visible')
  expect(shown(host('watchlist-1'))).toBe(true)
  expect(vis.away).toBe(false)
})

test('RL2 nothing of the workspace runs while it is away: no timer, idle callback, frame or fetch', async () => {
  // every timer, idle callback and frame from the mount on is the fake clock's (it follows real time, so the mount settles)
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback'] })
  vi.spyOn(Math, 'random').mockReturnValue(0)   // the pre-mount's first jitter: none
  // what is pending, named by its callback (a failure says WHICH timer outlived the hide)
  const pendingNow = () => Object.values(globalThis.setTimeout.clock?.timers || {}).map((t) => `${t.delay} ms: ${String(t.func).slice(0, 160)}`)
  try {
    const { view, ui, disposeRef } = await layerKept()
    expect(host('watchlist-1'), 'NON-VACUITY').not.toBeNull()
    // the mount's own one-shot work settles (its switch mark, the stagger's release), as it does before a member leaves
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    // the control: shown, the workspace keeps work scheduled (the board pre-mount's quiet watch)
    const shownPending = vi.getTimerCount()
    await act(async () => { disposeRef.current.setRouteHidden(true); view.rerender(ui(true)) })
    // the hide's own commit settles (its one-shot cleanups): counting starts after it
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    const fetches = globalThis.fetch.mock.calls.length
    expect(pendingNow(), 'timers or idle callbacks left pending by the workspace while it is away').toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(pendingNow(), 'timers scheduled while away').toEqual([])
    expect(globalThis.fetch.mock.calls.length - fetches, 'fetches while away').toBe(0)
    expect(shownPending, 'NON-VACUITY: the rail counts what the shown workspace schedules').toBeGreaterThan(0)
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

test('RL3 a link followed from another page is read on the return (the URL door), never while away', async () => {
  const { hide } = await layerKept()
  expect(host('watchlist-1'), 'NON-VACUITY').not.toBeNull()
  await hide(true)
  window.history.replaceState(window.history.state, '', '/charts?sym=NVDA')
  await settle()
  expect(window.location.search, 'the door acted while the workspace was away').toContain('sym=NVDA')
  await hide(false)
  expect(window.location.search, 'the return did not read the link').not.toContain('sym=NVDA')
  window.history.replaceState(window.history.state, '', '/')
})

test('RL4 a bare Ctrl+Alt+J typed on another page answers nothing from the hidden workspace', async () => {
  const { hide } = await layerKept()
  const press = () => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, altKey: true, bubbles: true })) })
  // the control: shown, the press with no hovered chart says so
  press()
  await settle()
  expect(document.body.textContent, 'NON-VACUITY: the shown workspace answers the press').toContain('Hover a chart first')
  await hide(true)
  await act(async () => { await new Promise((r) => setTimeout(r, 3500)) })   // the control's toast has gone
  const before = document.body.textContent.includes('Hover a chart first')
  press()
  await settle()
  expect(before, 'NON-VACUITY: the control toast went away').toBe(false)
  expect(document.body.textContent, 'the hidden workspace answered a key typed on another page').not.toContain('Hover a chart first')
}, 15000)

// ⛔ (2026-12-01, the owner-shaped scoreboard ACT-score-m9: both returns to /charts never "correct" in 10 s) THE RETURN PUTS
// THE WIDGETS' ATTRIBUTES BACK. The route hide takes `data-widget-id` / `data-widget-type` off the board in front (D7,
// onLayerHide: a lookup by them must find nothing of a hidden board), but the show set the handle 'visible' and never put
// them back, and the slot does not re-render on a route show: after any page round trip no widget of /charts carried them
// (agent/guide targets, MergedSeamOverlay, useWidgetMenuPlacement and every rig read find widgets by them).
test('RL5 (red first) the return puts the widgets\' data-widget-id back', async () => {
  const { hide } = await layerKept()
  const ids = () => [...document.querySelectorAll('[data-widget-id]')].map((e) => e.getAttribute('data-widget-id')).sort()
  const before = ids()
  expect(before.length, 'NON-VACUITY: the board in front carries them').toBeGreaterThan(0)
  await hide(true)
  expect(ids(), 'a hidden board kept its widget attributes').toEqual([])
  await hide(false)
  expect(ids(), 'the return left the widgets without their data-widget-id').toEqual(before)
})

// ⭐ X1 / owner decision D3 (2026-12-20): a price-alert notification opens `/charts?sym=SYM&alert=<id>`. The door applies
// the symbol, hands the alert to the spotlight (the line + the card) and strips the params; and a SECOND link followed
// while already on /charts (a bell row, a push tap: a router navigation, no remount) is read too.
test('RL6 X1 an alert link spotlights the alert, strips the params, and a link followed while ON /charts is read again', async () => {
  setAlertSpotlight(null)
  const navRef = { current: null }
  function Nav() { navRef.current = useNavigate(); return null }
  localStorage.setItem('uct.boardKeepAlive', '1')
  prefStore.set({
    charts_workspace_layout: JSON.stringify(MAIN.layout),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
    charts_workspace_groups: JSON.stringify({ A: 'AAPL', B: 'MSFT', C: null, D: null }),
  })
  window.history.replaceState(window.history.state, '', '/charts?sym=NVDA&alert=a1b2c3d4e5f6&keep=1')
  render(<MemoryRouter><Nav /><ChartsWorkspace /></MemoryRouter>)
  await settle()
  await settle()
  expect(getAlertSpotlight()?.id, 'the alert link did not reach the spotlight').toBe('a1b2c3d4e5f6')
  expect(getAlertSpotlight()?.sym).toBe('NVDA')
  expect(window.location.search, 'the instruction outlived its one use').toBe('?keep=1')
  expect(document.querySelector('[data-testid="alert-spotlight-card"]'), 'no alert card').not.toBeNull()

  // the bell row / push tap while already here: the URL changes and the router navigates, nothing remounts
  window.history.replaceState(window.history.state, '', '/charts?sym=AMD&alert=zz9')
  await act(async () => { navRef.current('/charts?sym=AMD&alert=zz9') })
  await settle()
  expect(getAlertSpotlight()?.id, 'a link followed while on /charts was not read').toBe('zz9')
  expect(window.location.search).toBe('')
  setAlertSpotlight(null)
  window.history.replaceState(window.history.state, '', '/')
})
