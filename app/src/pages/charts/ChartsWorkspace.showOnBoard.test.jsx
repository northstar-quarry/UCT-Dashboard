// "Show on my board" (2026-12-28): the board's own door, `useWorkspace().showIndicatorOnBoard(key)`. One indicator
// output goes into a My Indicators widget (`indicatorsWidgetModel.planBoardPin` decides where); the board adds the
// widget when it has none with room, and the door answers what happened. Driven through the REAL ChartsWorkspace:
// the answer and the saved layout are both read. Same mock shape as ChartsWorkspace.gridWritesMainChart.test.jsx.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const board = vi.hoisted(() => ({ ws: null }))
const media = vi.hoisted(() => ({ mobile: false }))
vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  return { default: function Host({ widget }) { board.ws = useWorkspace(); return <div data-testid={`body-${widget.id}`} /> } }
})
vi.mock('./mobile/MobileChartsApp', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  return { default: function Mobile() { board.ws = useWorkspace(); return <div>MOBILE</div> } }
})
// the Multi Chart grid is not under test; the keep-alive LAYER mode (CI's keep-alive layer lane) mounts it beside the
// board, and its real cells read contexts this file does not supply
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
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => media.mobile }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { MAX_INDICATOR_ROWS, PIN_ADDED, PIN_ALREADY, PIN_NEW, PIN_CONFIRM, PIN_REFUSED, PIN_BAD } from './widgets/indicatorsWidgetModel'
import { MAX_BOARD_WIDGETS } from './boardBound'

const KEY = 'ind:u_0123456789ab.value'
const RSI = 'ind:h:rsi'
const CHART = { id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 10, opts: { tf: 'D' } }
const MINE = (keys, id = 'i1') => ({ id, type: 'indicators', color: 'A', x: 12, y: 0, w: 6, h: 8, opts: { keys, settings: { textColor: '#999999' } } })
const BOARD = (widgets) => JSON.stringify({ widgets, cols: 24, version: 1, matchChart: { on: false } })
const layoutSaves = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout').map(([, v]) => JSON.parse(v))
const pass = (ms) => act(() => { vi.advanceTimersByTime(ms) })
const indicatorWidgets = (doc) => doc.widgets.filter((w) => w.type === 'indicators')

function open(widgets) {
  mockPrefs = { charts_workspace_layout: BOARD(widgets) }
  window.history.replaceState({}, '', '/charts')
  render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
  pass(2000)
  expect(board.ws, 'nothing rendered inside the board: vacuous').toBeTruthy()
  setPref.mockClear()
}
function show(key) {
  let got
  act(() => { got = board.ws.showIndicatorOnBoard(key) })
  pass(1500)
  return got
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setPref.mockReset()
  board.ws = null
  media.mobile = false
  localStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

describe('the board door "Show on my board"', () => {
  test('the My Indicators widget on the board takes it, and the board is saved with it; nothing else changes', () => {
    open([CHART, MINE([RSI])])
    expect(show(KEY)).toBe(PIN_ADDED)
    const saves = layoutSaves()
    expect(saves.length).toBeGreaterThan(0)
    const doc = saves[saves.length - 1]
    const by = Object.fromEntries(doc.widgets.map((w) => [w.id, w]))
    expect(by.i1.opts.keys).toEqual([RSI, KEY])
    expect(by.i1.opts.settings).toEqual({ textColor: '#999999' })
    expect(by.c1.opts.tf).toBe('D')
    expect(doc.widgets).toHaveLength(2)
  })

  test('⛔ already there: the door says so and the board is not written', () => {
    open([CHART, MINE([RSI, KEY])])
    expect(show(KEY)).toBe(PIN_ALREADY)
    expect(layoutSaves()).toEqual([])
  })

  test('a board with none, and room for one, gets a My Indicators widget holding it', () => {
    open([{ ...CHART, w: 8 }])
    expect(show(KEY)).toBe(PIN_NEW)
    const saves = layoutSaves()
    expect(saves.length).toBeGreaterThan(0)
    const doc = saves[saves.length - 1]
    const mine = indicatorWidgets(doc)
    expect(mine).toHaveLength(1)
    expect(mine[0].opts.keys).toEqual([KEY])
    expect(doc.widgets).toHaveLength(2)
  })

  test('a board whose widgets must give up room shows its placement preview first: nothing is written until the member places it', () => {
    open([{ ...CHART, w: 24, h: 40 }])
    expect(show(KEY)).toBe(PIN_CONFIRM)
    expect(layoutSaves()).toEqual([])
    act(() => { screen.getByRole('button', { name: /^Place/ }).click() })
    pass(1500)
    const saves = layoutSaves()
    expect(saves.length).toBeGreaterThan(0)
    const mine = indicatorWidgets(saves[saves.length - 1])
    expect(mine).toHaveLength(1)
    expect(mine[0].opts.keys).toEqual([KEY])              // the seed survives the preview
  })

  test('a full My Indicators widget is not overfilled: a second one is added with it', () => {
    const full = Array.from({ length: MAX_INDICATOR_ROWS }, (_, i) => `ind:h:f${i}`)
    open([{ ...CHART, w: 8 }, { ...MINE(full), x: 8 }])
    expect(show(KEY)).toBe(PIN_NEW)
    const saves = layoutSaves()
    const mine = indicatorWidgets(saves[saves.length - 1])
    expect(mine).toHaveLength(2)
    expect(mine.find((w) => w.id === 'i1').opts.keys).toEqual(full)
    expect(mine.find((w) => w.id !== 'i1').opts.keys).toEqual([KEY])
  })

  test('⛔ a board at its widget bound refuses, says why on the board, and writes nothing', () => {
    const many = Array.from({ length: MAX_BOARD_WIDGETS }, (_, i) => ({ id: `n${i}`, type: 'news', color: 'A', x: (i % 12) * 2, y: Math.floor(i / 12) * 2, w: 2, h: 2, opts: {} }))
    open(many)
    expect(show(KEY)).toBe(PIN_REFUSED)
    expect(layoutSaves()).toEqual([])
    expect(document.body.textContent).toMatch(new RegExp(`at most ${MAX_BOARD_WIDGETS} widgets`))
  })

  test('⛔ what is not an indicator column key is refused and writes nothing', () => {
    open([CHART, MINE([RSI])])
    expect(show('close')).toBe(PIN_BAD)
    expect(layoutSaves()).toEqual([])
  })

  test('CONTROL: the phone shell has no such door (its board is not a grid a widget can be added to)', () => {
    media.mobile = true
    open([CHART, MINE([RSI])])
    expect(board.ws.showIndicatorOnBoard).toBeNull()
  })
})
