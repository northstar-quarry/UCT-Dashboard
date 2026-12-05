// A LAYOUT CHANGE FOR ONE WIDGET RE-RENDERS THAT WIDGET'S HOST ONLY (2026-12-02, speed rig 46922771273 at 4x CPU: after
// a timeframe press the board's save and the deferred timeframe notification each re-rendered every widget host on the
// owner's board, 160 ms and 132 ms a press). The grid handed each host fresh closures every time it was built; now one
// set per handler object and widget id (ChartsWorkspace `cellHandlersFor`), and WidgetHost is memoized on its props.
// On the real ChartsWorkspace in the layer keep-alive (the production default), with a MEMOIZED stub host that counts:
//   H1 (red first) a widget's opts write re-renders its host, and no other host; nor does the save that follows
//   H2 (red first) a timeframe press of one chart (the press queue's write after the frame) re-renders no other host
//   H3 a host's FIRST handlers still act after the board changed under them (they read the handlers when they fire)
//   H4 a host's first onRemove still removes its widget, and the others stay
//   U1-U2 cellHandlersFor: one set per handler object and id; each closure calls what the object holds when it fires
//   G1 (red first) a board commit that drops a pending ticker save and then FAILS writes that ticker (the member's last
//      pick on the board put back); G2 CONTROL: the same commit going through writes no older ticker after the new board;
//      G3 a pick dropped by a history restore is never written by a later commit that fails (review of #3741)
//      G4 the board's own save (the Agent's `persist`) writes a pending pick once, not again when its wait ends
// The mocks are ChartsWorkspace.tfPressSwitch.test.jsx's.
import { render, act, cleanup, screen } from '@testing-library/react'
import React from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const hosts = vi.hoisted(() => ({ ws: {}, count: {}, props: {}, first: {} }))
const namedSaves = vi.hoisted(() => [])
const knobs = vi.hoisted(() => ({ refreshFails: false, paint: new Set(), docArmed: false, commitFails: false }))
// the board's Agent host: what the workspace hands it is kept, so a test can call the board's own `persist`
const agentHost = vi.hoisted(() => ({ args: null }))
vi.mock('../../agent/host', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, buildWorkspaceHost: (a) => { agentHost.args = a; return orig.buildWorkspaceHost(a) } }
})
// (S14) the one-document board write, armed and failing on demand
vi.mock('../../lib/workspaceDoc', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, isWorkspaceDocArmed: () => (knobs.docArmed ? true : orig.isWorkspaceDocArmed()) }
})
vi.mock('./boardDocument', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, commitBoardDocument: (...a) => (knobs.commitFails ? Promise.resolve({ status: 'failed' }) : orig.commitBoardDocument(...a)) }
})
// the real after-paint slot, plus a way to run what waits in it NOW (a frame that fires before React renders)
vi.mock('../../utils/afterPaint', async (importOriginal) => {
  const orig = await importOriginal()
  return {
    ...orig,
    afterPaint: (fn) => {
      const rec = { done: false }
      rec.run = () => { if (rec.done) return; rec.done = true; knobs.paint.delete(rec); fn() }
      knobs.paint.add(rec)
      const cancel = orig.afterPaint(rec.run)
      return () => { if (rec.done) return false; rec.done = true; knobs.paint.delete(rec); cancel(); return true }
    },
  }
})
vi.mock('./VersionHistory', async (importOriginal) => ({
  ...(await importOriginal()),
  default: ({ onRestored }) => <button data-testid="vh-restore" onClick={() => onRestored({ restored_from: 3 })}>restore</button>,
  VersionHistoryMenuItem: ({ onOpen }) => <button data-testid="vh-open" onClick={onOpen}>history</button>,
  useVersionHistoryAvailable: () => true,
}))
// a popped-out board renders in place (jsdom opens no window)
vi.mock('./popout/PopoutWindow', () => ({ default: ({ children }) => <div data-testid="popped">{children}</div> }))
vi.mock('./WidgetHost', async () => {
  const { memo } = await import('react')
  const { useBoardHidden } = await import('../../components/chart/boardVisibility')
  const { useWorkspace } = await import('./WorkspaceContext')
  // memoized on its props, as the real host is (WidgetHost.hostMemo.test.jsx proves the real one)
  const StubHost = memo(function StubHost(props) {
    const hidden = useBoardHidden()
    const ws = useWorkspace()
    const id = props.widget.id
    if (!hidden) {
      hosts.count[id] = (hosts.count[id] || 0) + 1
      hosts.props[id] = props
      if (!hosts.first[id]) hosts.first[id] = props
      hosts.ws[id] = ws
    }
    return <div data-testid={`host-${id}`}>{id}:{props.widget.opts?.tf ?? ''}:{props.widget.color}</div>
  })
  return { default: StubHost }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div>MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div>GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div>MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: (props) => <div data-testid="rgl-responsive" className={`react-grid-layout ${props.className || ''}`}>{props.children}</div>,
  WidthProvider: (C) => C,
}))
vi.mock('../journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const prefStore = vi.hoisted(() => (() => {
  let prefs = {}
  const subs = new Set()
  return {
    get: () => prefs,
    set: (p) => { prefs = p; subs.forEach(f => f()) },
    write: (k, v) => { prefs = { ...prefs, [k]: v }; subs.forEach(f => f()) },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
})())
const setPref = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/usePreferences', () => ({
  default: function usePreferences() { const prefs = React.useSyncExternalStore(prefStore.subscribe, prefStore.get); return { prefs, setPref, loading: false } },
  mergeIntoPreferenceCache: (...a) => { prefStore.write(a[0], a[1]); return Promise.resolve() },
  settlePreferenceWrites: () => {},
  refreshPreferences: async () => (knobs.refreshFails ? null : prefStore.get()),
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
const { ONE, SAME } = vi.hoisted(() => ({
  ONE: { id: 1, name: 'Board One', scope: 'user', groups: null, layout: { widgets: [
    { id: 'chart-1', type: 'chart', color: 'A', x: 0, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
    { id: 'chart-2', type: 'chart', color: 'B', x: 8, y: 0, w: 8, h: 20, opts: { tf: 'D' } },
    { id: 'scan-1', type: 'scanner', color: 'C', x: 16, y: 0, w: 8, h: 20, opts: {} },
  ], cols: 24 } },
  SAME: { id: 2, name: 'Board Same', scope: 'user', groups: null, layout: { widgets: [
    { id: 'chart-9', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
  ], cols: 24 } },
}))
vi.mock('../../data/barStore/prefetch', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, prefetch: (keys) => Promise.resolve((keys || []).map(() => ({ gen: 1 }))) }
})
vi.mock('../../hooks/useChartLayouts', async () => {
  const NONE = []
  const mine = [ONE, SAME]
  return { default: () => ({ global: NONE, mine, isLoading: false, saveLayout: async (row) => { namedSaves.push(JSON.parse(JSON.stringify(row))); return {} }, deleteLayout: async () => {}, refresh: () => {} }) }
})

import ChartsWorkspace from './ChartsWorkspace'
import { cellHandlersFor } from './ChartsWorkspace'

beforeEach(() => {
  Object.assign(hosts, { ws: {}, count: {}, props: {}, first: {} })
  namedSaves.length = 0
  knobs.refreshFails = false
  knobs.docArmed = false
  knobs.commitFails = false
  knobs.paint.clear()
  try { localStorage.clear() } catch { /* */ }
  setPref.mockReset()
  setPref.mockImplementation((k, v) => { prefStore.write(k, v); return Promise.resolve(true) })
  globalThis.fetch = vi.fn(async (url) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/watchlists')) return json([])
    if (String(url).startsWith('/api/auth/preferences')) return new Response('', { status: 503 })
    return json({})
  })
})
afterEach(() => { cleanup(); delete globalThis.fetch })

async function mount(groups = { A: 'AAPL', B: 'MSFT', C: null, D: null }) {
  localStorage.setItem('uct.boardKeepAlive', '2')
  localStorage.setItem('uct.boardPremount', '0')
  prefStore.set({
    charts_workspace_layout: JSON.stringify(ONE.layout),
    charts_active_template: JSON.stringify({ id: ONE.id, name: ONE.name, scope: ONE.scope }),
    charts_workspace_groups: JSON.stringify(groups),
  })
  const r = render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  await wait(900)          // the boot's own renders and saves are over
  return r
}
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)) }); await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const counts = () => ({ ...hosts.count })
const layoutSaves = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => JSON.parse(v))
const groupSaves = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v).A)

describe('a layout change for one widget re-renders that host only (the layer keep-alive)', () => {
  test('H1 (red first) an opts write re-renders its own host and no other, and neither does the save that follows', async () => {
    await mount()
    const before = counts()
    expect(before['chart-1'] && before['chart-2'] && before['scan-1'], 'SCENE: three hosts rendered').toBeTruthy()
    setPref.mockClear()
    await act(async () => { hosts.props['chart-1'].onOptsChange({ tf: 'W' }) })
    expect(screen.getByTestId('host-chart-1').textContent, 'CONTROL: the write reached its host').toBe('chart-1:W:A')
    expect(hosts.count['chart-1'], 'CONTROL: its own host rendered again').toBeGreaterThan(before['chart-1'])
    expect(hosts.count['chart-2'], 'a sibling host re-rendered for another widget\'s opts').toBe(before['chart-2'])
    expect(hosts.count['scan-1'], 'a sibling host re-rendered for another widget\'s opts').toBe(before['scan-1'])
    const mid = counts()
    await wait(900)
    expect(layoutSaves().length, 'CONTROL: the board was saved').toBeGreaterThan(0)
    expect(layoutSaves().at(-1).widgets[0].opts.tf).toBe('W')
    expect(counts(), 'the save re-rendered a host').toEqual(mid)
  })

  test('H2 (red first) a timeframe press of one chart re-renders no other host, in the press or after its frame', async () => {
    await mount()
    const before = counts()
    let took = null
    await act(async () => { took = hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    await wait(900)
    expect(took, 'SCENE: the board took the press').toBe(true)
    expect(screen.getByTestId('host-chart-1').textContent, 'CONTROL: the press was written into its chart').toBe('chart-1:W:A')
    expect(hosts.count['chart-2']).toBe(before['chart-2'])
    expect(hosts.count['scan-1']).toBe(before['scan-1'])
  })

  test('H3 a host\'s first handlers still act after the board changed under them', async () => {
    await mount()
    const first2 = hosts.first['chart-2']
    await act(async () => { hosts.props['chart-1'].onOptsChange({ tf: 'W' }) })
    await act(async () => { hosts.props['scan-1'].onOptsChange({ view: 'x' }) })
    expect(hosts.props['chart-2'].onOptsChange, 'the same closure every time the grid is built').toBe(first2.onOptsChange)
    await act(async () => { first2.onOptsChange({ tf: 'M' }) })
    expect(screen.getByTestId('host-chart-2').textContent).toBe('chart-2:M:B')
    expect(screen.getByTestId('host-chart-1').textContent, 'and it wrote over nobody else').toBe('chart-1:W:A')
    await act(async () => { first2.onColorChange('D') })
    expect(screen.getByTestId('host-chart-2').textContent).toBe('chart-2:M:D')
  })

  test('H4 the first onRemove a host was given still removes its widget, and the others stay', async () => {
    await mount()
    await act(async () => { hosts.first['scan-1'].onRemove() })
    expect(screen.queryByTestId('host-scan-1')).toBeNull()
    expect(screen.getByTestId('host-chart-1')).toBeTruthy()
    expect(screen.getByTestId('host-chart-2')).toBeTruthy()
  })
})

describe('cellHandlersFor', () => {
  test('U1 one set per handler object and widget id', () => {
    const h = { onRemove: vi.fn(), onColorChange: vi.fn(), onOptsChange: vi.fn(), onPopOut: vi.fn(), onFloat: vi.fn() }
    const a = cellHandlersFor(h, 'a')
    expect(cellHandlersFor(h, 'a')).toBe(a)
    expect(cellHandlersFor(h, 'b')).not.toBe(a)
    expect(cellHandlersFor({ ...h }, 'a'), 'another handler object has its own').not.toBe(a)
  })
  test('U2 each closure calls what the object holds when it fires, with the widget id first', () => {
    const h = { onRemove: vi.fn(), onColorChange: vi.fn(), onOptsChange: vi.fn(), onPopOut: vi.fn(), onFloat: vi.fn() }
    const a = cellHandlersFor(h, 'a')
    const later = vi.fn()
    h.onOptsChange = later
    a.onOptsChange({ tf: 'W' }); a.onRemove(); a.onColorChange('B'); a.onPopOut(); a.onFloat()
    expect(later).toHaveBeenCalledWith('a', { tf: 'W' })
    expect(h.onRemove).toHaveBeenCalledWith('a')
    expect(h.onColorChange).toHaveBeenCalledWith('a', 'B')
    expect(h.onPopOut).toHaveBeenCalledWith('a')
    expect(h.onFloat).toHaveBeenCalledWith('a')
  })
})

describe('a board commit that dropped a pending ticker save', () => {
  const newLayout = () => document.querySelector('[data-guide="workspace.newLayout"]')
  const openMenu = async () => { await act(async () => { document.querySelector('[data-guide="workspace.layoutsMenuBtn"]').click() }) }
  test('G1 (red first) when the commit fails, the dropped ticker is written: the board put back keeps the last pick', async () => {
    await mount()
    setPref.mockClear()
    knobs.docArmed = true
    knobs.commitFails = true
    await openMenu()
    expect(newLayout(), 'SCENE: New layout is offered').toBeTruthy()
    await act(async () => {
      hosts.ws['chart-1'].setGroupSym('A', 'ZZZ')          // its save is pending (400 ms out)
      newLayout().click()                                  // the commit names the linked tickers: it drops that save
    })
    await wait(50)
    knobs.docArmed = false
    knobs.commitFails = false
    await wait(1200)
    expect(groupSaves(), 'the member\'s last pick on the board put back was never written').toContain('ZZZ')
    expect(groupSaves().filter((s) => s === 'ZZZ').length, 'written once').toBe(1)
  })
  test('G3 (review of #3741) a pick dropped by a history restore is never written by a later commit that fails', async () => {
    await mount()
    await openMenu()
    await act(async () => { document.querySelector('[data-testid="vh-open"]').click() })
    expect(document.querySelector('[data-testid="vh-restore"]'), 'SCENE: the history panel is open').toBeTruthy()
    setPref.mockClear()
    await act(async () => {
      hosts.ws['chart-1'].setGroupSym('A', 'ZZZ')          // pending, inside the save's wait
      document.querySelector('[data-testid="vh-restore"]').click()   // the restore replaces the board and its tickers
    })
    await wait(50)
    knobs.docArmed = true
    knobs.commitFails = true
    if (!newLayout()) await openMenu()
    expect(newLayout(), 'SCENE: New layout is offered').toBeTruthy()
    await act(async () => { newLayout().click() })         // no new pick was made: this commit has nothing to drop
    await wait(50)
    knobs.docArmed = false
    knobs.commitFails = false
    await wait(1200)
    expect(groupSaves(), 'the tickers from before the restore were written to the account').not.toContain('ZZZ')
  })
  test('G4 (review of #3741) the board\u2019s own save writes a pending pick once, not again when its wait ends', async () => {
    await mount()
    expect(typeof agentHost.args?.widgetOps?.persist, 'SCENE: the workspace handed its persist to the Agent host').toBe('function')
    setPref.mockClear()
    let receipt = null
    await act(async () => {
      hosts.ws['chart-1'].setGroupSym('A', 'ZZZ')          // pending, inside the save's wait
      receipt = await agentHost.args.widgetOps.persist({ settle: [] })
    })
    expect(receipt?.ok, 'SCENE: the save went through').toBe(true)
    expect(groupSaves(), 'the save wrote the tickers as they are now').toEqual(['ZZZ'])
    await wait(1500)                                        // past the pick's own wait
    expect(groupSaves(), 'the pick the save already wrote was written a second time').toEqual(['ZZZ'])
  })
  test('G2 CONTROL: the same commit going through writes no older ticker after the new board', async () => {
    await mount()
    setPref.mockClear()
    await openMenu()
    await act(async () => {
      hosts.ws['chart-1'].setGroupSym('A', 'ZZZ')
      newLayout().click()
    })
    await wait(1500)
    expect(groupSaves().length, 'NON-VACUITY: the new board wrote its tickers').toBeGreaterThan(0)
    expect(groupSaves().at(-1), 'the ticker of the board that was left landed over the new one').not.toBe('ZZZ')
  })
})

// AUDIT-2 12-04 (#3915 NO-GO, U5): the Agent Undo's forgetChartTickers is a pending ticker save like a pick, so every reader
// of the pending save (the pagehide / unmount flush, a board commit that drops it and restores it when it fails) writes the
// FORGET's map, never the one before it. Each case first makes a pick pending (its map still holds N:w-chart-1), then
// forgets inside that save's wait: a stale pending ref would write the pick's map and bring N:w-chart-1 back.
describe('a forget of an added chart\'s tickers is the pending ticker save', () => {
  const ADDED = { A: 'AAPL', B: 'MSFT', C: null, D: null, 'N:w-chart-1': 'TSLA', 'N:w-chart-1~t2': 'MU', 'N:w-chart-12': 'META' }
  const groupMaps = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v))
  const pickThenForget = async () => {
    setPref.mockClear()
    await act(async () => {
      hosts.ws['chart-1'].setGroupSym('A', 'ZZZ')                        // a pick, its save pending (400 ms out)
      agentHost.args.widgetOps.forgetChartTickers(['w-chart-1'])         // the Undo's forget, inside that wait
    })
  }
  const expectForgetMap = (maps, why) => {
    expect(maps.length, `${why}: NON-VACUITY, the tickers were written`).toBeGreaterThan(0)
    for (const m of maps) {
      expect(Object.keys(m), `${why}: no write brings the forgotten chart's tickers back`).not.toContain('N:w-chart-1')
      expect(Object.keys(m)).not.toContain('N:w-chart-1~t2')
    }
    expect(maps.at(-1)).toEqual({ A: 'ZZZ', B: 'MSFT', C: null, D: null, 'N:w-chart-12': 'META' })
  }
  test('F1 the page going away before the save is due writes the forget\'s map, once', async () => {
    await mount(ADDED)
    await pickThenForget()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expectForgetMap(groupMaps(), 'pagehide')
    expect(groupMaps().length, 'written once').toBe(1)
    await wait(1200)
    expectForgetMap(groupMaps(), 'pagehide, after the wait')
    expect(groupMaps().length, 'and not again when the wait ends').toBe(1)
  })
  test('F2 leaving the board (unmount) before the save is due writes the forget\'s map, once', async () => {
    const { unmount } = await mount(ADDED)
    await pickThenForget()
    await act(async () => { unmount() })
    expectForgetMap(groupMaps(), 'unmount')
    expect(groupMaps().length, 'written once').toBe(1)
  })
  test('F3 a board commit that drops the forget\'s save and FAILS writes the forget\'s map back, never the one before it', async () => {
    await mount(ADDED)
    const newLayout = () => document.querySelector('[data-guide="workspace.newLayout"]')
    await act(async () => { document.querySelector('[data-guide="workspace.layoutsMenuBtn"]').click() })
    expect(newLayout(), 'SCENE: New layout is offered').toBeTruthy()
    knobs.docArmed = true
    knobs.commitFails = true
    await pickThenForget()
    await act(async () => { newLayout().click() })                        // names the linked tickers: drops the pending save
    await wait(50)
    knobs.docArmed = false
    knobs.commitFails = false
    await wait(1200)
    expectForgetMap(groupMaps(), 'failed commit')
  })
  test('F4 the wait ending writes the forget\'s map, and the pick\'s superseded save never lands', async () => {
    await mount(ADDED)
    await pickThenForget()
    await wait(1200)
    expectForgetMap(groupMaps(), 'the wait')
    expect(groupMaps().length, 'one save').toBe(1)
  })
})
