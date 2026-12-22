// ⛔ (2026-12-22, the chart-switch rig: 29 of 204 date jumps found the go-to-date box covered, 16 of them by the
// merged board's drag grip) THE BOARD'S CHROME HOLDS NO DRAG HANDLE OF ITS OWN. Merged mode used to give a fully-free
// widget an overlay grip (`.mergedGrip`: absolute, top-centre, invisible until hover, hit-testable) that sat ON the
// chart's toolbar row. Wherever the ticker name's width laid out the go-to-date box, its calendar caret, the step ▶ or
// a timeframe under the widget's centre, a member's click there started a widget drag instead of acting. jsdom has no
// layout, so the rail is the structural rule that makes the overlap impossible at every name width: inside a grid
// item, every element carrying the drag-handle class is part of the widget's OWN render (its header row, whose
// controls RGL's draggableCancel exempts), never a board-level sibling laid over it.
//   G1 (red on master) merged, a fully-free chart: no drag handle in its grid item outside the widget's own render
//   G2 (control: the drag still works) that widget stays draggable (per-item isDraggable)
//   G3 / G3b (controls) unmerged, and two joined widgets merged: the same rule holds; a joined widget is not draggable
// The other half (the widget's own row IS the handle, its controls exempt) is WidgetHost.mergedDragHandle.test.jsx.
import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./WidgetHost', () => ({
  // the widget's own render, marked so the rule can tell it from board chrome laid beside it
  default: ({ widget }) => <div data-testid={`body-${widget.type}`} data-widget-own-render="">{widget.type}</div>,
}))
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
const grid = vi.hoisted(() => ({ layouts: null }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children, layouts }) => {
    grid.layouts = layouts
    return <div data-testid="rgl-responsive">{children}</div>
  },
  WidthProvider: (C) => C,
}))

let mockPrefs = {}
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref: () => {}, setPrefMerged: () => {}, loading: false }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
  refreshPreferences: () => {},
  mergeIntoPreferenceCache: () => {},
  settlePreferenceWrites: () => {},
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'

const board = (widgets) => JSON.stringify({ widgets, cols: 24, version: 1 })
// one chart filling the board: every edge is the grid boundary, so it is fully free (the rig's board)
const ONE_CHART = board([{ id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }])
// two charts sharing a seam: neither is fully free
const TWO_JOINED = board([
  { id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: {} },
  { id: 'c2', type: 'chart', color: 'B', x: 12, y: 0, w: 12, h: 20, opts: {} },
])

function renderBoard({ layout, merged }) {
  mockPrefs = { charts_workspace_layout: layout, charts_merged: JSON.stringify(merged) }
  window.history.replaceState({}, '', '/charts')
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
// board-level drag handles of a grid item: ones that are NOT inside the widget's own render
function boardChromeHandles(id) {
  const item = document.querySelector(`[data-widget-id="${id}"]`)
  expect(item, `NON-VACUITY: grid item ${id} not rendered`).toBeTruthy()
  expect(item.querySelector('[data-widget-own-render]'), `NON-VACUITY: widget ${id}'s own render missing`).toBeTruthy()
  return [...item.querySelectorAll('.charts-widget-drag-handle')].filter(el => !el.closest('[data-widget-own-render]'))
}
const itemLayout = (id) => (grid.layouts?.lg || []).find(l => l.i === id)

beforeEach(() => { grid.layouts = null; localStorage.clear(); global.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })) })
afterEach(() => { delete global.fetch; window.history.replaceState({}, '', '/') })

test('G1 (red on master) merged, a fully-free chart: no drag handle in its grid item outside the widget\'s own render', () => {
  renderBoard({ layout: ONE_CHART, merged: true })
  expect(screen.getByRole('button', { name: 'Unmerge Widgets' }), 'NON-VACUITY: the board is not merged').toBeInTheDocument()
  const stray = boardChromeHandles('c1')
  expect(stray.map(el => el.outerHTML.slice(0, 160)), 'a board-level drag handle is laid over the widget (it covers its toolbar controls)').toEqual([])
})

test('G2 (control: the drag still works) the fully-free widget stays draggable in merged mode', () => {
  renderBoard({ layout: ONE_CHART, merged: true })
  expect(itemLayout('c1')?.isDraggable, 'a fully-free merged widget can no longer be dragged').toBe(true)
})

test('G3 (control) unmerged: the rule holds and the widget inherits the grid default', () => {
  renderBoard({ layout: ONE_CHART, merged: false })
  expect(screen.getByRole('button', { name: 'Merge Widgets' })).toBeInTheDocument()
  expect(boardChromeHandles('c1')).toEqual([])
  expect(itemLayout('c1')?.isDraggable, 'unmerged inherits the grid default').toBeUndefined()
})

test('G3b (control) two joined widgets merged: neither is draggable by itself, neither carries board chrome handles', () => {
  renderBoard({ layout: TWO_JOINED, merged: true })
  for (const id of ['c1', 'c2']) {
    expect(boardChromeHandles(id)).toEqual([])
    expect(itemLayout(id)?.isDraggable, `${id} shares a seam: it must not be draggable alone`).toBeUndefined()
  }
})
