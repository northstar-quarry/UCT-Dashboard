/* ⭐ (2026-11-27, the board keep-alive's LAYER mode; boardKeepAlive.js '2') A RETURN FLIPS A VISIBILITY, NOTHING ELSE.
 * The kept board is not in an <Activity>: it stays mounted AND laid out under the board in front (absolute, inset 0,
 * visibility hidden, inert), every effect of it alive, its work paused through its handle.
 *   LK1 (red first) MAIN -> TWO -> MAIN: the same instance, no effect cleaned up at the hide and none re-run at the show;
 *       the kept board is a hidden, inert layer (never display: none)
 *   LK2 (red first) the kept board's widgets read their board as hidden (useBoardHidden), the front board's as shown,
 *       and the show turns it back
 *   LK3 (red first) a group symbol switched on the board in front does not reach the kept board's linked widget; the
 *       show applies it
 *   LK4 (red first) the kept board's SWR polls are paused (its slot's SWRConfig), the front board's are not
 *   LK5 a third board disposes the kept one with a plain unmount (its effects' cleanups run)
 *   LK6 '1' is still the <Activity> mode (no layer slot)
 * Review of #2901:
 *   LK7 (red first, H2) a key both boards read: mutate() from the board in front fetches once and the front board shows
 *       it, though the kept board's hook was mounted first (a paused first hook swallowed it)
 *   LK8 (red first, M3 + D2) a board hidden 3 s: its show re-reads each POLLED key once (three hooks on one key make
 *       ONE request) and never a static key (no refresh interval); a quick back-and-forth re-reads nothing
 *   LK9 (red first, M4) a group TIMEFRAME changed on the board in front waits for the kept board's show, like a symbol
 *   LK10 (red first, H1) a layer hide leaves no chart or watchlist "active" (the key handlers follow those refs)
 *   LK11 (red first, M5) a menu the hidden board opened into document.body (a portal) is closed by the hide
 *   LK12 every way a kept layer board is dropped (a third board, grid mode, the desk hiding the workspace, ten hidden
 *        minutes, the workspace leaving) unmounts it with its handle disposed
 *   LK13 (red first; review of #2901, D3 + L3) a board kept 30 minutes without a show goes, page visible or not
 * Review of #2911:
 *   LK12 + (red first, F1) the Agent deleting the kept board's layout drops it (the menu's delete already did); the
 *        Agent deleting another layout leaves it kept
 *   LK14 (red first, F2) a layer switch to a board that is not kept marks the NEW grid (charts-switching: no item
 *        transition on its first layout passes), never the hidden one, and the mark clears; a return to a kept board
 *        marks nothing
 * Lane G (2026-11-28, plan PR 2.3):
 *   LK16 (red first) K = 2 (`uct.boardKeepAlive.k`): two boards are kept behind the one in front, and a return to
 *        either is the same instance; a board past the K-th drops the LEAST RECENTLY SHOWN one, never a newer one
 *   LK17 (red first) THE FLIP: a return to a kept board renders NEITHER board's grid (the shown one's kept element, the
 *        hidden one's last element), and the workspace attributes move to the board in front on the DOM
 *   LK18 (red first) the kept element's handlers are the slot's gate: a hidden board's grid writes nothing; the same
 *        board shown again writes through the workspace's CURRENT handlers
 * Board pre-mount (2026-11-28, boardPremount.js; real timers: the quiet spell is PREMOUNT_QUIET_MS):
 *   PM1 (red first) after a quiet spell the nearest dock boards are mounted hidden, one per spell, up to K; the first show
 *        of one is the same instance and renders neither grid
 *   PM3 (red first) a member's switch past K drops a PRE-MOUNTED board before the board the member just left
 *   PM4 (red first) a pre-mounted board's handle is kept-current (its feeds catch up while hidden: boardVisibility KC1, B5)
 *   PM5 the switch off ('0') and the server under pressure (a 429 just now) pre-mount nothing
 *   LK19 (board tabs, 2026-11-28) NO LEAK across many switches: K = 2, three rounds over four boards; after every
 *        switch exactly the front board and the K most recently shown boards are mounted (widget instances, board slots
 *        in the DOM), and every board dropped ran its teardowns
 * Review of #2923:
 *   LK15 (red first, F2-a) two layer switches to new boards in one frame, then back to the first: its grid carries no
 *        mark (the second switch's mark took it off), and after the frames no grid does
 */
import { render, act, cleanup, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

// every WidgetHost INSTANCE: its mount (a state initialiser), its effect runs and cleanups, and what each render read
const hosts = vi.hoisted(() => ({ created: {}, effects: {}, cleanups: {}, renders: [], ws: {}, swr: {}, vis: {}, swrKey: null, fetches: 0, menuFor: null, swrFor: {}, byKey: {}, grids: [], gridProps: {} }))
vi.mock('./WidgetHost', async () => {
  const { useState, useEffect, useContext } = await import('react')
  const { createPortal } = await import('react-dom')
  const { default: useSWR, useSWRConfig } = await import('swr')
  const { useBoardHidden, BoardVisibilityContext } = await import('../../components/chart/boardVisibility')
  const { useWorkspace } = await import('./WorkspaceContext')
  // a menu in document.body that closes on a press elsewhere, as the product's menus do
  function Menu({ id }) {
    const [open, setOpen] = useState(true)
    useEffect(() => {
      const close = () => setOpen(false)
      document.addEventListener('mousedown', close)
      return () => document.removeEventListener('mousedown', close)
    }, [])
    return open ? createPortal(<div data-testid={`menu-${id}`}>menu</div>, document.body) : null
  }
  return {
    default: ({ widget }) => {
      useState(() => { hosts.created[widget.id] = (hosts.created[widget.id] || 0) + 1; return 0 })
      useEffect(() => {
        hosts.effects[widget.id] = (hosts.effects[widget.id] || 0) + 1
        return () => { hosts.cleanups[widget.id] = (hosts.cleanups[widget.id] || 0) + 1 }
      }, [])
      const hidden = useBoardHidden()
      const ws = useWorkspace()
      const sym = ws.groupSyms?.[widget.color] ?? null
      const cfg = useSWRConfig()
      const { data } = useSWR(hosts.swrKey, async () => { hosts.fetches++; return hosts.fetches })
      // LK8: a widget's own reads (three hooks on one polled key, one static key)
      const own = hosts.swrFor[widget.id] || null
      const read = (k) => async () => { hosts.byKey[k] = (hosts.byKey[k] || 0) + 1; return hosts.byKey[k] }
      const polled = { refreshInterval: own?.interval || 0, dedupingInterval: 500 }
      useSWR(own ? own.key : null, read(own?.key), polled)
      useSWR(own ? own.key : null, read(own?.key), polled)
      useSWR(own ? own.key : null, read(own?.key), polled)
      useSWR(own ? own.staticKey : null, read(own?.staticKey), { dedupingInterval: 500 })
      hosts.ws[widget.id] = ws
      hosts.swr[widget.id] = cfg
      hosts.vis[widget.id] = useContext(BoardVisibilityContext)
      hosts.renders.push({ id: widget.id, hidden, sym, tf: ws.groupTfs?.[widget.color] ?? null, data })
      return <div data-testid={`host-${widget.id}`}>{widget.id}{hosts.menuFor === widget.id ? <Menu id={widget.id} /> : null}</div>
    },
  }
})
vi.mock('../../agent/agentApp', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useAgentPageHost: (...a) => { hosts.agentHost = a[1]; return actual.useAgentPageHost(...a) } }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
vi.mock('react-grid-layout', async () => ({
  // every grid render, by the widget ids it lays out (LK17), and each grid's latest handlers (LK18)
  Responsive: (props) => {
    const ids = (Array.isArray(props.children) ? props.children : [props.children]).filter(Boolean).map((c) => String(c.key)).sort().join(',')
    hosts.grids.push(ids)
    hosts.gridProps[ids] = props
    return <div data-testid="rgl-responsive" className={`react-grid-layout ${props.className || ''}`}>{props.children}</div>
  },
  WidthProvider: (C) => C,
}))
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
const cacheMerges = []
vi.mock('../../hooks/usePreferences', () => ({
  default: function usePreferences() { const prefs = useSyncExternalStore(prefStore.subscribe, prefStore.get); return { prefs, setPref, loading: !!prefs.__loading } },
  // (2026-11-28) the armed board write's cache doors (KD6): the cache is the prefs store
  mergeIntoPreferenceCache: (...a) => { cacheMerges.push(a[0]); prefStore.write(a[0], a[1]); return Promise.resolve() },
  settlePreferenceWrites: () => {},
  refreshPreferences: async () => prefStore.get(),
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

const MAIN = { id: 1, name: 'Main Trading', scope: 'user', groups: null, layout: { widgets: [
  { id: 'watchlist-1', type: 'watchlist', color: 'A', x: 0, y: 0, w: 6, h: 8, opts: {} },
], cols: 24 } }
const TWO = { id: 2, name: 'Two Charts', scope: 'user', groups: null, layout: { widgets: [
  { id: 'chart-1', type: 'chart', color: 'A', x: 0, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
  { id: 'chart-2', type: 'chart', color: 'B', x: 8, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
], cols: 24 } }
const INTRA = { id: 3, name: 'Intraday Pair', scope: 'user', groups: null, layout: { widgets: [
  { id: 'chart-5a', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: '5' } },
], cols: 24 } }
const FOUR = { id: 4, name: 'Fourth Board', scope: 'user', groups: null, layout: { widgets: [
  { id: 'chart-4a', type: 'chart', color: 'C', x: 0, y: 0, w: 12, h: 20, opts: { tf: '15' } },
], cols: 24 } }
// (review of #3055, F2) the pre-mount's first reads are a background `&warm=1` warm: recorded, answered per test
const warms = vi.hoisted(() => ({ calls: [], answer: (keys) => (keys || []).map(() => ({ gen: 1 })) }))
vi.mock('../../data/barStore/prefetch', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, prefetch: (keys, opts) => { warms.calls.push({ keys: [...(keys || [])], opts: { ...(opts || {}) } }); return Promise.resolve(warms.answer(keys, opts)) } }
})
// (review of #3128) the library can adopt a save made elsewhere: `lib.adopt(tpl)` replaces Main Trading and re-renders
const lib = vi.hoisted(() => {
  const subs = new Set()
  const L = { main: null, sub: (fn) => { subs.add(fn); return () => subs.delete(fn) }, get: () => L.main }
  L.adopt = (tpl) => { L.main = tpl; for (const fn of [...subs]) fn() }
  return L
})
vi.mock('../../hooks/useChartLayouts', async () => {
  const { useSyncExternalStore, useMemo } = await import('react')
  const NONE = []
  return {
    default: () => {
      const main = useSyncExternalStore(lib.sub, lib.get)
      // the library's lists are the SAME arrays until it answers again (as the real hook's are)
      const mine = useMemo(() => [main || MAIN, TWO, INTRA, FOUR], [main])
      return { global: NONE, mine, isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }
    },
  }
})

import ChartsWorkspace from './ChartsWorkspace'

let swrSeq = 0
beforeEach(() => {
  Object.assign(hosts, { created: {}, effects: {}, cleanups: {}, renders: [], ws: {}, swr: {}, vis: {}, swrKey: null, fetches: 0, menuFor: null, swrFor: {}, byKey: {}, grids: [], gridProps: {} })
  try { localStorage.clear(); sessionStorage.clear() } catch { /* */ }
  warms.calls.length = 0
  warms.answer = (keys) => (keys || []).map(() => ({ gen: 1 }))
  globalThis.fetch = vi.fn(async (url) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/watchlists')) return json([])
    if (String(url).startsWith('/api/auth/preferences')) return new Response('', { status: 503 })
    return json({})
  })
})
afterEach(() => { cleanup(); delete globalThis.fetch })

function mount(mode = '2', { premount = false } = {}) {
  localStorage.setItem('uct.boardKeepAlive', mode)
  // (board pre-mount) off unless a test asks: the LK rails count mounts a background pre-mount would add to
  if (!premount) localStorage.setItem('uct.boardPremount', '0')
  else vi.spyOn(Math, 'random').mockReturnValue(0)   // (F2) the first step's jitter: none in a rail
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
// (2026-11-28) the show's first paint: a kept show's preference writes wait for it
// KD rails hold the page's frames (`holdFrames()`): no frame runs until PAINT, on any machine's timing
const heldFrames = { on: false, q: [] }
const holdFrames = () => {
  heldFrames.on = true
  heldFrames.q.length = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => { heldFrames.q.push(fn); return heldFrames.q.length })
}
const PAINT = async () => {
  if (heldFrames.on) {
    await act(async () => { const q = heldFrames.q.splice(0); for (const fn of q) fn(performance.now()); await new Promise((r) => setTimeout(r, 0)) })
    return
  }
  await act(async () => { await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))) })
}
afterEach(() => { if (heldFrames.on) { heldFrames.on = false; heldFrames.q.length = 0; window.requestAnimationFrame.mockRestore?.() } })
const prefKeys = () => setPref.mock.calls.map(([k]) => k)
const activePin = () => [...document.querySelectorAll('button[data-layout-pin][aria-current="true"]')].map((b) => b.getAttribute('title') || b.textContent)
const host = (id) => document.querySelector(`[data-testid="host-${id}"]`)
const slotOf = (el) => el?.closest('[data-board-current], [inert]') || null
const displayNone = (el) => { for (let n = el; n; n = n.parentElement) if (n.style && n.style.display === 'none') return true; return false }
const lastRender = (id) => [...hosts.renders].reverse().find((r) => r.id === id)

test('LK1 (red first) a return is the same instance: no cleanup at the hide, no effect at the show; the kept board is a layer', async () => {
  mount()
  await settle()
  expect(hosts.effects['watchlist-1']).toBe(1)
  await go('Two Charts')
  expect(host('watchlist-1'), 'MAIN was unmounted when TWO came in front').toBeTruthy()
  expect(hosts.cleanups['watchlist-1'] || 0, 'the hide cleaned up the kept board\'s effects').toBe(0)
  expect(displayNone(host('watchlist-1')), 'the kept board was put in display: none').toBe(false)
  const slot = slotOf(host('watchlist-1'))
  expect(slot?.hasAttribute('inert'), 'the kept board is not inert').toBe(true)
  expect(slot?.getAttribute('aria-hidden')).toBe('true')
  expect(slot?.className || '').toMatch(/boardSlotLayer/)
  expect(slotOf(host('chart-1'))?.hasAttribute('inert')).toBe(false)
  await go('Main Trading')
  expect(hosts.created['watchlist-1'], 'the return mounted MAIN again').toBe(1)
  expect(hosts.effects['watchlist-1'], 'the show re-ran the kept board\'s effects').toBe(1)
  expect(hosts.cleanups['watchlist-1'] || 0).toBe(0)
  expect(slotOf(host('watchlist-1'))?.hasAttribute('inert')).toBe(false)
  expect(slotOf(host('chart-1'))?.hasAttribute('inert'), 'TWO, now kept, is not a layer').toBe(true)
})

test('LK2 (red first) the kept board reads itself hidden; the show turns it back', async () => {
  mount()
  await settle()
  expect(lastRender('watchlist-1').hidden).toBe(false)
  await go('Two Charts')
  expect(lastRender('watchlist-1').hidden, 'the kept board does not read itself hidden').toBe(true)
  expect(lastRender('chart-1').hidden).toBe(false)
  await go('Main Trading')
  expect(lastRender('watchlist-1').hidden).toBe(false)
  expect(lastRender('chart-1').hidden).toBe(true)
})

test('LK3 (red first) a group switch on the board in front waits for the show of the kept board', async () => {
  mount()
  await settle()
  expect(lastRender('watchlist-1').sym, 'NON-VACUITY: MAIN reads group A').toBe('AAPL')
  await go('Two Charts')
  await act(async () => { hosts.ws['chart-1'].setGroupSym('A', 'NVDA') })
  await settle()
  expect(lastRender('chart-1').sym, 'NON-VACUITY: the board in front switched').toBe('NVDA')
  expect(hosts.renders.filter((r) => r.id === 'watchlist-1' && r.sym === 'NVDA').length,
    'the kept board followed a switch made on the board in front').toBe(0)
  await go('Main Trading')
  expect(lastRender('watchlist-1').sym, 'the show did not apply the switch').toBe('NVDA')
})

test('LK4 (red first) the kept board\'s SWR polls are off (isVisible), the front board\'s are not', async () => {
  mount()
  await settle()
  await go('Two Charts')
  expect(hosts.swr['watchlist-1'].isVisible(), 'the kept board polls').toBe(false)
  expect(hosts.swr['chart-1'].isVisible()).toBe(true)
  expect(hosts.swr['watchlist-1'].isPaused(), 'H2: a paused hook swallows mutate() and retries for the board in front').toBe(false)
  await go('Main Trading')
  expect(hosts.swr['watchlist-1'].isVisible()).toBe(true)
  expect(hosts.swr['chart-1'].isVisible()).toBe(false)
})

test('LK5 a third board disposes the kept board with a plain unmount', async () => {
  mount()
  await settle()
  await go('Two Charts')
  await go('Intraday Pair')
  expect(host('watchlist-1'), 'MAIN still mounted behind two other boards').toBeNull()
  expect(hosts.cleanups['watchlist-1'], 'MAIN dropped without its cleanups').toBe(1)
  expect(hosts.cleanups['chart-1'] || 0, 'TWO (now kept) was cleaned up').toBe(0)
})

test('LK6 \'1\' is still the <Activity> mode', async () => {
  mount('1')
  await settle()
  await go('Two Charts')
  expect(displayNone(host('watchlist-1'))).toBe(true)
  expect(document.querySelector('[inert]')).toBeNull()
  expect(lastRender('watchlist-1').hidden).toBe(false)
})

test('LK7 (red first, H2) mutate() of a key both boards read fetches once and reaches the board in front', async () => {
  hosts.swrKey = `/api/shared-${++swrSeq}`
  mount()
  await settle()
  await go('Two Charts')              // the kept board's hook for the key was mounted first
  await settle()
  const before = hosts.fetches
  await act(async () => { await hosts.swr['chart-1'].mutate(hosts.swrKey) })
  await settle()
  expect(hosts.fetches - before, 'a mutate() from the board in front fetched nothing').toBe(1)
  const last = [...hosts.renders].reverse().find((r) => r.id === 'chart-1')
  expect(last.data, 'the board in front does not show the refetch').toBe(hosts.fetches)
})

test('LK8 (red first, M3 + D2) a show re-reads each polled key once, never a static one; a quick return nothing', async () => {
  const key = `/api/polled-${++swrSeq}`, staticKey = `/api/static-${swrSeq}`
  hosts.swrFor = { 'watchlist-1': { key, interval: 1000, staticKey } }
  const reads = () => ({ polled: hosts.byKey[key] || 0, fixed: hosts.byKey[staticKey] || 0 })
  mount()
  await settle()
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
  expect(reads().polled, 'NON-VACUITY: the three hooks read their key once at mount').toBe(1)
  await go('Two Charts')
  await go('Main Trading')            // back at once
  await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
  expect(reads(), 'a quick return re-read').toEqual({ polled: 1, fixed: 1 })
  await go('Two Charts')
  await act(async () => { await new Promise((r) => setTimeout(r, 3000)) })
  expect(reads(), 'a hidden board polled').toEqual({ polled: 1, fixed: 1 })
  await go('Main Trading')
  await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
  expect(reads().polled - 1, 'the show re-read the polled key once per HOOK, or not at all').toBe(1)
  expect(reads().fixed - 1, 'the show re-read a static key').toBe(0)
}, 15000)

test('LK9 (red first, M4) a group timeframe change waits for the kept board\'s show', async () => {
  mount()
  await settle()
  await go('Two Charts')
  const tfBefore = lastRender('watchlist-1').tf
  await act(async () => { hosts.ws['chart-1'].setGroupTf('A', '5') })
  // (2026-12-02) the groups' timeframes are a store whose readers are told after the paint (groupTfStore.js)
  await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
  await settle()
  expect(lastRender('chart-1').tf, 'NON-VACUITY: the board in front took the timeframe').toBe('5')
  expect(hosts.renders.filter((r) => r.id === 'watchlist-1' && r.tf === '5').length,
    'the kept board followed a timeframe change made on the board in front').toBe(0)
  expect(tfBefore).not.toBe('5')
  await go('Main Trading')
  expect(lastRender('watchlist-1').tf, 'the show did not apply the timeframe').toBe('5')
})

test('LK10 (red first, H1) a layer hide leaves no chart or watchlist active', async () => {
  mount()
  await settle()
  hosts.ws['watchlist-1'].activeChartRef.current = 'w-main'
  hosts.ws['watchlist-1'].activeWatchlistRef.current = 'watchlist-1'
  await go('Two Charts')
  expect(hosts.ws['chart-1'].activeChartRef.current, 'a chart of the hidden board is still active').toBeNull()
  expect(hosts.ws['chart-1'].activeWatchlistRef.current, 'a watchlist of the hidden board is still active').toBeNull()
})

test('LK11 (red first, M5) a menu the hidden board opened into document.body closes at the hide', async () => {
  hosts.menuFor = 'watchlist-1'
  mount()
  await settle()
  expect(document.querySelector('[data-testid="menu-watchlist-1"]'), 'NON-VACUITY: the menu is open').toBeTruthy()
  await go('Two Charts')               // a click() on the dock: no press reached the document
  expect(document.querySelector('[data-testid="menu-watchlist-1"]'), 'the hidden board left its menu over the board in front').toBeNull()
})

describe('LK12 every way a kept layer board is dropped unmounts it with its handle disposed', () => {
  const kept = async () => {
    const view = mount()
    await settle()
    await go('Two Charts')
    const vis = hosts.vis['watchlist-1']
    expect(vis?.state, 'NON-VACUITY: MAIN is kept').toBe('hidden')
    return { view, vis }
  }
  const dropped = (vis) => {
    expect(hosts.cleanups['watchlist-1'], 'the kept board was not unmounted').toBe(1)
    expect(vis.state).toBe('disposed')
    expect(hosts.cleanups['chart-1'] || 0, 'the board in front was unmounted').toBe(0)
  }
  test('a third board', async () => { const { vis } = await kept(); await go('Intraday Pair'); dropped(vis) })
  test('grid mode', async () => {
    const { vis } = await kept()
    // a real switch: the server's copy no longer moves the view (owner 2026-12-29)
    await act(async () => { screen.getByRole('button', { name: 'Mode: Workspace' }).click() })
    await act(async () => { screen.getByRole('menuitemradio', { name: /^Multi Chart/ }).click() })
    await settle()
    expect(hosts.cleanups['watchlist-1']).toBe(1)
    expect(vis.state).toBe('disposed')
  })
  test('the desk hiding the workspace', async () => {
    const { view, vis } = await kept()
    view.rerender(<MemoryRouter><ChartsWorkspace hidden /></MemoryRouter>)
    await settle()
    expect(hosts.cleanups['watchlist-1']).toBe(1)
    expect(vis.state).toBe('disposed')
  })
  test('ten hidden minutes', async () => {
    const { vis } = await kept()
    vi.useFakeTimers()
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      act(() => { vi.advanceTimersByTime(10 * 60_000 + 1) })
      dropped(vis)
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      vi.useRealTimers()
    }
  })
  test('the Agent deleting its layout (review of #2911, F1)', async () => {
    const { vis } = await kept()
    expect(typeof hosts.agentHost?.layouts?.remove, 'NON-VACUITY: the Agent host has the layouts door').toBe('function')
    await act(async () => { await hosts.agentHost.layouts.remove(INTRA.id) })
    await settle()
    expect(hosts.cleanups['watchlist-1'] || 0, 'the Agent deleting ANOTHER layout dropped the kept board').toBe(0)
    expect(vis.state).toBe('hidden')
    await act(async () => { await hosts.agentHost.layouts.remove(MAIN.id) })
    await settle()
    dropped(vis)
  })
  test('the workspace leaving', async () => {
    const { view, vis } = await kept()
    view.unmount()
    expect(hosts.cleanups['watchlist-1']).toBe(1)
    expect(vis.state).toBe('disposed')
  })
})

test('LK13 (red first) a board kept 30 minutes without a show goes, the page visible', async () => {
  // the cap's timer starts at the switch: fake timers first (advancing with real time, so the awaits still run)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    mount()
    await settle()
    await go('Two Charts')
    const vis = hosts.vis['watchlist-1']
    expect(vis?.state, 'NON-VACUITY: MAIN is kept').toBe('hidden')
    act(() => { vi.advanceTimersByTime(29 * 60_000) })
    expect(hosts.cleanups['watchlist-1'] || 0).toBe(0)
    act(() => { vi.advanceTimersByTime(60_000 + 1) })
    expect(hosts.cleanups['watchlist-1'], 'a board kept 30 minutes without a show is still kept').toBe(1)
    expect(vis.state).toBe('disposed')
    expect(hosts.cleanups['chart-1'] || 0, 'the board in front was dropped').toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

test('LK14 (red first; review of #2911, F2) a layer switch to a board not kept marks the NEW grid; a return marks nothing', async () => {
  mount()
  await settle()
  // the load's own switch marked MAIN's grid (the remount path); it clears after two frames
  await waitFor(() => expect(document.querySelectorAll('.react-grid-layout.charts-switching').length, 'NON-VACUITY: the load mark clears').toBe(0))
  await act(async () => { dockButton('Two Charts').click() })
  const front = document.querySelector('[data-board-current] .react-grid-layout')
  expect(front, 'NON-VACUITY: the board in front has a grid').toBeTruthy()
  expect(host('chart-1')?.closest('.react-grid-layout'), 'NON-VACUITY: TWO is the board in front').toBe(front)
  expect(front.classList.contains('charts-switching'), 'the fresh grid of a board not kept was not marked').toBe(true)
  const hiddenGrid = host('watchlist-1')?.closest('.react-grid-layout')
  expect(hiddenGrid && hiddenGrid !== front, 'NON-VACUITY: MAIN is kept in its own grid').toBe(true)
  expect(hiddenGrid.classList.contains('charts-switching'), 'the hidden grid was marked').toBe(false)
  await waitFor(() => expect(front.classList.contains('charts-switching'), 'the mark never cleared').toBe(false))
  await act(async () => { dockButton('Main Trading').click() })
  expect(document.querySelectorAll('.react-grid-layout.charts-switching').length, 'a return to a kept board marked a grid').toBe(0)
  await settle()
})

test('LK15 (red first; review of #2923, F2-a) two layer switches to new boards in one frame, then back to the first: no mark on its grid', async () => {
  // the frames are this test's: nothing runs between the two switches
  const frames = []
  vi.stubGlobal('requestAnimationFrame', (f) => { frames.push(f); return frames.length })
  const flushFrames = () => act(() => { for (let i = 0; i < 10 && frames.length; i++) frames.splice(0).forEach((f) => f(0)) })
  try {
    mount()
    await settle()
    flushFrames()                                   // the load's own mark comes off
    expect(document.querySelectorAll('.react-grid-layout.charts-switching').length, 'NON-VACUITY: the load mark is off').toBe(0)
    await act(async () => { dockButton('Two Charts').click() })
    const twoGrid = host('chart-1')?.closest('.react-grid-layout')
    expect(twoGrid?.classList.contains('charts-switching'), 'NON-VACUITY: the first new grid is marked').toBe(true)
    await act(async () => { dockButton('Intraday Pair').click() })   // no frame ran since the first switch
    expect(host('chart-5a')?.closest('.react-grid-layout')?.classList.contains('charts-switching'), 'NON-VACUITY: the second new grid is marked').toBe(true)
    await act(async () => { dockButton('Two Charts').click() })
    expect(host('chart-1')?.closest('.react-grid-layout'), 'NON-VACUITY: TWO came back as the kept board').toBe(twoGrid)
    expect(twoGrid.classList.contains('charts-switching'), 'the first new grid kept its mark through the return').toBe(false)
    flushFrames()
    expect(document.querySelectorAll('.react-grid-layout.charts-switching').length, 'a grid kept a mark after the frames').toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
  await settle()
})

test('LK16 (red first; Lane G) K = 2 keeps two boards behind the front one; past K the least recently shown goes', async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount()
  await settle()
  await go('Two Charts')
  await go('Intraday Pair')
  expect(host('watchlist-1'), 'MAIN (two boards back) was not kept with K = 2').toBeTruthy()
  expect(hosts.cleanups['watchlist-1'] || 0).toBe(0)
  await go('Main Trading')
  expect(hosts.created['watchlist-1'], 'the return to MAIN mounted it again').toBe(1)
  expect(hosts.effects['watchlist-1']).toBe(1)
  expect(slotOf(host('watchlist-1'))?.hasAttribute('inert')).toBe(false)
  // kept now: INTRA (just left), TWO (least recently shown). A fourth board drops TWO, never INTRA.
  await go('Fourth Board')
  expect(hosts.cleanups['chart-1'], 'the least recently shown board (TWO) was not dropped').toBe(1)
  expect(hosts.cleanups['chart-5a'] || 0, 'a more recently shown board (INTRA) was dropped').toBe(0)
  expect(hosts.cleanups['watchlist-1'] || 0, 'MAIN (just left) was dropped').toBe(0)
  await go('Intraday Pair')
  expect(hosts.created['chart-5a'], 'INTRA came back fresh').toBe(1)
  // the widget attributes are on the board in front only
  expect(document.querySelectorAll('[data-widget-id="chart-5a"]').length).toBe(1)
  expect(document.querySelectorAll('[data-widget-id="watchlist-1"]').length, 'a kept board carries data-widget-id').toBe(0)
})

test('LK17 (red first; Lane G) a return to a kept board renders neither grid; the attributes follow the board in front', async () => {
  mount()
  await settle()
  await go('Two Charts')
  await go('Main Trading')
  await go('Two Charts')
  await settle()
  hosts.grids.length = 0
  await go('Main Trading')
  expect(hosts.grids.filter((g) => g === 'chart-1,chart-2').length, "the hide re-rendered the leaving board's grid").toBe(0)
  expect(hosts.grids.filter((g) => g === 'watchlist-1').length, "the show re-rendered the shown board's grid").toBe(0)
  expect(document.querySelectorAll('[data-widget-id="watchlist-1"]').length).toBe(1)
  expect(document.querySelector('[data-widget-id="watchlist-1"]')?.getAttribute('data-widget-type')).toBe('watchlist')
  expect(document.querySelectorAll('[data-widget-id="chart-1"]').length, 'the kept board kept its data-widget-id').toBe(0)
  expect(document.querySelectorAll('[data-widget-type="chart"]').length, 'the kept board kept its data-widget-type').toBe(0)
  hosts.grids.length = 0
  await go('Two Charts')
  expect(hosts.grids.length, 'the second return rendered a grid').toBe(0)
  expect(document.querySelectorAll('[data-widget-id="chart-1"]').length).toBe(1)
  expect(document.querySelectorAll('[data-widget-id="watchlist-1"]').length).toBe(0)
})

test("LK18 (red first; Lane G) a hidden board's grid writes nothing; shown again it writes through the current handlers", async () => {
  mount()
  await settle()
  await go('Two Charts')
  const hiddenGrid = hosts.gridProps['watchlist-1']
  expect(typeof hiddenGrid?.onLayoutChange, 'NON-VACUITY: the kept grid has a layout handler').toBe('function')
  const moved = (x) => [{ i: 'watchlist-1', x, y: 0, w: 6, h: 8 }]
  setPref.mockClear()
  await act(async () => { hiddenGrid.onLayoutChange(moved(3), { lg: moved(3) }) })
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  const wrote = () => setPref.mock.calls.filter(([k, v]) => k === 'charts_workspace_layout' && String(v).includes('"x":3'))
  expect(wrote().length, "a hidden board's grid wrote the board").toBe(0)
  // ...not even a call that names the FRONT board's widgets (the gate, not the ids, is what stops it)
  const movedFront = [{ i: 'chart-1', x: 9, y: 0, w: 8, h: 20 }, { i: 'chart-2', x: 0, y: 0, w: 8, h: 20 }]
  await act(async () => { hiddenGrid.onLayoutChange(movedFront, { lg: movedFront }) })
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  expect(setPref.mock.calls.filter(([k, v]) => k === 'charts_workspace_layout' && String(v).includes('"x":9')).length,
    "a hidden board's grid moved the board in front").toBe(0)
  await go('Main Trading')
  setPref.mockClear()
  // the very handler object the grid was last rendered with (the flip renders it no more): it reaches the workspace now
  await act(async () => { hosts.gridProps['watchlist-1'].onLayoutChange(moved(3), { lg: moved(3) }) })
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  expect(wrote().length, 'the board in front, shown again, did not write through its grid').toBeGreaterThan(0)
})

test('LK19 (board tabs) many switches over four boards with K = 2: only the front and the K most recent stay mounted', async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount()
  await settle()
  const BOARDS = { 'Main Trading': MAIN, 'Two Charts': TWO, 'Intraday Pair': INTRA, 'Fourth Board': FOUR }
  const order = ['Two Charts', 'Intraday Pair', 'Fourth Board', 'Main Trading']
  const seen = ['Main Trading']
  for (let round = 0; round < 3; round++) {
    for (const name of order) {
      await go(name)
      seen.unshift(name)
      const recent = [...new Set(seen)].slice(0, 3)   // the front and the K = 2 most recently shown
      const want = new Set()
      for (const n of recent) for (const w of BOARDS[n].layout.widgets) want.add(w.id)
      const live = Object.keys(hosts.created).filter((id) => (hosts.created[id] || 0) - (hosts.cleanups[id] || 0) > 0)
      expect(new Set(live), `round ${round}, after ${name}: the mounted widgets`).toEqual(want)
      for (const id of Object.keys(hosts.created)) {
        expect((hosts.created[id] || 0) - (hosts.cleanups[id] || 0), `${id} mounted twice (a leak)`).toBeLessThanOrEqual(1)
      }
      expect(document.querySelectorAll('[data-board-slot]').length, `round ${round}, after ${name}: board slots in the DOM`).toBe(recent.length)
    }
  }
  expect(hosts.created['chart-1'], 'NON-VACUITY: a dropped board was mounted again later').toBeGreaterThan(1)
})

const QUIET = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }
// (review of #3055, F2) one board = two quiet spells: its keys' warm, then its mount
const SPELLS = async (n) => { for (let i = 0; i < n; i++) await QUIET(1650) }

test('PM1 (red first) the nearest dock boards are pre-mounted hidden, one per quiet spell, up to K; the first show is a flip', async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount('2', { premount: true })
  await settle()
  expect(dockButton('Two Charts'), 'NON-VACUITY: the dock shows the boards').toBeTruthy()
  await SPELLS(2)
  expect(hosts.created['chart-1'], 'the nearest board (TWO) was not pre-mounted after a quiet spell').toBe(1)
  expect(hosts.created['chart-5a'] || 0, 'two boards in one quiet spell').toBe(0)
  await SPELLS(2)
  expect(hosts.created['chart-5a'], 'the next nearest (INTRA) was not pre-mounted').toBe(1)
  await SPELLS(2)
  expect(hosts.created['chart-4a'] || 0, 'a pre-mount past K').toBe(0)
  expect(document.querySelectorAll('[data-widget-id="chart-1"]').length, 'a pre-mounted board carries data-widget-id').toBe(0)
  hosts.grids.length = 0
  await go('Two Charts')
  expect(hosts.created['chart-1'], 'the first show of a pre-mounted board mounted it again').toBe(1)
  expect(hosts.grids.filter((g) => g === 'chart-1,chart-2').length, 'the first show rendered its grid').toBe(0)
  expect(slotOf(host('chart-1'))?.hasAttribute('inert')).toBe(false)
  expect(document.querySelectorAll('[data-widget-id="chart-1"]').length).toBe(1)
}, 40000)

test("PM3 (red first) a member's switch past K drops a pre-mounted board before the board just left", async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount('2', { premount: true })
  await settle()
  await SPELLS(2)
  await SPELLS(2)
  expect(hosts.created['chart-5a'], 'NON-VACUITY: TWO and INTRA pre-mounted').toBe(1)
  await go('Fourth Board')
  expect(hosts.cleanups['watchlist-1'] || 0, 'the board the member just left was dropped for a pre-mount').toBe(0)
  expect((hosts.cleanups['chart-1'] || 0) + (hosts.cleanups['chart-5a'] || 0), 'nothing was dropped past K').toBe(1)
}, 40000)

test('PM4 (red first) a pre-mounted board is kept-current', async () => {
  const { keptCurrentNow } = await import('../../components/chart/boardVisibility')
  mount('2', { premount: true })
  await settle()
  await SPELLS(2)
  const vis = hosts.vis['chart-1']
  expect(vis, 'NON-VACUITY: TWO pre-mounted').toBeTruthy()
  expect(keptCurrentNow(vis), 'a pre-mounted board is not kept-current (its feeds would wait for the show)').toBe(true)
}, 40000)

test('PM5 the off switch and a server under pressure pre-mount nothing', async () => {
  const { notePressure, __resetPressureForTests } = await import('../../data/barStore/serverPressure')
  mount('2', { premount: false })
  await settle()
  await SPELLS(2)
  expect(hosts.created['chart-1'] || 0, "'0' pre-mounted a board").toBe(0)
  cleanup()
  Object.assign(hosts, { created: {}, effects: {}, cleanups: {} })
  localStorage.removeItem('uct.boardPremount')
  notePressure(429)
  try {
    mount('2', { premount: true })
    await settle()
    await SPELLS(2)
    expect(hosts.created['chart-1'] || 0, 'a pre-mount while the server sheds').toBe(0)
  } finally { __resetPressureForTests() }
}, 40000)

test('PM3b (red first) a pre-mount made after a visit is evicted before the visited board', async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount('2', { premount: true })
  await settle()
  await go('Two Charts')   // MAIN is kept (visited)
  // (TWO's second chart is admitted by the staggered mount's safety timer here: the mock host reports no panel ready)
  await waitFor(() => expect(hosts.created['chart-5a'], 'NON-VACUITY: INTRA (nearest to TWO) pre-mounted into the free slot').toBe(1), { timeout: 12000, interval: 200 })
  await go('Fourth Board')   // TWO left: three candidates for K = 2
  expect(hosts.cleanups['watchlist-1'] || 0, 'the VISITED board (MAIN) was evicted before a pre-mount').toBe(0)
  expect(hosts.cleanups['chart-5a'] || 0, 'the pre-mounted board (INTRA) was not the one evicted').toBe(1)
}, 40000)

test('PM10 (red first; review of #3055, F2) a pre-mount warms its chart keys first, as a background warm=1 ask, then mounts', async () => {
  mount('2', { premount: true })
  await settle()
  await QUIET(1650)
  expect(warms.calls.length, 'the pre-mount did not warm the board first').toBe(1)
  expect(warms.calls[0].opts, 'the first reads are not a sheddable background warm').toMatchObject({ priority: 'background', warm: true })
  expect(warms.calls[0].keys.length, 'NON-VACUITY: the two charts of TWO named their keys').toBeGreaterThan(0)
  expect(hosts.created['chart-1'] || 0, 'the board mounted before its warm answered').toBe(0)
  await QUIET(1650)
  expect(hosts.created['chart-1'], 'the warmed board was not mounted on the next spell').toBe(1)
}, 40000)

test('PM11 (red first; F2) a shed warm leaves the board alone: its first show is a normal mount', async () => {
  warms.answer = (keys) => (keys || []).map(() => ({ error: 'warming' }))
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  mount('2', { premount: true })
  await settle()
  await SPELLS(5)
  expect(warms.calls.length, 'NON-VACUITY: the pre-mount asked').toBeGreaterThan(0)
  expect(hosts.created['chart-1'] || 0, 'a board whose warm was shed was pre-mounted').toBe(0)
  expect(warms.calls.filter((c) => c.keys.some((k) => /AAPL|MSFT/.test(k))).length >= 1).toBe(true)
  await go('Two Charts')
  expect(hosts.created['chart-1'], 'the first show did not mount the board').toBe(1)
}, 40000)

test('PM9 (red first; review of #3055, F1) a board let go for its age is not pre-mounted again until the member moves', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  try {
    const adv = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    localStorage.setItem('uct.boardKeepAlive.k', '3')
    mount('2', { premount: true })
    await adv(10)
    await adv(1700); await adv(1700)
    expect(hosts.created['chart-1'], 'NON-VACUITY: TWO pre-mounted').toBe(1)
    localStorage.setItem('uct.boardKeepAlive.k', '3')
    await adv(31 * 60_000)   // past KEPT_BOARD_MAX_HIDDEN_MS: let go for its age
    expect(hosts.cleanups['chart-1'], 'NON-VACUITY: dropped for its age').toBe(1)
    for (let i = 0; i < 10; i++) await adv(1700)
    expect(hosts.created['chart-1'], 'a board let go for its age was pre-mounted again').toBe(1)
    // the member moves (a visit): pre-mount may look again
    await act(async () => { dockButton('Intraday Pair').click() })
    for (let i = 0; i < 12; i++) await adv(1700)
    expect(hosts.created['chart-1'], 'after a visit the board was never pre-mounted again').toBe(2)
  } finally { vi.useRealTimers() }
}, 40000)

test('PM12 (red first; follow-up of #3055, review of #3089) a hung warm REQUEST is aborted at its deadline: the board fails, the rest go on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  const { getBarStore } = await import('../../data/barStore')
  const net = getBarStore().network
  const realInflight = net.inflight
  const hung = new Set()
  // the hang is a request HELD IN FLIGHT on the page's network until aborted (it holds no other board's step: PM19)
  net.inflight = (...a) => hung.size + (realInflight ? realInflight.apply(net, a) : 0)
  const aborted = []
  try {
    const adv = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    warms.answer = (keys, opts) => {
      if (!(keys || []).some((k) => /_D$/.test(k))) return (keys || []).map(() => ({ gen: 1 }))
      const token = {}
      hung.add(token)
      return new Promise((res) => {
        opts?.signal?.addEventListener('abort', () => { hung.delete(token); aborted.push(keys); res((keys || []).map(() => ({ error: 'aborted' }))) })
      })
    }
    localStorage.setItem('uct.boardKeepAlive.k', '3')
    mount('2', { premount: true })
    await adv(10)
    for (let i = 0; i < 4; i++) await adv(1700)
    expect(hung.size, 'NON-VACUITY: the D warm is a request in flight').toBe(1)
    expect(hosts.created['chart-1'] || 0, 'a board whose warm never answered was mounted').toBe(0)
    await adv(16_000)
    expect(aborted.length, 'the hung warm was not aborted at its deadline').toBe(1)
    expect(hung.size, 'the hung request is still in flight').toBe(0)
    for (let i = 0; i < 8; i++) await adv(1700)
    expect(hosts.created['chart-5a'], 'the pre-mount stayed stalled behind the hung warm').toBe(1)
    expect(hosts.created['chart-1'] || 0, 'a failed board was mounted').toBe(0)
    expect(warms.calls.filter((c) => c.keys.some((k) => /_D$/.test(k))).length, 'a failed board was warmed again').toBe(1)
  } finally { net.inflight = realInflight; vi.useRealTimers() }
}, 40000)

test('PM13 (red first; follow-up of #3055) the warm names the keys the charts read: the session the canvas draws with', async () => {
  for (const [ext, want] of [[false, 'rth'], [true, 'eth']]) {
    cleanup()
    warms.calls.length = 0
    Object.assign(hosts, { created: {}, effects: {}, cleanups: {} })
    localStorage.setItem('uct.boardKeepAlive.k', '3')
    mount('2', { premount: true })
    prefStore.write('chart_settings', JSON.stringify({ extendedHoursShading: ext }))
    await settle()
    await SPELLS(4)
    const intra = warms.calls.find((c) => c.keys.includes('AAPL_5'))
    expect(intra, 'NON-VACUITY: the 5m board was warmed').toBeTruthy()
    expect(intra.opts.session, `extendedHoursShading ${ext}: the session the 5m chart reads in`).toBe(want)
  }
}, 60000)

test('PM14 (red first; follow-up of #3055) a board whose chart keys do not resolve is neither warmed nor mounted', async () => {
  localStorage.setItem('uct.boardKeepAlive.k', '4')
  mount('2', { premount: true })
  await settle()
  await SPELLS(8)
  expect(hosts.created['chart-5a'], 'NON-VACUITY: a board with resolvable keys was pre-mounted').toBe(1)
  // FOUR's chart sits on colour C, which holds no symbol
  expect(warms.calls.some((c) => c.keys.length === 0), 'a board was warmed with no keys').toBe(false)
  expect(hosts.created['chart-4a'] || 0, 'a board with an unresolved chart key was mounted').toBe(0)
}, 60000)

test('PM16 (red first; review of #3089) a warm still pending with nothing in flight (a cache or lake wait) is passed over: the next board goes before its deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  try {
    const adv = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    // TWO's D warm waits (no request out: inflight() stays 0); INTRA's 5m warm answers
    warms.answer = (keys) => ((keys || []).some((k) => /_D$/.test(k)) ? new Promise(() => {}) : (keys || []).map(() => ({ gen: 1 })))
    localStorage.setItem('uct.boardKeepAlive.k', '3')
    mount('2', { premount: true })
    await adv(10)
    for (let i = 0; i < 6; i++) await adv(1700)   // ~10 s: inside the 15 s deadline
    expect(warms.calls.some((c) => c.keys.some((k) => /_D$/.test(k))), 'NON-VACUITY: TWO was asked first').toBe(true)
    expect(hosts.created['chart-5a'], 'a pending warm held the next board').toBe(1)
    expect(hosts.created['chart-1'] || 0).toBe(0)
  } finally { vi.useRealTimers() }
}, 40000)

// ⭐ (2026-11-28, the cloud A/B + the tab-click CPU profile: every return to a kept board was a fresh mount)
//   LK20 (red first) a return to a board whose layout CHANGED ON SCREEN since it was opened (a widget moved) shows the
//        kept board, the same instances, as it was left (and stores that layout), not a fresh mount of the template
//   LK21 a board whose layout was SAVED ELSEWHERE meanwhile (another tab: the layout opened differs from the one the kept
//        board was opened from) mounts fresh
test('LK20 (red first) a return to a board changed on screen since it was opened shows the kept board', async () => {
  mount()
  await settle()
  await go('Two Charts')
  // the board in front changes on screen: a widget moved (a grid pass)
  const moved = [{ i: 'chart-1', x: 2, y: 0, w: 8, h: 20 }, { i: 'chart-2', x: 10, y: 0, w: 8, h: 20 }]
  await act(async () => { hosts.gridProps['chart-1,chart-2'].onLayoutChange(moved, { lg: moved }) })
  await settle()
  await go('Main Trading')
  setPref.mockClear()
  await go('Two Charts')
  await PAINT()   // (2026-11-28) a kept show's writes land after its first paint
  expect(hosts.created['chart-1'], 'the return mounted the board fresh (its layout had changed on screen)').toBe(1)
  expect(hosts.effects['chart-1'], 'the return re-ran the board effects').toBe(1)
  const stored = setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => String(v)).pop() || ''
  expect(stored.includes('"x":2'), 'the stored board is not the board shown (the template overwrote the moved widget)').toBe(true)
})

test('LK21 a board whose layout was saved elsewhere meanwhile mounts fresh', async () => {
  const original = TWO.layout
  try {
    mount()
    await settle()
    await go('Two Charts')
    await go('Main Trading')
    // another tab saved TWO: the layout a dock open gives is not the one the kept board was opened from
    TWO.layout = { ...original, widgets: original.widgets.map((w) => (w.id === 'chart-2' ? { ...w, x: 12 } : w)) }
    await go('Two Charts')
    expect(hosts.created['chart-1'], 'a board saved elsewhere was shown from the kept copy').toBe(2)
  } finally { TWO.layout = original }
})

// (review of #3117) LK22 (red first) a PREBUILT (locked, scope 'global') layout: a dock TAB return shows it as it was left
// (LK20), but an explicit open from the Layouts menu shows it PRISTINE (a fresh mount of the template)
test('LK22 (red first) a menu open of a moved prebuilt layout is pristine; a tab return keeps it', async () => {
  const scope0 = TWO.scope
  TWO.scope = 'global'
  try {
    mount()
    await settle()
    await go('Two Charts')
    const moved = [{ i: 'chart-1', x: 2, y: 0, w: 8, h: 20 }, { i: 'chart-2', x: 10, y: 0, w: 8, h: 20 }]
    await act(async () => { hosts.gridProps['chart-1,chart-2'].onLayoutChange(moved, { lg: moved }) })
    await settle()
    await go('Main Trading')
    await go('Two Charts')   // a TAB return: kept
    expect(hosts.created['chart-1'], 'NON-VACUITY: a tab return of a prebuilt keeps the board as left').toBe(1)
    await go('Main Trading')
    // the Layouts menu: Open layout > Two Charts
    const menuBtn = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Layouts/.test(b.getAttribute('aria-label') || ''))
    expect(menuBtn, 'NON-VACUITY: the Layouts menu').toBeTruthy()
    await act(async () => { menuBtn.click() })
    await act(async () => { document.querySelector('[data-guide="workspace.openLayout"]').click() })
    const item = [...document.querySelectorAll('[data-guide="workspace.layoutsMenu"] button')].find((b) => b.textContent.trim().startsWith('Two Charts'))
    expect(item, 'NON-VACUITY: the menu lists the layout').toBeTruthy()
    setPref.mockClear()
    await act(async () => { item.click() })
    await settle()
    expect(hosts.created['chart-1'], 'a menu open of a prebuilt reused the moved kept board').toBe(2)
    const stored = setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => String(v)).pop() || ''
    expect(stored.includes('"x":2'), 'the stored board kept the moved widget (not pristine)').toBe(false)
  } finally { TWO.scope = scope0 }
})

// ⭐ (2026-11-28, A/B 46199740407: the first return to the board the page loaded with was a fresh mount) LK23 / LK25
// the board the page LOADS with (the stored board) is kept as its tab's board ONLY when it is that tab's board as the library
// first answers: LK23 (the control) the same board, a kept show; LK25 (red first on 6a2ce29b6a) a stored board that is not
// the tab's layout, a fresh mount of the tab's layout
const loadBoard = (storedBoard) => {
  localStorage.setItem('uct.boardKeepAlive', '2')
  localStorage.setItem('uct.boardPremount', '0')
  prefStore.set({
    charts_workspace_layout: JSON.stringify(storedBoard),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
    charts_workspace_groups: JSON.stringify({ A: 'AAPL', B: 'MSFT', C: null, D: null }),
  })
}
test('LK23 (control) the stored board is its tab layout: the first return to it is a kept show', async () => {
  loadBoard(MAIN.layout)
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  await settle()
  expect(hosts.created['watchlist-1'], 'NON-VACUITY: the loaded board is on screen').toBe(1)
  await go('Two Charts')
  await go('Main Trading')
  expect(hosts.created['watchlist-1'], 'the first return to the loaded board mounted it fresh').toBe(1)
  expect(hosts.cleanups['watchlist-1'] || 0).toBe(0)
})

test('LK25 (red first) the library first answers a tab layout that is not the stored board: the return mounts the tab layout fresh', async () => {
  const T2 = { ...MAIN, layout: { widgets: [{ id: 'chart-9', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } }], cols: 24 } }
  lib.adopt(T2)   // saved on another device after this one stored its board: the library's FIRST answer
  try {
    loadBoard(MAIN.layout)
    render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
    await settle()
    expect(hosts.created['watchlist-1'], 'NON-VACUITY: the stored board is on screen').toBe(1)
    expect(hosts.created['chart-9'] || 0, 'NON-VACUITY: the tab layout is not on screen').toBe(0)
    await go('Two Charts')
    await go('Main Trading')
    expect(hosts.created['chart-9'], 'the return reused the stored board, not the tab layout').toBe(1)
  } finally { lib.adopt(null) }
})

// ⭐ LK26 (red first on master) the loaded board as it stands on screen differs from the stored board (an edit, or the
// grid's own first layout callback normalising it) while the stored board IS its tab's layout: the first return is a kept
// show of the board as left (master compared the board on screen with the tab layout and mounted it fresh)
test('LK26 (red first) the loaded board moved on screen after the load: the first return to it is a kept show', async () => {
  loadBoard(MAIN.layout)
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  await settle()
  expect(hosts.created['watchlist-1'], 'NON-VACUITY: the loaded board is on screen').toBe(1)
  const moved = [{ i: 'watchlist-1', x: 3, y: 0, w: 6, h: 8 }]
  await act(async () => { hosts.gridProps['watchlist-1'].onLayoutChange(moved, { lg: moved }) })
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  await go('Two Charts')
  await go('Main Trading')
  expect(hosts.created['watchlist-1'], 'the first return to the loaded board, moved on screen, mounted it fresh').toBe(1)
  expect(hosts.cleanups['watchlist-1'] || 0).toBe(0)
})

// (review of #3128) LK27 (red first on fd4ac3b084): the library answers before the stored board lands, and the tab pointer
// before the board: the record is still decided when the board is adopted (no other input it reads changes then)
test('LK27 (red first) the stored board lands after the library and the tab pointer: the first return is still a kept show', async () => {
  localStorage.setItem('uct.boardKeepAlive', '2')
  localStorage.setItem('uct.boardPremount', '0')
  const pointer = JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope })
  // still loading: the tab pointer is known (the cache), the stored board is not yet
  prefStore.set({ __loading: true, charts_active_template: pointer })
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  await settle()
  const moved = [{ i: 'watchlist-1', x: 3, y: 0, w: 6, h: 8 }]
  await act(async () => {
    prefStore.set({ charts_active_template: pointer, charts_workspace_groups: JSON.stringify({ A: 'AAPL', B: 'MSFT', C: null, D: null }), charts_workspace_layout: JSON.stringify(MAIN.layout) })
  })
  await settle()
  expect(hosts.created['watchlist-1'], 'NON-VACUITY: the stored board is on screen').toBe(1)
  await act(async () => { hosts.gridProps['watchlist-1'].onLayoutChange(moved, { lg: moved }) })
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  await go('Two Charts')
  await go('Main Trading')
  expect(hosts.created['watchlist-1'], 'the board adopted after the library answered was never recorded: a fresh mount').toBe(1)
})

// ⛔ (review of #3128) LK24 (red first): the loaded board's tab layout is the one AS OF THE LOAD. A save on another device
// adopted while the member is on the loaded board is a NEW layout: the return mounts it fresh, never the old board
test('LK24 (red first) a save elsewhere adopted before the leave: the return to the loaded board mounts the new layout', async () => {
  localStorage.setItem('uct.boardKeepAlive', '2')
  localStorage.setItem('uct.boardPremount', '0')
  loadBoard(MAIN.layout)
  try {
    render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
    await settle()
    expect(hosts.created['watchlist-1'], 'NON-VACUITY: the loaded board is on screen').toBe(1)
    const T2 = { ...MAIN, layout: { widgets: [{ id: 'chart-9', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } }], cols: 24 } }
    await act(async () => { lib.adopt(T2) })
    await settle()
    await go('Two Charts')
    await go('Main Trading')
    expect(hosts.created['chart-9'], 'the return showed the OLD loaded board, not the layout saved elsewhere').toBe(1)
  } finally { lib.adopt(null) }
})

// ⭐ (2026-11-28, A/B 46199740407: in 32 of 32 tab runs the member's first tab press met a board never pre-mounted) PM18/PM19
// (red first): the pre-mount waits on the board in front and the member's input, never on the rest of the page
test('PM18 (red first) a 503 just now (one name warming) does not hold the pre-mount', async () => {
  const { notePressure, __resetPressureForTests } = await import('../../data/barStore/serverPressure')
  localStorage.setItem('uct.boardKeepAlive.k', '2')
  notePressure(503)
  try {
    mount('2', { premount: true })
    await settle()
    await SPELLS(2)
    expect(hosts.created['chart-1'], 'a 503 for one name held the pre-mount of the next board').toBe(1)
  } finally { __resetPressureForTests() }
}, 40000)

test('PM19 (red first) requests in flight that are not the board in front do not hold the pre-mount', async () => {
  const { getBarStore } = await import('../../data/barStore')
  const net = getBarStore().network
  const realInflight = net.inflight
  net.inflight = () => 4   // a watchlist row, a live tail, a history page: always one out on a live page
  try {
    localStorage.setItem('uct.boardKeepAlive.k', '2')
    mount('2', { premount: true })
    await settle()
    await SPELLS(2)
    expect(hosts.created['chart-1'], 'the page’s other requests held the pre-mount of the next board').toBe(1)
    // the readout the speed rig records (a hidden slot's widgets carry no data-widget-id: the DOM cannot tell)
    const ro = window.__uctBoardPremount?.()
    expect(ro?.kept?.filter((k) => k.premounted).length, 'the readout does not name the pre-mounted board').toBe(1)
    expect(ro?.deferredBusy).toBe(0)
  } finally { net.inflight = realInflight }
}, 40000)

// ⭐ (2026-11-28, profile 46213931264: a kept show's frame was one 33-43 ms React task, every chart re-rendering for the
// board switch's preference writes) KD1-KD5 (red first): a return to a KEPT board writes its preferences after its first
// paint, in order, never lost; anything a widget reads that differs is still written in the click
test('KD1 (red first) a kept show writes no preference in the click; after the first paint the same writes land', async () => {
  holdFrames()
  mount()
  await settle()
  await go('Two Charts')
  setPref.mockClear()
  await act(async () => { dockButton('Main Trading').click() })
  expect(prefKeys(), 'a kept show wrote preferences in its own click (every chart re-renders for them)').toEqual([])
  expect(activePin().join(','), 'the dock did not light the new tab in the click').toContain('Main Trading')
  await settle()
  await PAINT()
  expect(prefKeys(), 'the kept show never wrote its board').toContain('charts_workspace_layout')
  expect(prefKeys()).toContain('charts_active_template')
  expect(activePin().join(','), 'the dock lost the new tab after the writes').toContain('Main Trading')
  expect(hosts.created['watchlist-1'], 'NON-VACUITY: the return was a kept show').toBe(1)
})

test('KD2 (red first) a second switch inside the wait writes the first board first, in order', async () => {
  holdFrames()
  mount()
  await settle()
  await go('Two Charts')
  setPref.mockClear()
  await act(async () => { dockButton('Main Trading').click() })
  expect(prefKeys()).toEqual([])
  await act(async () => { dockButton('Two Charts').click() })
  expect(prefKeys(), 'the second switch did not write the first board first').toContain('charts_active_template')
  await settle()
  await PAINT()
  const ptr = setPref.mock.calls.filter(([k]) => k === 'charts_active_template').map(([, v]) => JSON.parse(String(v)).name)
  expect(ptr, 'the boards were written out of order or one was lost').toEqual(['Main Trading', 'Two Charts'])
  expect(activePin().join(',')).toContain('Two Charts')
})

test('KD3 (red first) a page hidden or leaving inside the wait writes the board at once', async () => {
  holdFrames()
  mount()
  await settle()
  await go('Two Charts')
  for (const fire of [() => window.dispatchEvent(new Event('pagehide')), () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }]) {
    setPref.mockClear()
    const to = activePin().join(',').includes('Two Charts') ? 'Main Trading' : 'Two Charts'
    await act(async () => { dockButton(to).click() })
    expect(prefKeys()).toEqual([])
    fire()
    expect(prefKeys(), 'a hidden or leaving page lost the kept show\u2019s board write').toContain('charts_workspace_layout')
    delete document.visibilityState
    await settle()
  }
})

test('KD4 a kept show whose tab carries different widget settings writes them in the click (a visible change)', async () => {
  const original = MAIN.layout
  try {
    holdFrames()
    mount()
    await settle()
    await go('Two Charts')
    // Main's watchlist look differs from what the page holds now: its widgets must read it in the show's own frame
    MAIN.layout = { ...original, watchlistSettings: { rowHeight: 31 } }
    lib.adopt({ ...MAIN })
    await settle()
    setPref.mockClear()
    await act(async () => { dockButton('Main Trading').click() })
    expect(prefKeys(), 'a differing widget setting waited for the paint').toContain('watchlist_settings')
  } finally { MAIN.layout = original; lib.adopt(null) }
})

test('KD5 a fresh mount still writes in the click, though every widget setting it writes is unchanged', async () => {
  holdFrames()
  mount()
  await settle()
  // a round trip first: the page's preferences then hold the very settings every tab writes (the defaults)
  await go('Two Charts')
  await go('Main Trading')
  await PAINT()
  await settle()
  setPref.mockClear()
  await act(async () => { dockButton('Intraday Pair').click() })
  expect(hosts.created['chart-5a'], 'NON-VACUITY: a fresh mount').toBe(1)
  expect(prefKeys(), 'a fresh mount deferred its writes').toContain('charts_workspace_layout')
})

// KD6 (red first): the same on the ARMED path (one document write): no cache merge and no write in the click; after the
// first paint the merges, then ONE apply per board, in click order
test('KD6 (red first) armed: a kept show merges and writes its board after the first paint, boards in order', async () => {
  const { __setWorkspaceDocStampForTests } = await import('../../lib/workspaceDoc')
  const { BOARD_APPLY_URL } = await import('./boardDocument')
  const { WORKSPACE_DOC_URL } = await import('./VersionHistory')
  const applies = []
  const base = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (u.startsWith(`${WORKSPACE_DOC_URL}?board=`)) return json({ board: 'charts', version: 3 + applies.length, doc: {} })
    if (u === BOARD_APPLY_URL && init?.method === 'POST') { applies.push(JSON.parse(init.body)); return json({ version: 4 + applies.length, appended: true, complete: true, prefs_failed: [] }) }
    return base(url, init)
  })
  __setWorkspaceDocStampForTests('document; v=3')
  try {
    holdFrames()
    mount()
    await settle()
    await go('Two Charts')
    await PAINT()
    await settle()
    cacheMerges.length = 0
    applies.length = 0
    await act(async () => { dockButton('Main Trading').click() })
    expect(cacheMerges, 'a kept show merged preferences in its own click').toEqual([])
    await act(async () => { dockButton('Two Charts').click() })
    await settle()
    await PAINT()
    await settle()
    expect(cacheMerges, 'NON-VACUITY: the boards were never merged').toContain('charts_active_template')
    const order = applies.map((b) => JSON.parse(b.prefs.charts_active_template).name)
    expect(order, 'the boards were written out of order or one was lost').toEqual(['Main Trading', 'Two Charts'])
  } finally { __setWorkspaceDocStampForTests(null); globalThis.fetch = base }
})

