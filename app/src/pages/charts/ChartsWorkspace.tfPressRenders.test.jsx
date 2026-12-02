// app/src/pages/charts/ChartsWorkspace.tfPressRenders.test.jsx
//
// ─── A TIMEFRAME PRESS RE-RENDERS THE CHART THAT WAS PRESSED, NOT THE BOARD (2026-12-02) ──
//
// Cloud rig census 2026-12-02: a timeframe press's key task was 83 ms at the median and about 50 ms of it was the whole
// board re-rendering: the timeframe was board layout state (`opts.tf`), every widget host got a new `onOptsChange` each
// render, and the groups' timeframes (`groupTfs`, `groupTfSets`) were board state inside the workspace value.
//
// On the real ChartsWorkspace (the widget host stubbed with a chart that uses the real `usePressedTf` and publishes its
// timeframe as ChartWidget does):
//   T1 (red first) the press shows the new timeframe on its chart with NO render of the board, a widget host, a widget
//      that reads the groups' timeframes or one that reads nothing
//   T2 (red first) after the frame: the layout holds the new timeframe (`opts.tf`, the one stored authority, and the
//      save is asked), and the reader shows it
//   T3 (red first) a widget host is handed the SAME `onOptsChange` across board renders
//   T5 (red first) a group's timeframe alone re-renders only the widgets whose render reads it
//   T4 the stored timeframe wins: a layout that comes back with another timeframe is what the chart shows
import { render, screen, act } from '@testing-library/react'
import { useEffect, useId } from 'react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const N = vi.hoisted(() => ({ board: 0, host: 0, chart: 0, reader: 0, nonReader: 0, optsCbs: new Set(), lastOpts: null }))
vi.mock('./useExtraGroupsEnabled', async (orig) => {
  const m = await orig()
  // the board's render counter: ChartsWorkspaceBoard calls this hook once per render of its body
  return { ...m, default: (...a) => { N.board++; return m.default(...a) } }
})
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  const { usePressedTf } = await import('./widgets/usePressedTf')
  function Chart({ widget, onOptsChange }) {
    const { setGroupTf, registerGroupTf } = useWorkspace()
    const { tf, setTf } = usePressedTf({ opts: widget.opts, extraTabs: [], tfKey: 'main', onOptsChange })
    const id = useId()
    useEffect(() => { setGroupTf?.(widget.color, tf) }, [widget.color, tf, setGroupTf])
    useEffect(() => registerGroupTf?.(widget.color, id, tf), [widget.color, id, tf, registerGroupTf])
    N.chart++
    N.lastOpts = widget.opts
    return (
      <>
        <span data-testid="chart-tf">{tf}</span>
        <button data-testid="press-W" onClick={() => setTf('W')}>W</button>
        <button data-testid="other-write" onClick={() => onOptsChange({ ...(widget.opts || {}), dock: 'x' })}>dock</button>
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
  function StubHost({ widget, onOptsChange }) {
    N.host++
    N.optsCbs.add(onOptsChange)
    return <div><Chart widget={widget} onOptsChange={onOptsChange} /><Reader color={widget.color} /><NonReader color={widget.color} /></div>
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

const BOARD = JSON.stringify({ widgets: [{ id: 'w1', type: 'chart', color: 'C', x: 0, y: 0, w: 24, h: 20, opts: { tf: 'D' } }], cols: 24, version: 1 })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  setPref.mockReset()
  localStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  mockPrefs = { charts_workspace_layout: BOARD, charts_workspace_groups: JSON.stringify({ A: null, B: null, C: 'AAA', D: null }) }
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
  Object.assign(N, { board: 0, host: 0, chart: 0, reader: 0, nonReader: 0, lastOpts: null })
  N.optsCbs.clear()
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

function mount() {
  window.history.replaceState({}, '', '/charts')
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  act(() => { vi.advanceTimersByTime(600) })
  expect(screen.getByTestId('chart-tf').textContent).toBe('D')
  expect(screen.getByTestId('list-tf').textContent).toBe('D|D')
  expect(N.board, 'the board mounted').toBeGreaterThan(0)
}
const savedTf = () => {
  const call = [...setPref.mock.calls].reverse().find(([k]) => k === 'charts_workspace_layout')
  return call ? JSON.parse(call[1]).widgets[0].opts.tf : null
}

describe('a timeframe press on the board', () => {
  test('T1 the press re-renders its chart, and not the board, the hosts, a timeframe reader or a non-reader', () => {
    mount()
    const before = { ...N }
    act(() => { screen.getByTestId('press-W').click() })
    expect(screen.getByTestId('chart-tf').textContent, 'the press did not show at once').toBe('W')
    expect(N.board - before.board, 'board renders in the press').toBe(0)
    expect(N.host - before.host, 'widget-host renders in the press').toBe(0)
    expect(N.reader - before.reader, 'renders of a widget that reads the groups\' timeframes, in the press').toBe(0)
    expect(N.nonReader - before.nonReader, 'renders of a widget that reads no timeframe').toBe(0)
    expect(N.lastOpts.tf, 'the layout was written inside the press').toBe('D')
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

  test('T3 a widget host keeps the same onOptsChange across board renders', () => {
    mount()
    act(() => { screen.getByTestId('press-W').click() })
    act(() => { vi.advanceTimersByTime(300) })
    act(() => { screen.getByTestId('other-write').click() })
    expect(N.host, 'the board never re-rendered its host: the test proves nothing').toBeGreaterThan(2)
    expect(N.optsCbs.size, 'a new onOptsChange per board render').toBe(1)
    expect(N.lastOpts).toMatchObject({ tf: 'W', dock: 'x' })
  })

  test('T4 another write of the widget\'s options made from before the press does not lose the press', () => {
    mount()
    // the press, then (inside the same frame) a write that spreads the options as they were BEFORE it
    act(() => { screen.getByTestId('press-W').click(); screen.getByTestId('other-write').click() })
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
    act(() => { vi.advanceTimersByTime(300) })
    expect(N.lastOpts, 'the press or the other write was lost').toMatchObject({ tf: 'W', dock: 'x' })
    expect(screen.getByTestId('chart-tf').textContent).toBe('W')
  })
})
