// Multi chart cells follow the MAIN chart (owner 2026-12-05, 1a): a settings edit made from the grid
// reaches the workspace through MultiChartGrid's `writeMainChart`, and lands where the main chart keeps
// its settings (ownChartSettings.locateOwnChartSettings), saved by the workspace's normal autosave of
// charts_workspace_layout. A board with no chart widget writes the chart_settings seed (what cells
// then draw). Same mock shape as ChartsWorkspace.applyAppearance.test.jsx.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const grid = vi.hoisted(() => ({ props: null }))
const board = vi.hoisted(() => ({ ws: null }))
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  return { default: function Host({ widget }) { board.ws = useWorkspace(); return <div data-testid={`body-${widget.id}`} /> } }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div>MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: (props) => { grid.props = props; return <div>GRID</div> } }))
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
import { __resetPressClockForTests } from '../../lib/pressClock'

const MAIN = { background: '#222222', chartType: 'line' }
const NEXT = { background: '#abcdef', chartType: 'area' }
const WIDGETS = [
  { id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 10, opts: { tf: 'D', settings: MAIN } },
  { id: 'c2', type: 'chart', color: 'B', x: 12, y: 0, w: 12, h: 10, opts: { tf: '5', settings: { background: '#333333' } } },
  { id: 'w1', type: 'watchlist', color: 'A', x: 0, y: 10, w: 12, h: 10, opts: { settings: { textColor: '#999999' } } },
]
const BOARD = (widgets = WIDGETS) => JSON.stringify({ widgets, cols: 24, version: 1, matchChart: { on: false } })
const layoutSaves = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => JSON.parse(v))
const pass = (ms) => act(() => { vi.advanceTimersByTime(ms) })
function openGrid() {
  window.history.replaceState({}, '', '/charts')
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  pass(2000)
  // option E (owner 12-21): Multi Chart is a mode in the title menu
  act(() => { screen.getByRole('button', { name: 'Mode: Workspace' }).click() })
  act(() => { screen.getByRole('menuitemradio', { name: /^Multi Chart/ }).click() })
  expect(grid.props, 'the grid never rendered: vacuous').toBeTruthy()
  // (12-23) under the layer keep the switch pauses the board with an off-screen press (onLayerHide D4), which holds a
  // save for the quiet window on the REAL clock this suite does not fake; the write under test comes long after it
  __resetPressClockForTests()
  setPref.mockClear()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setPref.mockReset()
  grid.props = null
  localStorage.clear(); sessionStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  mockPrefs = { charts_workspace_layout: BOARD(), chart_settings: JSON.stringify({ textSize: 13 }) }
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

describe('the grid writes the main chart', () => {
  test('the workspace hands the grid a writer', () => {
    openGrid()
    expect(typeof grid.props.writeMainChart).toBe('function')
  })

  test('and the id of the chart it writes, whose Undo list the grid shares', () => {
    openGrid()
    expect(grid.props.mainChartId).toBe('c1')
  })

  test('a write lands on the main chart widget and is saved with the board; nothing else changes', () => {
    openGrid()
    act(() => grid.props.writeMainChart(NEXT))
    pass(600)
    const saves = layoutSaves()
    expect(saves).toHaveLength(1)
    const by = Object.fromEntries(saves[0].widgets.map((w) => [w.id, w]))
    expect(by.c1.opts.settings).toEqual(NEXT)
    expect(by.c1.opts.tf).toBe('D')
    expect(by.c2.opts.settings).toEqual({ background: '#333333' })
    expect(by.w1.opts).toEqual({ settings: { textColor: '#999999' } })
    expect(setPref.mock.calls.map(([k]) => k)).not.toContain('chart_settings')
  })

  test('a board with no chart widget writes the chart_settings seed', () => {
    mockPrefs = { charts_workspace_layout: BOARD([WIDGETS[2]]) }
    openGrid()
    act(() => grid.props.writeMainChart(NEXT))
    pass(600)
    const seedWrites = setPref.mock.calls.filter(([k]) => k === 'chart_settings').map(([, v]) => (typeof v === 'string' ? JSON.parse(v) : v))
    expect(seedWrites).toEqual([NEXT])
    expect(layoutSaves()).toEqual([])
  })
})

describe('"Use as my main chart" (2026-12-22)', () => {
  function openBoard() {
    window.history.replaceState({}, '', '/charts')
    render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
    pass(2000)
    expect(board.ws, 'no widget rendered: vacuous').toBeTruthy()
    setPref.mockClear(); setPrefMerged.mockClear()
  }

  test('the board names its main chart, saves a choice under its own key, and refuses a chart it does not hold', () => {
    openBoard()
    expect(board.ws.mainChartKey).toBe('c1')
    act(() => { expect(board.ws.chooseMainChart('not-here')).toBe(false) })
    expect(setPref).not.toHaveBeenCalled()
    act(() => { expect(board.ws.chooseMainChart('c2')).toBe(true) })
    const picks = setPrefMerged.mock.calls.filter(([k]) => k === 'charts_default_chart_widget')
    expect(picks).toHaveLength(1)
    expect(picks[0][1](undefined)).toEqual(['c2'])
    // merged onto what is stored when the save lands: a choice another tab made for another layout stays
    expect(picks[0][1]('["other-layout"]')).toEqual(['c2', 'other-layout'])
    expect(layoutSaves()).toEqual([])          // a choice moves nothing on the board
  })

  test('a saved choice is the main chart: the mark, and where an edit from another chart lands', () => {
    mockPrefs = { ...mockPrefs, charts_default_chart_widget: '["c2"]' }
    openGrid()
    act(() => grid.props.writeMainChart(NEXT))
    pass(600)
    const by = Object.fromEntries(layoutSaves()[0].widgets.map((w) => [w.id, w]))
    expect(by.c2.opts.settings).toEqual(NEXT)
    expect(by.c1.opts.settings).toEqual(MAIN)
  })
})
