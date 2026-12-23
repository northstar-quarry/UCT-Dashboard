/* (Lane C, top-tier audit #6 / #7) The phone chart shell's range tabs, scrub readout, double-tap fit and full screen,
 * through the real MobileChartsApp with the chart engine mocked: the props the shell hands the chart ARE the wiring
 * under test, so the mock records them and plays the chart's side (its date-nav API, a scrubbed bar). */
import { render, screen, act, fireEvent } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { forwardRef, useEffect } from 'react'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../WorkspaceContext'

const P = vi.hoisted(() => ({ props: null, api: null }))
vi.mock('../../../components/chart/pane/ChartPane', () => ({
  default: forwardRef(function ChartPaneMock({ tf, stockChartProps }, ref) {
    void ref
    P.props = stockChartProps
    useEffect(() => { stockChartProps?.onDateNavApi?.(P.api) }, [stockChartProps])
    return <div data-testid="chart-pane" data-tf={tf} />
  }),
}))
vi.mock('../WidgetHost', () => ({ default: ({ widget }) => <div>{widget.type}</div> }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: vi.fn(), loading: false }) }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: { NVDA: { price: 180, change: 2, change_pct: 1.12 } } }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => ({ name: 'NVIDIA Corp' }) }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn(), flagged: [] }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn(), deleteAlert: vi.fn(), getAlertsForSym: () => [] }) }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))

const { default: MobileChartsApp } = await import('./MobileChartsApp')
const { RANGE_STORAGE_KEY } = await import('../../../components/chart/rangeTabs')

function renderShell(tf = 'D') {
  const onOptsChange = vi.fn()
  const value = { ...WORKSPACE_FALLBACK, groupSyms: { A: 'NVDA', B: null, C: null, D: null }, setGroupSym: vi.fn() }
  const ui = (t) => (
    <WorkspaceContext.Provider value={value}>
      <MobileChartsApp widgets={[{ id: 'w-chart', type: 'chart', color: 'A', opts: { tf: t } }]}
        onRemove={vi.fn()} onColorChange={vi.fn()} onOptsChange={onOptsChange} onAddWidget={vi.fn()} layoutReady />
    </WorkspaceContext.Provider>
  )
  const utils = render(ui(tf))
  return { ...utils, onOptsChange, setTf: (t) => utils.rerender(ui(t)) }
}

beforeEach(() => {
  localStorage.clear()
  P.props = null
  P.api = { frameRange: vi.fn(() => true), resetView: vi.fn() }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('range tabs on the phone chart', () => {
  test('eight tabs under the chart, none lit before a pick', () => {
    renderShell('D')
    const tabs = within(screen.getByRole('tablist', { name: 'Chart range' })).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['1D', '1W', '1M', '3M', 'YTD', '1Y', '5Y', 'All'])
    expect(tabs.filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(0)
  })

  test('the range row holds the eight tabs and nothing else (a ninth control drops every tab under 44 px at 390)', () => {
    renderShell('D')
    expect(screen.getByTestId('mobile-range-tabs').querySelectorAll('button')).toHaveLength(8)
  })

  test('3M on the daily chart reframes in place: the chart is asked to frame it, the timeframe is not touched', () => {
    const { onOptsChange } = renderShell('D')
    fireEvent.click(screen.getByRole('tab', { name: '3 months' }))
    expect(P.api.frameRange).toHaveBeenCalledWith('3M')
    expect(onOptsChange).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: '3 months' }).getAttribute('aria-selected')).toBe('true')
    expect(localStorage.getItem(RANGE_STORAGE_KEY)).toBe('3M')
  })

  test('1D from the daily chart switches to 5m and hands the chart the range to frame on that switch', () => {
    const { onOptsChange, setTf } = renderShell('D')
    fireEvent.click(screen.getByRole('tab', { name: '1 day' }))
    expect(onOptsChange).toHaveBeenCalledWith('w-chart', expect.objectContaining({ tf: '5' }))
    expect(P.props.rangeFrameRef.current).toMatchObject({ key: '1D', tf: '5' })
    expect(P.api.frameRange).not.toHaveBeenCalled()
    // not lit until the chart is on 5m; lit once it is
    expect(screen.getByRole('tab', { name: '1 day' }).getAttribute('aria-selected')).toBe('false')
    setTf('5')
    expect(screen.getByRole('tab', { name: '1 day' }).getAttribute('aria-selected')).toBe('true')
  })

  test('the remembered range lights its tab on return when the chart is on its interval, and not on another', () => {
    localStorage.setItem(RANGE_STORAGE_KEY, '5Y')
    const { setTf } = renderShell('W')
    expect(screen.getByRole('tab', { name: '5 years' }).getAttribute('aria-selected')).toBe('true')
    setTf('60')   // picked from the timeframe sheet
    expect(screen.getByRole('tab', { name: '5 years' }).getAttribute('aria-selected')).toBe('false')
  })
})

describe('touch scrub and double-tap on the phone chart', () => {
  test('the shell asks the chart for the touch scrub', () => {
    renderShell('D')
    expect(P.props.touchScrub).toBe(true)
    expect(typeof P.props.onTouchScrub).toBe('function')
    expect(typeof P.props.onPlotDoubleTap).toBe('function')
  })

  test('a scrubbed bar takes over the strip (price, change from the first bar on screen, date); lifting returns the live quote', () => {
    renderShell('D')
    expect(screen.getByText('180.00')).toBeTruthy()
    act(() => { P.props.onTouchScrub({ time: '2026-12-18', open: 150, high: 0, low: 0, close: 165, base: 150 }) })
    expect(screen.getByTestId('scrub-quote').textContent).toContain('165.00')
    expect(screen.getByTestId('scrub-quote').textContent).toContain('+15.00 (+10.00%)')
    expect(screen.getByTestId('scrub-time').textContent).toBe('Dec 18, 2026')
    expect(screen.queryByText('NVIDIA Corp')).toBeNull()
    act(() => { P.props.onTouchScrub(null) })
    expect(screen.queryByTestId('scrub-quote')).toBeNull()
    expect(screen.getByText('180.00')).toBeTruthy()
    expect(screen.getByText('NVIDIA Corp')).toBeTruthy()
  })

  test('an intraday scrub shows the bar time (ET)', () => {
    renderShell('5')
    // 2026-12-18 10:35 ET as a chart time (pre-shifted to ET wall clock)
    act(() => { P.props.onTouchScrub({ time: Date.UTC(2026, 11, 18, 10, 35) / 1000, close: 1, base: 1 }) })
    expect(screen.getByTestId('scrub-time').textContent).toBe('Dec 18, 10:35 AM ET')
  })

  test('a scrub does not re-render the chart (the readout rides a store, not shell state)', () => {
    renderShell('D')
    const before = P.props
    act(() => { P.props.onTouchScrub({ time: '2026-12-18', close: 1, base: 1 }) })
    expect(P.props).toBe(before)
  })

  test('double-tap fits: Reset view, then the shown range again', () => {
    renderShell('D')
    act(() => { P.props.onPlotDoubleTap() })
    expect(P.api.resetView).toHaveBeenCalledTimes(1)
    expect(P.api.frameRange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '1 year' }))
    P.api.frameRange.mockClear()
    act(() => { P.props.onPlotDoubleTap() })
    expect(P.api.resetView).toHaveBeenCalledTimes(2)
    expect(P.api.frameRange).toHaveBeenCalledWith('1Y')
  })
})

describe('full screen', () => {
  function appShell(caps = ['orientation']) {
    const s = {
      platform: 'ios', bridgeVersion: 11, capabilities: caps,
      orientation: { lockLandscape: vi.fn(async () => ({ locked: true })), unlock: vi.fn(async () => ({ locked: false })) },
      offline: { save: vi.fn(async () => ({ saved: true })), clear: vi.fn(async () => true) },
    }
    window.uctNative = s
    return s
  }
  function stubFullscreenApi() {
    const requestFullscreen = vi.fn(() => Promise.resolve())
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
    document.documentElement.requestFullscreen = requestFullscreen
    return requestFullscreen
  }
  afterEach(() => {
    delete window.uctNative
    delete document.fullscreenEnabled
    delete document.documentElement.requestFullscreen
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  test('in a browser the door asks for the browser full screen (and the app is not asked)', () => {
    const requestFullscreen = stubFullscreenApi()
    renderShell('D')
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
  })

  test('in the phone app the door turns the screen sideways through the app, not the Fullscreen API', () => {
    const app = appShell()
    const requestFullscreen = stubFullscreenApi()
    renderShell('D')
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    expect(app.orientation.lockLandscape).toHaveBeenCalledTimes(1)
    expect(requestFullscreen).not.toHaveBeenCalled()
    expect(app.orientation.unlock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    expect(app.orientation.unlock).toHaveBeenCalledTimes(1)
  })

  test('putting the app away leaves full screen and lets the screen turn', () => {
    const app = appShell()
    const { container } = renderShell('D')
    const shell = container.querySelector('[data-testid="mobile-charts-app"]')
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(shell.hasAttribute('data-chart-fullscreen')).toBe(false)
    expect(app.orientation.unlock).toHaveBeenCalledTimes(1)
  })

  test('leaving the chart while full screen lets the screen turn', () => {
    const app = appShell()
    const { unmount } = renderShell('D')
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }))
    unmount()
    expect(app.orientation.unlock).toHaveBeenCalledTimes(1)
  })

  test('the offline copy of the chart: its symbol, timeframe and candles, kept when the chart is left', async () => {
    const app = appShell(['offline-snapshot'])
    const { setOfflineMember, saveOfflineSnapshots, __resetOfflineSnapshotForTest } = await import('../../../lib/offlineSnapshot')
    __resetOfflineSnapshotForTest()
    setOfflineMember('u-1')
    const candles = Array.from({ length: 5 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 1, h: 2, l: 1, c: 2 }))
    P.api.barsTail = vi.fn((n) => candles.slice(-n))
    const { unmount } = renderShell('D')
    unmount()
    P.api.barsTail = vi.fn(() => [])
    expect(await saveOfflineSnapshots({ cache: new Map(), prices: {} })).toEqual(['chart'])
    const page = app.offline.save.mock.calls[0][0].page
    expect(page.chart).toMatchObject({ symbol: 'NVDA', tf: 'D' })
    expect(page.chart.bars).toHaveLength(5)
    __resetOfflineSnapshotForTest()
  })

  test('the toolbar door toggles the shell full screen and back', () => {
    const { container } = renderShell('D')
    const shell = container.querySelector('[data-testid="mobile-charts-app"]')
    expect(shell.hasAttribute('data-chart-fullscreen')).toBe(false)
    const door = screen.getByRole('button', { name: 'Full screen' })
    expect(door.closest('[data-testid="mobile-chart-toolbar"]'), 'the door is in the bottom toolbar').toBeTruthy()
    fireEvent.click(door)
    expect(shell.hasAttribute('data-chart-fullscreen')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }))
    expect(shell.hasAttribute('data-chart-fullscreen')).toBe(false)
  })
})

function within(el) {
  return { getAllByRole: (role) => Array.from(el.querySelectorAll(`[role="${role}"]`)) }
}
