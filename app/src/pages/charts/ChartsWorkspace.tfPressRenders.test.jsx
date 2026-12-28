// app/src/pages/charts/ChartsWorkspace.tfPressRenders.test.jsx
//
// ─── A TIMEFRAME PRESS RE-RENDERS THE CHART THAT WAS PRESSED, NOT THE BOARD (2026-12-02) ──
//
// Cloud rig census 2026-12-02: a timeframe press's key task was 83 ms at the median and about 50 ms of it was the whole
// board re-rendering: the timeframe was board layout state (`opts.tf`), every widget host got a new `onOptsChange` each
// render, and the groups' timeframes (`groupTfs`, `groupTfSets`) were board state inside the workspace value.
//
// On the real ChartsWorkspace (the widget host stubbed with a chart that uses the real `usePressedTf`, publishes its
// timeframe and reads its own group's set as ChartWidget does):
//   T1 (red first) the press shows the new timeframe on its chart with NO render of the board, a widget host, a widget
//      that reads the groups' timeframes or one that reads nothing
//   T2 (red first) after the frame: the layout holds the new timeframe (`opts.tf`, the one stored authority, and the
//      save is asked), and the reader shows it
//   T5 (red first) a group's timeframe alone re-renders only the widgets whose render reads it
//   T4 an options write made from before the press, landing after it, does not lose the press
// Review of #3669:
//   T6 (red first, F6) a group's timeframe set changing re-renders only the charts of THAT group: a
//      chart of another colour group renders nothing (the stub reads the set as ChartWidget does, `useGroupTfSet`), and
//      ChartWidget's source never takes `groupTfSets` / `groupTfs` off the workspace value in its render
//   T7 (red first, F2) another writer moves the stored timeframe inside the press's frame: the press never writes over it
//   T8 (red first, B) an options write dispatched before the press's write is applied is kept: only `tf` is patched
//   T9 (red first, F4) the page is hidden or closed inside the frame: the layout holds the press AND its save has left,
//      with no wait for the frame or the 500 ms save window
import { readFileSync } from 'node:fs'
import { render, screen, act } from '@testing-library/react'
import { useEffect, useId } from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const N = vi.hoisted(() => ({ board: 0, host: 0, chart: 0, chartOf: {}, reader: 0, nonReader: 0, lastOpts: null, optsOf: {} }))
vi.mock('./useExtraGroupsEnabled', async (orig) => {
  const m = await orig()
  // the board's render counter: ChartsWorkspaceBoard calls this hook once per render of its body
  return { ...m, default: (...a) => { N.board++; return m.default(...a) } }
})
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  const { usePressedTf } = await import('./widgets/usePressedTf')
  const { useGroupTfSet } = await import('./groupTfStore')
  const { memo, useRef, useState } = await import('react')
  function ChartBody({ widget, onOptsChange }) {
    const ws = useWorkspace()
    const { setGroupTf, registerGroupTf, pressChartTf } = ws
    const tfSet = useGroupTfSet(ws, widget.color)   // (as ChartWidget reads it)
    const { tf, setTf } = usePressedTf({ opts: widget.opts, tfKey: 'main', chartId: widget.id, onOptsChange, pressChartTf })
    const id = useId()
    useEffect(() => { setGroupTf?.(widget.color, tf) }, [widget.color, tf, setGroupTf])
    useEffect(() => registerGroupTf?.(widget.color, id, tf), [widget.color, id, tf, registerGroupTf])
    N.chart++
    N.chartOf[widget.id] = (N.chartOf[widget.id] || 0) + 1
    N.optsOf[widget.id] = widget.opts
    if (widget.id === 'w1') N.lastOpts = widget.opts
    const t = widget.id === 'w1' ? '' : `-${widget.id}`
    return (
      <>
        <span data-testid={`chart-tf${t}`}>{tf}</span>
        <span data-testid={`chart-set${t}`}>{(tfSet || []).join(',')}</span>
        <button data-testid={`press-W${t}`} onClick={() => setTf('W')}>W</button>
        <button data-testid={`other-write${t}`} onClick={() => onOptsChange({ ...(widget.opts || {}), dock: 'x' })}>dock</button>
        <button data-testid={`add-set-60${t}`} onClick={() => registerGroupTf(widget.color, 'another-chart', '60')}>60</button>
        <button data-testid={`other-tf-M${t}`} onClick={() => onOptsChange({ ...(widget.opts || {}), tf: 'M' })}>M</button>
        <button data-testid={`canvas-write${t}`} onClick={() => onOptsChange({ ...(widget.opts || {}), settings: { background: '#123456' } })}>bg</button>
      </>
    )
  }
  function Reader({ color }) {
    const { groupTfs, groupTfSets } = useWorkspace()
    N.reader++
    return <span data-testid="list-tf">{`${groupTfs[color]}|${(groupTfSets[color] || []).join(',')}`}</span>
  }
  function NonReader({ color }) {
    const ws = useWorkspace()
    N.nonReader++
    return <button data-testid="publish-5" onClick={() => ws.setGroupTf(color, '5')}>5</button>
  }
  // (as WidgetHost's body: memoized on its widget, with a writer that is stable for the host's life)
  const Chart = memo(ChartBody, (a, b) => a.widget === b.widget)
  function StubHost({ widget, onOptsChange }) {
    N.host++
    const ref = useRef(onOptsChange)
    ref.current = onOptsChange
    const [write] = useState(() => (o) => ref.current(o))
    if (widget.id !== 'w1') return <div><Chart widget={widget} onOptsChange={write} /></div>
    return <div><Chart widget={widget} onOptsChange={write} /><Reader color={widget.color} /><NonReader color={widget.color} /></div>
  }
  return { default: StubHost }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div>MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div>GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div>MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }) => <div data-testid="rgl-responsive">{children}</div>,
  WidthProvider: (C) => C,
}))
const setPref = vi.fn()
const setPrefMerged = vi.fn()
let mockPrefs = {}
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref, setPrefMerged, loading: false }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
  refreshPreferences: vi.fn(),
  whenWritesSettle: () => Promise.resolve(),
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { __setPressSwitchForTests } from '../../components/chart/pressSwitch'

const BOARD = JSON.stringify({ widgets: [
  { id: 'w1', type: 'chart', color: 'C', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
  { id: 'w2', type: 'chart', color: 'B', x: 12, y: 0, w: 12, h: 20, opts: { tf: '5' } },
], cols: 24, version: 1 })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  setPref.mockReset()
  localStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  mockPrefs = { charts_workspace_layout: BOARD, charts_workspace_groups: JSON.stringify({ A: null, B: null, C: 'AAA', D: null }) }
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
  Object.assign(N, { board: 0, host: 0, chart: 0, chartOf: {}, reader: 0, nonReader: 0, lastOpts: null, optsOf: {} })
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  __setPressSwitchForTests('tfOnePass', null)
  window.history.replaceState({}, '', '/')
})

function mount() {
  window.history.replaceState({}, '', '/charts')
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  act(() => { vi.advanceTimersByTime(600) })
  expect(screen.getByTestId('chart-tf').textContent).toBe('D')
  expect(screen.getByTestId('list-tf').textContent).toBe('D|D')
  expect(screen.getByTestId('chart-tf-w2').textContent).toBe('5')
  expect(N.board, 'the board mounted').toBeGreaterThan(0)
}
const savedTf = () => {
  const call = [...setPref.mock.calls].reverse().find(([k]) => k === 'charts_workspace_layout')
  return call ? JSON.parse(call[1]).widgets[0].opts.tf : null
}
const savedOpts = () => {
  const call = [...setPref.mock.calls].reverse().find(([k]) => k === 'charts_workspace_layout')
  return call ? JSON.parse(call[1]).widgets[0].opts : null
}

describe('a timeframe press on the board', () => {
  test('T1 the press re-renders its chart, and not the board, the hosts, a timeframe reader or a non-reader', () => {
    __setPressSwitchForTests('tfOnePass', true)   // (for the last claim alone; the others hold on both settings, T1b)
    mount()
    const before = { ...N }
    act(() => { screen.getByTestId('press-W').click() })
    expect(screen.getByTestId('chart-tf').textContent, 'the press did not show at once').toBe('W')
    expect(N.board - before.board, 'board renders in the press').toBe(0)
    expect(N.host - before.host, 'widget-host renders in the press').toBe(0)
    expect(N.reader - before.reader, 'renders of a widget that reads the groups\' timeframes, in the press').toBe(0)
    expect(N.nonReader - before.nonReader, 'renders of a widget that reads no timeframe').toBe(0)
    expect(N.lastOpts.tf, 'the layout was written inside the press').toBe('D')
    // (2026-12-28, red first; press design B item 7) ...and that chart renders ONCE: its own set of timeframes, moved by its own
    // registration in the press's effects, is told to it after the paint, never read back by React inside the press
    expect(N.chart - before.chart, 'renders of the pressed chart inside the press').toBe(1)
  })

  test('T1b SWITCH uct.press.tfOnePass off: the same, but the pressed chart reads its own registration back and renders twice, as before', () => {
    __setPressSwitchForTests('tfOnePass', false)
    mount()
    const before = { ...N }
    act(() => { screen.getByTestId('press-W').click() })
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    expect([N.board - before.board, N.host - before.host, N.reader - before.reader, N.nonReader - before.nonReader]).toEqual([0, 0, 0, 0])
    expect(N.chart - before.chart).toBe(2)
  })

  test('T2 after the frame the layout holds the timeframe, the save is asked, and the reader shows it', () => {
    mount()
    act(() => { screen.getByTestId('press-W').click() })
    const before = { ...N }
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts.tf, 'opts.tf, the one stored authority, never took the press').toBe('W')
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    expect(screen.getByTestId('list-tf').textContent, 'a linked list never heard of the timeframe').toBe('W|W')
    expect(N.nonReader - before.nonReader <= N.board - before.board, 'a non-reader re-rendered for the timeframe alone').toBe(true)
    act(() => { vi.advanceTimersByTime(1500) })
    expect(savedTf(), 'the press was never saved').toBe('W')
  })

  test('T5 a group\'s timeframe alone re-renders the widgets that read it, after the frame, and nothing else', () => {
    mount()
    const before = { ...N }
    act(() => { screen.getByTestId('publish-5').click() })
    expect(N.reader - before.reader, 'a reader was told inside the press').toBe(0)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByTestId('list-tf').textContent).toBe('5|D')
    expect(N.reader - before.reader).toBe(1)
    expect(N.board - before.board, 'board renders for a group timeframe').toBe(0)
    expect(N.host - before.host, 'widget-host renders for a group timeframe').toBe(0)
    expect(N.nonReader - before.nonReader, 'renders of a widget that reads no timeframe').toBe(0)
    expect(N.chart - before.chart, 'renders of a chart that only publishes its timeframe').toBe(0)
  })

  test('T4 an options write made from before the press, landing after it, does not lose the press', () => {
    mount()
    // the press, then (inside the same frame) a write that spreads the options as they were BEFORE it
    act(() => { screen.getByTestId('press-W').click(); screen.getByTestId('other-write').click() })
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts, 'the press or the other write was lost').toMatchObject({ tf: 'W', dock: 'x' })
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
  })

  test('T6 (F6) after the frame only the charts whose own group\'s set changed re-render', () => {
    mount()
    expect(screen.getByTestId('chart-set').textContent).toBe('D')
    expect(screen.getByTestId('chart-set-w2').textContent).toBe('5')
    // colour C gains a timeframe (another chart of that group registers one): the registry republishes EVERY colour's
    // array, and no layout is written, so the store's readers are all that can render
    const before = { ...N.chartOf, board: N.board }
    act(() => { screen.getByTestId('add-set-60').click() })
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByTestId('chart-set').textContent, 'NON-VACUITY: the chart of the group whose set changed never followed').toBe('60,D')
    expect(N.board - before.board, 'SCENE: the board rendered, so a chart render proves nothing').toBe(0)
    expect(N.chartOf.w2 - before.w2, 'renders of a chart of ANOTHER colour group for this set change').toBe(0)
    // ...and a group timeframe published alone (no set changes) renders no chart
    const mid = { ...N.chartOf }
    act(() => { screen.getByTestId('publish-5').click() })
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.chartOf.w1 - mid.w1, 'renders of a chart for a group timeframe that is not a set change').toBe(0)
    expect(N.chartOf.w2 - mid.w2).toBe(0)
  })

  test('T6 (F6) ChartWidget never takes the groups\' timeframes off the workspace value in its render', () => {
    const src = readFileSync('src/pages/charts/widgets/ChartWidget.jsx', 'utf8')
    const head = src.slice(src.indexOf('export default function ChartWidget('))
    const destructure = head.slice(head.indexOf('const {'), head.indexOf('} = ws'))
    expect(destructure.length, 'the workspace destructure was not found: this rail reads nothing').toBeGreaterThan(200)
    expect(/\bgroupTfSets\b|\bgroupTfs\b/.test(destructure), 'a workspace timeframe read in every chart\'s render').toBe(false)
    expect(/ws\.groupTfSets|ws\.groupTfs\b/.test(src), 'a workspace timeframe read in ChartWidget').toBe(false)
    expect(src.includes('useGroupTfSet(ws, activeColor)')).toBe(true)
  })

  test('T7 (F2) another writer moves the stored timeframe inside the frame: the press never writes over it', () => {
    mount()
    act(() => { screen.getByTestId('press-W').click(); screen.getByTestId('other-tf-M').click() })
    expect(screen.getByTestId('chart-tf').textContent, 'the stored timeframe did not win at once').toBe('M')
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts.tf, 'the press wrote over a newer stored timeframe').toBe('M')
    expect(screen.getByTestId('chart-tf').textContent).toBe('M')
    act(() => { vi.advanceTimersByTime(1500) })
    expect(savedTf()).toBe('M')
  })

  test('T8 (B) an options write dispatched before the press\'s write is applied is kept', () => {
    mount()
    // the press, another option's write, and the frame, all before the board renders again
    act(() => { screen.getByTestId('press-W').click(); screen.getByTestId('other-write').click(); vi.advanceTimersByTime(300) })
    expect(N.lastOpts, 'the press\'s write restated the options it was made from').toMatchObject({ tf: 'W', dock: 'x' })
    expect(N.optsOf.w2, 'another widget was touched').toEqual({ tf: '5' })
  })

  test.each([['pagehide', () => window.dispatchEvent(new Event('pagehide'))], ['visibilitychange', () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }]])('T9 (F4) the page goes away inside the frame (%s): the press is in the layout and its save has left', (_name, leave) => {
    mount()
    setPref.mockClear()
    try {
      act(() => { screen.getByTestId('press-W').click() })
      expect(savedTf(), 'NON-VACUITY: the save had already left').toBeNull()
      act(() => { leave() })
      expect(savedTf(), 'a press made just before the page went away was not saved').toBe('W')
      expect(savedOpts()).toEqual({ tf: 'W' })
      expect(N.lastOpts.tf).toBe('W')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').length, 'the same layout was saved twice').toBe(1)
    } finally {
      delete document.visibilityState
    }
  })

  test('T9 (F4) the page event with nothing pending sends nothing', () => {
    mount()
    act(() => { vi.advanceTimersByTime(2000) })
    setPref.mockClear()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').length).toBe(0)
  })

  // ⚡ (2026-12-02, cloud rig 46967344880: ~130 ms of board-wide render a press at 4x CPU, after the frame) the press's
  // layout write changes no widget's chrome, so the workspace value holds: a widget that reads the workspace and whose
  // own widget did not change (w2, memoized on its widget like WidgetHost's body) renders nothing
  test('T10 (red first) after the frame the workspace value holds: a widget of another chart renders nothing', () => {
    mount()
    act(() => { vi.advanceTimersByTime(2000) })
    const before = { ...N, chartOf: { ...N.chartOf } }
    act(() => { screen.getByTestId('press-W').click() })
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts.tf, 'NON-VACUITY: the layout write never landed').toBe('W')
    expect(N.board - before.board, 'SCENE: the board did not render, so a quiet widget proves nothing').toBeGreaterThan(0)
    expect(N.chartOf.w2 - before.chartOf.w2, 'renders of another chart widget for a timeframe-only layout write').toBe(0)
  })

  test('T10c (control) a write that changes a widget chrome still reaches every workspace reader', () => {
    mount()
    act(() => { vi.advanceTimersByTime(2000) })
    const before = { ...N.chartOf }
    act(() => { screen.getByTestId('canvas-write').click() })
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts.settings, 'NON-VACUITY: the canvas write never landed').toEqual({ background: '#123456' })
    expect(N.chartOf.w2 - before.w2, 'the workspace value froze: a chrome change never reached a reader').toBeGreaterThan(0)
  })
})
