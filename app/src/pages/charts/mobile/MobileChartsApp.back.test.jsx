/* Lane M (top-tier audit round 2): Back on the phone's widget page returns to the chart, inside the Charts tab.
 * The harness (mocks, renderApp) is copied from MobileChartsApp.landing.test.jsx. */
import { render, screen, waitFor, act } from '@testing-library/react'
import { __resetSheetHistory } from '../../../components/mobile/useSheetHistory'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { forwardRef } from 'react'
import MobileChartsApp from './MobileChartsApp'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../WorkspaceContext'

// The chart engine. The shell composes ChartPane directly; the props it passes
// (sym / tf / chartId / density / showTfBar) ARE the binding under test, so the
// mock surfaces them as data- attributes.
vi.mock('../../../components/chart/pane/ChartPane', () => ({
  default: forwardRef(function ChartPaneMock({ sym, tf, chartId, density, showTfBar, stockChartProps }, ref) {
    void ref
    return (
      <div
        data-testid="chart-pane"
        data-sym={sym}
        data-tf={tf}
        data-chartid={chartId}
        data-density={density}
        data-showtfbar={String(showTfBar)}
        data-golive={String(!!stockChartProps?.showGoLive)}
        data-cleancanvas={String(
          stockChartProps?.verticalLegend === false
          && stockChartProps?.alwaysShowLegend === false
          && stockChartProps?.showRangeSelector === false,
        )}
      />
    )
  }),
}))

// Widget pages render through the real WidgetHost in production; here the body
// is what identifies which widget a full-screen page opened.
vi.mock('../WidgetHost', () => ({
  default: ({ widget }) => <div data-testid={`widget-body-${widget.type}`}>{widget.type}</div>,
}))

// Network-backed hooks off the path under test.
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: vi.fn(), loading: false }),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
const createAlert = vi.fn(() => Promise.resolve({}))
const deleteAlert = vi.fn(() => Promise.resolve({}))
let mockActiveAlerts = []
vi.mock('../../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert, deleteAlert, getAlertsForSym: () => mockActiveAlerts }),
}))

// The shape ChartsWorkspace hands down once prefs resolve — Themes FIRST, the
// arrangement that produced the original measured defect.
const HYDRATED = [
  { id: 'w-themes', type: 'themes', color: 'B', opts: {} },
  { id: 'w-chart', type: 'chart', color: 'A', opts: { tf: 'D' } },
  { id: 'w-watch', type: 'watchlist', color: 'A', opts: {} },
]

function makeHandlers() {
  return {
    onRemove: vi.fn(),
    onColorChange: vi.fn(),
    onOptsChange: vi.fn(),
    onAddWidget: vi.fn(),
  }
}

function renderApp(widgets, handlers = makeHandlers(), ctx = {}, extraProps = {}) {
  const value = {
    ...WORKSPACE_FALLBACK,
    groupSyms: { A: 'NVDA', B: null, C: null, D: null },
    setGroupSym: vi.fn(),
    ...ctx,
  }
  const ui = (w, syms) => (
    <WorkspaceContext.Provider value={syms ? { ...value, groupSyms: { ...value.groupSyms, ...syms } } : value}>
      <MobileChartsApp widgets={w} {...handlers} {...extraProps} />
    </WorkspaceContext.Provider>
  )
  const utils = render(ui(widgets))
  // rerenderWith(widgets, symsPatch?) — symsPatch simulates a color-group
  // publish (a watchlist row tap, a voice retarget) landing from the provider.
  return { ...utils, rerenderWith: (w, syms) => utils.rerender(ui(w, syms)), handlers, value }
}

beforeEach(() => {
  localStorage.clear()
  mockActiveAlerts = []
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ results: [] }) })))
})
afterEach(() => { vi.unstubAllGlobals() })

const BASE = { usr: null, key: 'base', idx: 3 }
const marker = () => window.history.state?.__uctSheet?.id ?? 0
const tick = () => act(() => new Promise((r) => setTimeout(r, 20)))
beforeEach(() => {
  __resetSheetHistory()
  window.history.replaceState(BASE, '', '/charts')
})
afterEach(async () => { await tick() })

describe('Back on the phone widget page', () => {
  test('opening a page pushes one entry at the same URL; Back closes the page and stays on /charts', async () => {
    const user = userEvent.setup()
    const { rerenderWith } = renderApp([])
    rerenderWith(HYDRATED)
    expect(marker()).toBe(0)
    await user.click(screen.getByRole('button', { name: 'Watchlist' }))
    expect(screen.getByTestId('widget-body-watchlist')).toBeInTheDocument()
    expect(marker()).toBeGreaterThan(0)
    expect(window.location.pathname).toBe('/charts')
    window.history.back()
    await waitFor(() => expect(screen.queryByTestId('widget-body-watchlist')).toBeNull())
    expect(screen.getByTestId('chart-pane')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/charts')
    expect(window.history.state.key).toBe('base')
  })

  test('closed by its own "Chart" button, the page takes its entry back with it', async () => {
    const user = userEvent.setup()
    const { rerenderWith } = renderApp([])
    rerenderWith(HYDRATED)
    await user.click(screen.getByRole('button', { name: 'Watchlist' }))
    await user.click(screen.getByRole('button', { name: /chart$/i }))
    expect(screen.queryByTestId('widget-body-watchlist')).toBeNull()
    await waitFor(() => expect(marker()).toBe(0))
    expect(window.history.state.key).toBe('base')
  })

  test('a pushed page slides in; a page a door opened as the first screen does not, and holds no entry', () => {
    const { rerenderWith } = renderApp([], makeHandlers(), {}, { openOnLand: 'watchlist', layoutReady: true })
    rerenderWith(HYDRATED)
    expect(screen.getByTestId('widget-body-watchlist')).toBeInTheDocument()
    expect(marker()).toBe(0) // nothing in the tab to go back to
    expect(document.querySelector('[data-widget-screen]').className).not.toMatch(/widgetScreenPushed/)
  })

  test('CONTROL: the page opened from the chart carries the slide', async () => {
    const user = userEvent.setup()
    const { rerenderWith } = renderApp([])
    rerenderWith(HYDRATED)
    await user.click(screen.getByRole('button', { name: 'Watchlist' }))
    expect(document.querySelector('[data-widget-screen]').className).toMatch(/widgetScreenPushed/)
  })

  test('the tablet\'s docked panel is beside the chart, not a screen: no entry', () => {
    const { rerenderWith } = renderApp([], makeHandlers(), {}, { tablet: true })
    rerenderWith(HYDRATED) // a cold hydrate docks the watchlist panel (the landing rail)
    expect(screen.getByTestId('widget-body-watchlist')).toBeInTheDocument()
    expect(marker()).toBe(0)
  })
})
