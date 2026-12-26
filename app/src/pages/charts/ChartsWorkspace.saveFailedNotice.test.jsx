// review-6508 follow-up through the REAL workspace: a save usePreferences has stopped resending is TOLD to the member.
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
import { emitPreferenceSaveFailed } from '../../lib/workspaceConflict'

const CHART_BOARD = JSON.stringify({ widgets: [{ id: 'c1', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })

function renderWS() {
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const layoutWrites = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_layout')

beforeEach(() => {
  setPref.mockReset()
  refreshPreferences.mockReset()
  mockPrefs = {}
  mqMatches = false
})
afterEach(() => { vi.useRealTimers() })

const KEY = 'charts_workspace_layout'
const notice = () => screen.queryByTestId('workspace-notice')?.textContent ?? null

describe('a save that will not be resent is told on the board', () => {
  test('given up after its retries: the member is told it is not saved, and it stays up', async () => {
    vi.useFakeTimers()
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'failed', retryable: true }) })
    expect(notice()).toMatch(/could not be saved: the server did not answer after several tries\. They are still on screen/)
    act(() => { vi.advanceTimersByTime(60000) })
    expect(notice()).toMatch(/could not be saved/)                 // persistent: never times out by itself
    expect(screen.getByTestId('body-chart')).toBeInTheDocument()    // what is on screen is kept
    expect(layoutWrites()).toEqual([])
  })

  test('refused (a 4xx): says the server refused it', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'failed', retryable: false }) })
    expect(notice()).toMatch(/could not be saved: the server refused them/)
  })

  test('(review-6522 #1) dropped because the board changed under it: says it was not applied over this board', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'failed', retryable: true, superseded: true }) })
    expect(notice()).toBe('An earlier workspace change here could not be saved before the board changed, so it was not applied over the board you see now.')
  })

  test('a later save that lands says it is saved now; CONTROL: "saved" with nothing told shows nothing', async () => {
    mockPrefs = { charts_workspace_layout: CHART_BOARD }
    renderWS()
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'saved' }) })
    expect(notice()).toBe(null)
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'failed', retryable: true }) })
    await act(async () => { emitPreferenceSaveFailed({ key: KEY, phase: 'saved' }) })
    expect(notice()).toBe('Your workspace changes here are saved now.')
  })
})
