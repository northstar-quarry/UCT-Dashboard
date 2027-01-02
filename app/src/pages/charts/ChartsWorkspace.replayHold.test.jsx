// A running replay holds the quiet reload (lib/quietReload.js): the day it stands at is kept in the board's state alone, so a page
// that reloaded by itself in a hidden tab would lose it (2026-12-31).
//
// Same mock shape as ChartsWorkspace.remoteFocus.test.jsx; the stub widget starts, steps and ends the board's replay.
import { render, screen, act, cleanup } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  function StubWidget() {
    const ws = useWorkspace()
    return (
      <div>
        <span data-testid="day">{ws.replayCutoff || ''}</span>
        <button data-testid="start" onClick={() => ws.startReplayAt('2026-12-01')}>start</button>
        <button data-testid="step" onClick={() => ws.stepReplayTo('2026-12-02')}>step</button>
        <button data-testid="exit" onClick={() => ws.exitReplay()}>exit</button>
      </div>
    )
  }
  return { default: StubWidget }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div>MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div>GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div>MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }) => <div data-testid="rgl-responsive">{children}</div>,
  WidthProvider: (C) => C,
}))
const mockPrefs = {}
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref: vi.fn(), setPrefMerged: vi.fn(), loading: false }),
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
import { reloadHolds, __resetReloadHoldsForTests } from '../../lib/reloadHolds'

const click = (id) => act(() => { screen.getByTestId(id).click() })

beforeEach(() => {
  localStorage.clear()
  mockPrefs.charts_workspace_layout = JSON.stringify({ widgets: [{ id: 'a1', type: 'scanner', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
  mockPrefs.charts_workspace_groups = JSON.stringify({ A: 'NVDA' })
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
  window.history.replaceState({}, '', '/charts')
})
afterEach(() => {
  cleanup()
  __resetReloadHoldsForTests()
  delete globalThis.fetch
  window.history.replaceState({}, '', '/')
})

describe('a running replay holds the quiet reload', () => {
  test('RH1 from its start, through its steps, to its end; no other reason is there', () => {
    render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
    expect(reloadHolds()).toEqual([])
    click('start')
    expect(screen.getByTestId('day').textContent).toBe('2026-12-01')
    expect(reloadHolds()).toEqual(['a bar replay'])
    click('step')
    expect(screen.getByTestId('day').textContent).toBe('2026-12-02')
    expect(reloadHolds()).toEqual(['a bar replay'])
    click('exit')
    expect(screen.getByTestId('day').textContent).toBe('')
    expect(reloadHolds()).toEqual([])
  })

  test('RH2 the board left while it runs: the hold goes with it', () => {
    const { unmount } = render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
    click('start')
    expect(reloadHolds()).toEqual(['a bar replay'])
    unmount()
    expect(reloadHolds()).toEqual([])
  })
})
