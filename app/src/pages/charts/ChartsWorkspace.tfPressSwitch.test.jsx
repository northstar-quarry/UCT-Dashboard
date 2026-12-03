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
// (2026-12-03) the press's layout write is rendered in the press's IDLE SLOT (tfIdle.js), which can come up to 250 ms
// later. With that slot held here (`knobs.holdIdle`: what waits in it does not run until the test says so):
//   S20 (red first: a settle that does not render the written presses) a press written after its frame, a switch before
//       its render: the arriving board's chart of the same id keeps its timeframe, the board that was left keeps the press
//       (S20b, layer mode: and shows it again on the way back)
//   S21 (red first: `layoutRef` taken from the render alone) an urgent write of the board between the press's write and
//       its render, then the page goes away: what is saved holds the press
//   S22 (red first against a transition) the press, its write and its render start no transition (React renders every
//       pending transition lane together: one would hold the double buffer's re-target commit)
import { render, act, cleanup } from '@testing-library/react'
import React from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const hosts = vi.hoisted(() => ({ ws: {}, renders: [] }))
const namedSaves = vi.hoisted(() => [])
const knobs = vi.hoisted(() => ({ refreshFails: false, paint: new Set(), docArmed: false, commitFails: false, holdIdle: false, held: [], tx: 0 }))
// (S20, S21) the press's idle slot, held while `knobs.holdIdle`, run by the test
vi.mock('./tfIdle', async (importOriginal) => {
  const orig = await importOriginal()
  return {
    ...orig,
    afterIdle: (fn) => {
      if (!knobs.holdIdle) return orig.afterIdle(fn)
      const rec = { fn }
      knobs.held.push(rec)
      return () => { const i = knobs.held.indexOf(rec); if (i < 0) return false; knobs.held.splice(i, 1); return true }
    },
  }
})
// (S22) the transitions started
vi.mock('react', async (importOriginal) => {
  const orig = await importOriginal()
  const startTransition = (fn) => { knobs.tx++; return orig.startTransition(fn) }
  return { ...orig, startTransition, default: { ...orig, startTransition } }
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
  const { useBoardHidden } = await import('../../components/chart/boardVisibility')
  const { useWorkspace } = await import('./WorkspaceContext')
  const { usePressedTf } = await import('./widgets/usePressedTf')
  return {
    default: function StubHost({ widget, onOptsChange }) {
      const hidden = useBoardHidden()
      const ws = useWorkspace()
      // the chart's REAL press hook on this host's own workspace and option writer
      const { tf: shownTf, setTf } = usePressedTf({ opts: widget.opts, tfKey: 'main', chartId: widget.id, onOptsChange, pressChartTf: ws.pressChartTf })
      if (!hidden) hosts.press = { ...(hosts.press || {}), [widget.id]: setTf }
      if (!hidden) hosts.write = { ...(hosts.write || {}), [widget.id]: (patch) => onOptsChange({ ...(widget.opts || {}), ...patch }) }
      hosts.shownTf = { ...(hosts.shownTf || {}), [widget.id]: shownTf }
      // (the latest instance of an id: in the layer mode two boards can each mount one)
      if (!hidden) hosts.ws[widget.id] = ws
      hosts.wsAll = hosts.wsAll || []
      hosts.wsAll.push({ id: widget.id, hidden, ws })
      hosts.renders.push({ id: widget.id, hidden, tf: widget.opts?.tf ?? null, name: widget.opts?.name ?? null, queue: ws.pressChartTf })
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
  return { default: () => ({ global: NONE, mine, isLoading: false, saveLayout: async (row) => { namedSaves.push(JSON.parse(JSON.stringify(row))); return {} }, deleteLayout: async () => {}, refresh: () => {} }) }
})

import ChartsWorkspace from './ChartsWorkspace'

beforeEach(() => {
  Object.assign(hosts, { ws: {}, renders: [], wsAll: [] })
  namedSaves.length = 0
  knobs.refreshFails = false
  knobs.docArmed = false
  knobs.commitFails = false
  knobs.paint.clear()
  knobs.holdIdle = false
  knobs.held.length = 0
  knobs.tx = 0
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

function mount(mode, { moved = false } = {}) {
  localStorage.setItem('uct.boardKeepAlive', mode)
  localStorage.setItem('uct.boardPremount', '0')
  prefStore.set({
    // `moved`: the board on screen is not the saved layout's ARRANGEMENT (a widget was resized), which is what makes a
    // switch save the layout being left (a timeframe alone is not part of the arrangement's signature)
    charts_workspace_layout: JSON.stringify(moved ? { ...ONE.layout, widgets: ONE.layout.widgets.map((w) => ({ ...w, w: 10 })) } : ONE.layout),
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

describe.each([['2', 'the layer keep-alive'], ['1', 'the activity keep-alive'], ['0', 'keep-alive off']])('a press, then a board switch inside its frame (uct.boardKeepAlive=%s: %s)', (mode) => {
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
  // (review of #3669, N2) the press is the LEAVING layout's, and the switch arms no save of the board being left.
  // The switch saves the layout being left when its ARRANGEMENT is unsaved (here: a resized widget); the save must then
  // carry the press, as it did when a press wrote the layout at once.
  test('S5 (N2) the layout that was left is saved WITH the press, and the last board save is the arriving board', async () => {
    mount(mode, { moved: true })
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })   // (the resize's own auto-save has gone)
    setPref.mockClear()
    namedSaves.length = 0
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      dockButton('Board Same').click()
    })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    const one = namedSaves.filter((r) => r.name === 'Board One')
    expect(one.length, 'SCENE: the layout being left was never saved').toBeGreaterThan(0)
    expect(one.at(-1).layout.widgets[0].opts, 'the layout that was left was saved without the press made on it').toMatchObject({ name: 'one', tf: 'W' })
    expect(namedSaves.filter((r) => r.name === 'Board Same' && r.layout.widgets[0].opts.name !== 'same'), 'the board that was left was written into the arriving layout').toEqual([])
    expect(savedLayouts().length, 'SCENE: no board save at all').toBeGreaterThan(0)
    expect(savedLayouts().at(-1).name, 'the LAST board save is the board that was left: a reload shows it under the arriving tab').toBe('same')
  })

  test('S9 (N2) a saved board, a press, a switch inside its frame: no save of the board that was left follows the switch', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      dockButton('Board Same').click()
    })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(shown('same'), 'SCENE: the other board never came to the front').toBeTruthy()
    expect(savedLayouts().length, 'SCENE: the switch saved no board').toBeGreaterThan(0)
    expect(savedLayouts().at(-1).name, 'a save of the board that was left landed after the switch').toBe('same')
  })

  test('S6 (N2 control) a press whose frame passed, then a switch: the same two facts', async () => {
    mount(mode, { moved: true })
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })   // (the resize's own auto-save has gone)
    setPref.mockClear()
    namedSaves.length = 0
    await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    await frames()
    await go('Board Same')
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(namedSaves.filter((r) => r.name === 'Board One').at(-1)?.layout.widgets[0].opts).toMatchObject({ name: 'one', tf: 'W' })
    expect(savedLayouts().at(-1).name).toBe('same')
  })

  // (review of #3669, N1) a popped-out board owns its widgets: the main board's queue is not theirs
  const popOut = async () => {
    await act(async () => { document.querySelector('[data-guide="workspace.layoutsMenuBtn"]').click() })
    await act(async () => { document.querySelector('[data-guide="workspace.popOutLayout"]').click() })
    await settle()
  }
  test('S7 (N1) a popped-out board\'s chart gets no board queue, and the board refuses a chart it does not hold', async () => {
    mount(mode)
    await settle()
    const mainWs = hosts.ws['chart-1']
    expect(typeof hosts.renders.at(-1).queue, 'SCENE: the main board\'s chart has the queue').toBe('function')
    await popOut()
    const popped = document.querySelector('[data-testid="popped"] [data-testid="host-chart-1"]')
    expect(popped, 'SCENE: the board was not popped out').toBeTruthy()
    expect(hosts.renders.at(-1).queue, 'a popped-out board\'s chart was handed the main board\'s queue').toBe(null)
    // belt and braces: the main board no longer holds chart-1, so its queue takes no press for it
    setPref.mockClear()
    let took = null
    await act(async () => { took = mainWs.pressChartTf('chart-1', 'main', 'D', 'W') })
    await frames()
    expect(took, 'the board queued a press for a chart that is not in its layout').toBe(false)
  })

  const paintNow = () => { const n = knobs.paint.size; [...knobs.paint].forEach((r) => r.run()); return n }
  const stillWaiting = () => hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') === 'merged'
  const openMenu = async () => { await act(async () => { document.querySelector('[data-guide="workspace.layoutsMenuBtn"]').click() }) }

  test('S8 a press, then a pop-out inside its frame: the press goes with its chart', async () => {
    mount(mode)
    await settle()
    await openMenu()
    let waiting = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      waiting = stillWaiting()
      document.querySelector('[data-guide="workspace.popOutLayout"]').click()
    })
    await frames()
    expect(waiting, 'SCENE: the press had already been written when the board was popped out').toBe(true)
    const last = [...hosts.renders].reverse().find((r) => r.id === 'chart-1')
    expect(document.querySelector('[data-testid="popped"] [data-testid="host-chart-1"]'), 'SCENE: not popped').toBeTruthy()
    expect(last.tf, 'the popped-out chart lost the press made just before the pop-out').toBe('W')
  })

  test('S15 (N1) a real press inside a popped-out board is stored in THAT board, and the main board saves nothing of it', async () => {
    mount(mode)
    await settle()
    await popOut()
    setPref.mockClear()
    let changed = null
    await act(async () => { changed = hosts.press['chart-1']('W') })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
    expect(changed).toBe(true)
    const last = [...hosts.renders].reverse().find((r) => r.id === 'chart-1')
    expect(last.queue, 'SCENE: the popped chart had the board queue').toBe(null)
    expect(last.tf, 'the popped-out board\'s own widget never took the press').toBe('W')
    // (the popped board's widgets are what PoppedLayout hands `onWidgetsChange`, the board's trackPoppedBoard, in the
    // same commit: ChartsWorkspace.deskRecovery.test.jsx holds that the record follows them)
    expect(setPref.mock.calls.filter(([k, v]) => k === 'charts_workspace_layout' && String(v).includes('"tf":"W"')), 'the press was saved into the main board').toEqual([])
  })

  // (third review, R1) the press's write has run after its frame, React has not rendered it yet, and the member acts
  test('S10 (R1) written and not yet rendered, then a switch: the layout that was left is saved with the press', async () => {
    mount(mode, { moved: true })
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    namedSaves.length = 0
    let ran = 0, waiting = null, shownAtClick = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      ran = paintNow()
      waiting = stillWaiting()                      // (a second press of the same timeframe: 'merged' only if still queued)
      shownAtClick = shown('one')?.tf
      dockButton('Board Same').click()
    })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(ran, 'SCENE: nothing was waiting for the frame').toBeGreaterThan(0)
    expect(waiting, 'SCENE: the press was still in the queue at the click').toBe(false)
    expect(shownAtClick, 'SCENE: React had already rendered the press at the click').toBe('D')
    expect(namedSaves.filter((r) => r.name === 'Board One').at(-1)?.layout.widgets[0].opts, 'the layout that was left was saved without the press').toMatchObject({ name: 'one', tf: 'W' })
    expect(savedLayouts().at(-1).name, 'a save of the board that was left landed after the switch').toBe('same')
  })

  test('S10b (R1) the same on a saved board: no save of the board that was left follows the switch', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    let ran = 0, waiting = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      ran = paintNow()
      waiting = stillWaiting()
      dockButton('Board Same').click()
    })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(ran).toBeGreaterThan(0)
    expect(waiting, 'SCENE: the press was still in the queue at the click').toBe(false)
    expect(savedLayouts().length, 'SCENE: the switch saved no board').toBeGreaterThan(0)
    expect(savedLayouts().at(-1).name, 'a save of the board that was left landed after the switch').toBe('same')
  })

  test('S14 (R3) a press, then a switch whose write fails: the board put back is saved with the press', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    knobs.docArmed = true
    knobs.commitFails = true
    let waiting = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      waiting = stillWaiting()
      dockButton('Board Same').click()
    })
    await settle()
    await settle()
    knobs.docArmed = false          // (the board's own save goes through the preference write this file records)
    knobs.commitFails = false
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(waiting, 'SCENE: the press was not waiting at the click').toBe(true)
    const front = [...hosts.renders].reverse().find((r) => r.id === 'chart-1' && !r.hidden)
    // (the activity keep-alive renders a kept board without this stub's hidden flag: the save below is the fact there)
    if (mode !== '1') expect(front, 'SCENE: the board was not put back').toMatchObject({ name: 'one', tf: 'W' })
    expect(savedLayouts().at(-1), 'the board put back shows the press and nothing saved it').toMatchObject({ name: 'one', tf: 'W' })
  })

  test('S14c (R3 control) a switch whose write fails with NO press: nothing saves the board put back', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    knobs.docArmed = true
    knobs.commitFails = true
    await act(async () => { dockButton('Board Same').click() })
    await settle()
    await settle()
    knobs.docArmed = false
    knobs.commitFails = false
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(savedLayouts(), 'a failed switch saved the board it put back, with no press to save').toEqual([])
  })

  test('S11 (R1) written and not yet rendered, then the page goes away: the save that leaves holds the press', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    let ran = 0, atHide = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      ran = paintNow()
      window.dispatchEvent(new Event('pagehide'))
      atHide = savedLayouts().slice()
    })
    expect(ran).toBeGreaterThan(0)
    expect(atHide.at(-1), 'the page went away and the press was not in the save sent').toMatchObject({ name: 'one', tf: 'W' })
  })

  test('S12 (N2) a press, then New layout inside its frame: the layout that was left is saved with the press', async () => {
    mount(mode, { moved: true })
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    await openMenu()
    namedSaves.length = 0
    let waiting = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      waiting = stillWaiting()
      document.querySelector('[data-guide="workspace.newLayout"]').click()
    })
    await frames()
    expect(waiting, 'SCENE: the press was not waiting at the click').toBe(true)
    expect(namedSaves.filter((r) => r.name === 'Board One').at(-1)?.layout.widgets[0].opts, 'the layout that was left was saved without the press').toMatchObject({ name: 'one', tf: 'W' })
  })

  test('S13 (N2) a press, then a version restore that cannot reload the board: no save of the replaced board follows', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    await openMenu()
    await act(async () => { document.querySelector('[data-testid="vh-open"]').click() })
    expect(document.querySelector('[data-testid="vh-restore"]'), 'SCENE: the history panel is not open').toBeTruthy()
    knobs.refreshFails = true
    setPref.mockClear()
    let waiting = null
    await act(async () => {
      hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W')
      waiting = stillWaiting()
      document.querySelector('[data-testid="vh-restore"]').click()
    })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(waiting, 'SCENE: the press was not waiting at the click').toBe(true)
    expect(savedLayouts(), 'the board the server no longer holds was saved over the restored version').toEqual([])
  })
})


// (2026-12-03) the press's layout write is rendered in an idle slot: what may happen between that write and its render
describe.each([['2', 'the layer keep-alive'], ['0', 'keep-alive off']])('a press whose render waits for its idle slot (uct.boardKeepAlive=%s: %s)', (mode) => {
  const runPaint = async () => { await act(async () => { for (const rec of [...knobs.paint]) rec.run() }) }
  const runIdle = async () => { await act(async () => { for (const rec of knobs.held.splice(0)) rec.fn() }) }

  test('S20 a switch before the press\'s render: the arriving board keeps its own timeframe, the board left keeps the press', async () => {
    mount(mode, { moved: true })
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    namedSaves.length = 0
    knobs.holdIdle = true
    await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    await runPaint()
    expect(knobs.held.length, 'SCENE: the press\'s render is not waiting for its idle slot').toBeGreaterThan(0)
    expect(shown('one')?.tf, 'SCENE: the press rendered before the switch').toBe('D')
    await go('Board Same')
    // the idle slot comes after the switch
    knobs.holdIdle = false
    await runIdle()
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
    expect(shown('same'), 'SCENE: the other board never came to the front').toBeTruthy()
    expect(shown('same').tf, 'a press written on one board landed in another board\'s chart of the same id').toBe('D')
    expect(savedLayouts().filter((o) => o.name === 'same' && o.tf !== 'D'), 'and was saved there').toEqual([])
    expect(namedSaves.filter((r) => r.name === 'Board One').at(-1)?.layout.widgets[0].opts, 'the board that was left was saved without its press').toMatchObject({ name: 'one', tf: 'W' })
  })

  if (mode === '2') {
    // (not `moved`: a moved board is not the saved arrangement, so its return mounts the template afresh, which this
    // harness's layouts hook holds at D)
    test('S20b a switch before the press's render, then back: the board that was left shows its press', async () => {
      mount(mode)
      await settle()
      knobs.holdIdle = true
      await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
      await runPaint()
      expect(knobs.held.length, 'SCENE: the press's render is not waiting for its idle slot').toBeGreaterThan(0)
      expect(shown('one')?.tf, 'SCENE: the press rendered before the switch').toBe('D')
      await go('Board Same')
      knobs.holdIdle = false
      await runIdle()
      await frames()
      expect(shown('same')?.tf, 'the press landed in the arriving board').toBe('D')
      await go('Board One')
      await frames()
      expect(shown('one')?.tf, 'back on the board that was left, its press is gone').toBe('W')
    })
  }

  test('S21 an urgent write of the board before the press\'s render, then the page goes away: the save holds the press', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    setPref.mockClear()
    knobs.holdIdle = true
    await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    await runPaint()
    expect(knobs.held.length, 'SCENE: the press\'s render is not waiting for its idle slot').toBeGreaterThan(0)
    // another option of the same chart, written from the options the board shows (still D)
    await act(async () => { hosts.write['chart-1']({ dock: 'x' }) })
    expect(shown('one')?.tf, 'SCENE: the urgent write rendered the press').toBe('D')
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(savedLayouts().length, 'SCENE: nothing was saved when the page went away').toBeGreaterThan(0)
    expect(savedLayouts().at(-1), 'the page went away and what was saved lost the press').toMatchObject({ name: 'one', tf: 'W', dock: 'x' })
  })

  test('S22 the press, its write and its render start no transition', async () => {
    mount(mode)
    await settle()
    await act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    const tx0 = knobs.tx
    await act(async () => { hosts.ws['chart-1'].pressChartTf('chart-1', 'main', 'D', 'W') })
    await frames()
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(shown('one')?.tf, 'NON-VACUITY: the press never rendered').toBe('W')
    expect(knobs.tx - tx0, 'a timeframe press started a transition (it would join the double buffer\'s re-target)').toBe(0)
  })
})
