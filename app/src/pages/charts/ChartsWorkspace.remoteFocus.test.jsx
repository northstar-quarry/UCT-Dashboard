// Owner decision D1 (Lane X2, 2026-12-20): when the linked symbol changes on another device, an open board shows
// "On your iPhone: AAPL · Switch" and NEVER moves the chart by itself. Switch is the same press as picking it here.
//
// Same mock shape as ChartsWorkspace.symbolSave.test.jsx; the stub widget prints its group's symbol and links any.
import { render, screen, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('./WidgetHost', async () => {
  const { useWorkspace } = await import('./WorkspaceContext')
  function StubWidget({ widget }) {
    const ws = useWorkspace()
    return (
      <div data-testid={`body-${widget.type}`}>
        <span data-testid="showing">{ws.groupSyms[widget.color] || ''}</span>
        {['AAPL', 'MSFT'].map((s) => (
          <button key={s} data-testid={`pick-${s}`} onClick={() => ws.setGroupSym(widget.color, s)}>{s}</button>
        ))}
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

const setPref = vi.fn()
let mockPrefs = {}
vi.mock('../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref, setPrefMerged: vi.fn(), loading: false }),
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
import { REMOTE_FOCUS_EVENT } from '../../lib/remoteFocus'

const BOARD = JSON.stringify({ widgets: [{ id: 'a1', type: 'scanner', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
const savedA = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v).A)
const pass = (ms) => act(() => { vi.advanceTimersByTime(ms) })
const remote = (sym, src = 'iphone') => act(() => { window.dispatchEvent(new CustomEvent(REMOTE_FOCUS_EVENT, { detail: { sym, src } })) })
function renderWS() {
  window.history.replaceState({}, '', '/charts')
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setPref.mockReset()
  localStorage.clear()
  __resetPrefsSessionForTests()
  publishPrefsUser('A')
  mockPrefs = { charts_workspace_layout: BOARD, charts_workspace_groups: JSON.stringify({ A: 'NVDA' }) }
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
})
afterEach(() => {
  vi.useRealTimers()
  delete globalThis.fetch
  __resetPrefsSessionForTests()
  window.history.replaceState({}, '', '/')
})

describe('the symbol changed on another device (D1)', () => {
  test('RF1 the chip offers it and the chart stays where it is', () => {
    renderWS()
    expect(screen.getByTestId('showing').textContent).toBe('NVDA')
    remote('aapl', 'iphone')
    expect(screen.getByTestId('remote-focus-chip').textContent).toContain('On your iPhone: AAPL')
    pass(10_000)
    expect(screen.getByTestId('showing').textContent).toBe('NVDA')       // never moved by itself
    expect(savedA()).toEqual([])                                           // and nothing written over the other device
  })

  test('RF2 Switch shows it at once and saves it like a pick; the chip goes', () => {
    renderWS()
    remote('AAPL', 'desktop')
    expect(screen.getByTestId('remote-focus-chip').textContent).toContain('In the desktop app: AAPL')
    act(() => { screen.getByTestId('remote-focus-switch').click() })
    expect(screen.getByTestId('showing').textContent).toBe('AAPL')
    expect(screen.queryByTestId('remote-focus-chip')).toBeNull()
    pass(10_000)
    expect(savedA()).toEqual(['AAPL'])
  })

  test('RF3 CONTROL: the symbol already on screen offers nothing', () => {
    renderWS()
    remote('NVDA')
    expect(screen.queryByTestId('remote-focus-chip')).toBeNull()
  })

  test('RF4 picking that symbol here takes the chip away; a newer remote symbol replaces it', () => {
    renderWS()
    remote('MSFT')
    remote('AAPL', 'ipad')
    expect(screen.getByTestId('remote-focus-chip').textContent).toContain('On your iPad: AAPL')
    act(() => { screen.getByTestId('pick-AAPL').click() })
    expect(screen.queryByTestId('remote-focus-chip')).toBeNull()
  })
})
