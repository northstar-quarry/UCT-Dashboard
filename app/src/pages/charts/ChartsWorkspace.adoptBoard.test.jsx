// review-6504 #10 through the REAL workspace: a board replaced in another window is ADOPTED on screen.
// Same mock shape as VersionHistory.workspace.test.jsx (heavy children stubbed, prefs hook controlled); the event
// module (lib/workspaceConflict) is real.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./WidgetHost', () => ({
  default: ({ widget }) => <div data-testid={`body-${widget.type}`}>{widget.type}</div>,
}))
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children, onLayoutChange }) => (
    <div data-testid="rgl-responsive">
      <button data-testid="rgl-fire-change" onClick={() => onLayoutChange && onLayoutChange([{ i: 'fake', x: 0, y: 0, w: 6, h: 6 }])}>fire</button>
      {children}
    </div>
  ),
  WidthProvider: (C) => C,
}))

const setPref = vi.fn()
let mockPrefs = {}
const refreshPreferences = vi.fn()
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref, loading: false }),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
  refreshPreferences: (...a) => refreshPreferences(...a),
}))
let mqMatches = false
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => mqMatches }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: 'user' } }) }))
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({
    global: [], mine: [], isLoading: false,
    saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {},
  }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { emitWorkspaceAdopt } from '../../lib/workspaceConflict'

const CHART_BOARD = JSON.stringify({ widgets: [{ id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
const SCANNER_BOARD = JSON.stringify({ widgets: [{ id: 's1', type: 'scanner', color: 'C', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })

function renderWS() {
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
async function flush() {
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() })
}
const layoutWrites = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout')

beforeEach(() => {
  setPref.mockReset()
  refreshPreferences.mockReset()
  mockPrefs = {}
  mqMatches = false
})
afterEach(() => { vi.useRealTimers() })

// review-6504 #10: usePreferences refused to re-apply this window's pending save onto a board another window REPLACED
// (adoptReplacedBoard). The workspace then shows the server's board, re-read and re-seeded like a version restore.
describe('a board replaced in another window is adopted on screen', () => {
  test('the board re-seeds from the server copy, the member is told where their change went, and nothing is written', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    refreshPreferences.mockResolvedValue({ charts_workspace_layout: SCANNER_BOARD, charts_active_template: '{"id":2,"name":"L2"}' })
    renderWS()
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()
    let listeners
    await act(async () => { listeners = emitWorkspaceAdopt({ key: 'charts_workspace_layout', kept: true }) })
    await flush()
    expect(listeners).toBe(1)                                     // the workspace listens (and only once)
    expect(refreshPreferences).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('body-scanner')).toBeInTheDocument()
    expect(screen.queryByTestId('body-chart')).toBeNull()
    expect(screen.getByTestId('workspace-notice').textContent).toBe(
      'Your board was changed in another window or device, so this window now shows that board. Your last change here is kept in Version History.')
    expect(layoutWrites()).toEqual([])
  })

  test('a pending autosave of the old board is cancelled: it never fires after the adopt', async () => {
    vi.useFakeTimers()
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    refreshPreferences.mockResolvedValue({ charts_workspace_layout: SCANNER_BOARD })
    renderWS()
    act(() => { screen.getByTestId('rgl-fire-change').click() })   // a change: its save is pending (500 ms)
    await act(async () => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', kept: false }) })
    await flush()
    act(() => { vi.advanceTimersByTime(5000) })
    expect(layoutWrites().map(([, v]) => JSON.parse(v).widgets.map((w) => w.id))).not.toContainEqual(['c1'])
    expect(screen.getByTestId('body-scanner')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-notice').textContent).toBe(
      'Your board was changed in another window or device, so this window now shows that board.')
  })

  test('a failed re-read keeps the board and says to reload', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    refreshPreferences.mockResolvedValue(null)
    renderWS()
    await act(async () => { emitWorkspaceAdopt({ key: 'charts_workspace_layout', kept: true }) })
    await flush()
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-notice').textContent).toMatch(/could not load it\. Reload/)
  })

  test('⛔ CONTROL: unmounted, the workspace no longer listens', () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    const { unmount } = renderWS()
    unmount()
    expect(emitWorkspaceAdopt({ key: 'charts_workspace_layout', kept: true })).toBe(0)
  })
})
