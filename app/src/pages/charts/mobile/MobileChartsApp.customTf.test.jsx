/* The phone timeframe sheet's "+ Custom interval", MOUNTED in the real shell (ROUND-3 #7, lane CH): the shell hands
 * the sheet its writer, so a phone-built interval is SAVED into header.customTimeframes (the list every surface reads)
 * and the chart switches to it, in ONE onOptsChange (settings and timeframe both ride the widget's opts: two calls built
 * from the same opts would let the second drop the new list).
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'
import { forwardRef, useImperativeHandle } from 'react'
import MobileChartsApp from './MobileChartsApp'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../WorkspaceContext'

const openSettings = vi.fn()
const chartProps = vi.hoisted(() => ({ current: null }))
vi.mock('../../../components/chart/pane/ChartPane', () => ({
  default: forwardRef(function ChartPaneMock({ sym, stockChartProps }, ref) {
    useImperativeHandle(ref, () => ({ openSettings: (...a) => openSettings(...a) }))
    chartProps.current = stockChartProps
    return <div data-testid="chart-pane" data-sym={sym} />
  }),
}))
vi.mock('../WidgetHost', () => ({
  default: ({ widget }) => <div data-testid={`widget-body-${widget.type}`}>{widget.type}</div>,
}))
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: vi.fn(), loading: false }),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: vi.fn(), deleteAlert: vi.fn(), getAlertsForSym: () => [] }),
}))

function renderApp(opts = { tf: 'D' }) {
  const onOptsChange = vi.fn()
  const value = { ...WORKSPACE_FALLBACK, groupSyms: { A: 'NVDA', B: null, C: null, D: null }, setGroupSym: vi.fn() }
  render(
    <WorkspaceContext.Provider value={value}>
      <MobileChartsApp widgets={[{ id: 'w-chart', type: 'chart', color: 'A', opts }]} onRemove={vi.fn()} onColorChange={vi.fn()}
        onOptsChange={onOptsChange} onAddWidget={vi.fn()} />
    </WorkspaceContext.Provider>,
  )
  return onOptsChange
}
const addCustom = (count, unit, label) => {
  fireEvent.click(screen.getByRole('button', { name: /^Timeframe/ }))
  fireEvent.click(screen.getByTestId('tf-add-custom'))
  fireEvent.change(screen.getByLabelText('Interval count'), { target: { value: String(count) } })
  fireEvent.click(screen.getByRole('radio', { name: unit }))
  fireEvent.click(screen.getByRole('button', { name: `Add ${label}` }))
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

test('a new interval is saved to the list and selected, in one write', () => {
  const onOptsChange = renderApp()
  addCustom(45, 'Min', '45m')
  expect(onOptsChange).toHaveBeenCalledTimes(1)
  const [id, next] = onOptsChange.mock.calls[0]
  expect(id).toBe('w-chart')
  expect(next.tf).toBe('45')
  expect(next.settings.header.customTimeframes).toEqual(['45'])
  expect(next.settings.preset).toBe('custom')
})

test('an interval already on the list is not added twice: the chart only switches to it', () => {
  const onOptsChange = renderApp({ tf: 'D', settings: { header: { customTimeframes: ['45'] } } })
  addCustom(45, 'Min', '45m')
  expect(onOptsChange).toHaveBeenCalledTimes(1)
  const [, next] = onOptsChange.mock.calls[0]
  expect(next.tf).toBe('45')
  expect(next.settings).toEqual({ header: { customTimeframes: ['45'] } })
})
