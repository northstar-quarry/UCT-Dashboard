// app/src/pages/charts/ChartsWorkspace.tfPressSwitch.test.jsx
//
// ─── A TIMEFRAME PRESS AND A BOARD SWITCH INSIDE ONE FRAME (review of #3669, F2 + F3) ──
//
// A press shows on its chart at once and its layout write follows after the frame (tfPressQueue.js). A member can leave
// the board inside that frame (a dock tab, a keyboard shortcut right after the press), and the write that then lands
// must be the LEAVING board's, never the arriving one's:
//   * two saved boards can hold a widget of the SAME id ('chart-1' here), so a late write "by widget id" lands in the
//     other layout's chart and is saved there;
//   * the leaving board must keep the press (layer keep-alive: the board comes back as it was left, on the pressed
//     timeframe with its layout saying so), as it did when the press was a synchronous layout write.
// On the real ChartsWorkspace, each keep mode (the layer keep-alive '2', the production default; off '0', where the grid
// takes the new layout in place):
//   S1 (red first) the arriving board's chart of the same id keeps ITS timeframe, in its layout and in what is saved
//   S2 (red first, layer mode) back on the board that was left: its chart's layout holds the press
//   S3 a hidden board's chart cannot reach the queue: a press there is refused (it writes through its gate, which is shut)
//   S4 CONTROL: with no switch the press lands in the board it was made on, after the frame
import { render, act, cleanup } from '@testing-library/react'
import React from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const hosts = vi.hoisted(() => ({ ws: {}, renders: [] }))
vi.mock('./WidgetHost', async () => {
  const { useBoardHidden } = await import('../../components/chart/boardVisibility')
  const { useWorkspace } = await import('./WorkspaceContext')
  return {
    default: function StubHost({ widget }) {
      const hidden = useBoardHidden()
      const ws = useWorkspace()
      // (the latest instance of an id: in the layer mode two boards can each mount one)
      if (!hidden) hosts.ws[widget.id] = ws
      hosts.wsAll = hosts.wsAll || []
      hosts.wsAll.push({ id: widget.id, hidden, ws })
      hosts.renders.push({ id: widget.id, hidden, tf: widget.opts?.tf ?? null, name: widget.opts?.name ?? null })
      return <div data-testid={`host-${widget.id}`}>{widget.id}</div>
    },
  }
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
// two saved boards whose chart has the SAME widget id, on different timeframes' worth of identity (`name`)
const { ONE, SAME } = vi.hoisted(() => ({
  ONE: { id: 1, name: 'Board One', scope: 'user', groups: null, layout: { widgets: [
    { id: 'chart-1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D', name: 'one' } },
  ], cols: 24 } },
  SAME: { id: 2, name: 'Board Same', scope: 'user', groups: null, layout: { widgets: [
    { id: 'chart-1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D', name: 'same' } },
  ], cols: 24 } },
}))
vi.mock('../../data/barStore/prefetch', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, prefetch: (keys) => Promise.resolve((keys || []).map(() => ({ gen: 1 }))) }
})
vi.mock('../../hooks/useChartLayouts', async () => {
  const NONE = []
  const mine = [ONE, SAME]
  return { default: () => ({ global: NONE, mine, isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }) }
})

import ChartsWorkspace from './ChartsWorkspace'

beforeEach(() => {
  Object.assign(hosts, { ws: {}, renders: [], wsAll: [] })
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

function mount(mode) {
  localStorage.setItem('uct.boardKeepAlive', mode)
  localStorage.setItem('uct.boardPremount', '0')
  prefStore.set({
    charts_workspace_layout: JSON.stringify(ONE.layout),
    charts_active_template: JSON.stringify({ id: ONE.id, name: ONE.name, scope: ONE.scope }),
    charts_workspace_groups: JSON.stringify({ A: 'AAPL', B: 'MSFT', C: null, D: null }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const dockButton = (name) => [...document.querySelectorAll('[role="toolbar"][aria-label="Saved layouts"] button')].find(b => b.textContent.trim() === name) || null
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const frames = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 350)) }); await settle() }
const go = async (name) => { await act(async () => { dockButton(name).click() }); await settle() }
const shown = (name) => [...hosts.renders].reverse().find((r) => r.id === 'chart-1' && !r.hidden && r.name === name) || null
const savedLayouts = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => JSON.parse(v).widgets[0].opts)

describe.each([['2', 'the layer keep-alive'], ['0', 'keep-alive off']])('a press, then a board switch inside its frame (uct.boardKeepAlive=%s: %s)', (mode) => {
  test('S1 the arriving board\'s chart of the same id keeps its own timeframe', async () => {
    mount(mode)
    await settle()
    expect(shown('one')?.tf, 'SCENE: board one is in front on D').toBe('D')
    let took = null
    await act(async () => {
      took = hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      dockButton('Board Same').click()
    })
    await frames()
    expect(took, 'SCENE: the board in front did not take the press').toBe(true)
    expect(shown('same'), 'SCENE: the other board never came to the front').toBeTruthy()
    expect(shown('same').tf, 'a press made on one board was written into another board\'s chart of the same id').toBe('D')
    await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
    expect(savedLayouts().filter((o) => o.name === 'same' && o.tf !== 'D'), 'and saved there').toEqual([])
  })

  if (mode === '2') {
    test('S2 back on the board that was left, its chart\'s layout holds the press', async () => {
      mount(mode)
      await settle()
      await act(async () => {
        hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
        dockButton('Board Same').click()
      })
      await frames()
      await go('Board One')
      await frames()
      expect(shown('one')?.tf, 'the board that was left lost the press made on it').toBe('W')
    })

    test('S3 a hidden board\'s chart cannot reach the queue', async () => {
      mount(mode)
      await settle()
      const oneWs = hosts.ws['chart-1']
      await go('Board Same')
      await frames()
      let took = null
      await act(async () => { took = oneWs.pressChartTf('chart-1', 'main', 'D', 'W') })
      await frames()
      expect(took, 'a hidden board\'s press was queued against the board in front').toBe(false)
      expect(shown('same').tf).toBe('D')
    })
  }

  test('S4 CONTROL: with no switch the press lands in its own board after the frame', async () => {
    mount(mode)
    await settle()
    await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    expect(shown('one').tf, 'the layout was written inside the press').toBe('D')
    await frames()
    expect(shown('one').tf).toBe('W')
    await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
    expect(savedLayouts().at(-1)).toMatchObject({ name: 'one', tf: 'W' })
  })
})
