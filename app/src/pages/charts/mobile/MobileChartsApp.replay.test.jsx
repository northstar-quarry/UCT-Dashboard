/* Bar replay on the phone chart, MOUNTED in the real shell (ROUND-3 #7, lane CH): the shell is what reaches the
 * pieces. More tools → "Bar replay" opens the replay sheet; a quick start reaches the workspace's ONE replay
 * (startReplayAt); while a replay runs, the chart gets the same replay props ChartWidget hands StockChart; and a host
 * without the workspace replay shows no row and passes no replay props.
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { forwardRef, useImperativeHandle } from 'react'
import MobileChartsApp from './MobileChartsApp'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../WorkspaceContext'
import { monthsAgoIso } from './MobileReplaySheet'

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

const WIDGETS = [{ id: 'w-chart', type: 'chart', color: 'A', opts: { tf: 'D' } }]

function replayDoors(over = {}) {
  return {
    replayCutoff: null, replayLoadCutoff: null, replayPlayId: null, replaySpeed: 1,
    stepReplayTo: vi.fn(), setReplayPlayId: vi.fn(), setReplaySpeed: vi.fn(), exitReplay: vi.fn(), startReplayAt: vi.fn(),
    ...over,
  }
}

function renderApp(ws = {}) {
  const value = { ...WORKSPACE_FALLBACK, groupSyms: { A: 'NVDA', B: null, C: null, D: null }, setGroupSym: vi.fn(), ...ws }
  return render(
    <WorkspaceContext.Provider value={value}>
      <MobileChartsApp widgets={WIDGETS} onRemove={vi.fn()} onColorChange={vi.fn()}
        onOptsChange={vi.fn()} onAddWidget={vi.fn()} />
    </WorkspaceContext.Provider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  chartProps.current = null
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })))
})
afterEach(() => { vi.unstubAllGlobals() })

test('More tools → Bar replay → "1 month ago" starts the workspace replay at that day', async () => {
  const user = userEvent.setup()
  const ws = replayDoors()
  renderApp(ws)
  await user.click(screen.getByRole('button', { name: /more tools/i }))
  await user.click(screen.getByRole('button', { name: 'Bar replay' }))
  expect(screen.getByText('Replay from')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: '1 month ago' }))
  expect(ws.startReplayAt).toHaveBeenCalledWith(monthsAgoIso(1))
})

test('no replay running: the chart gets the step-bar controls and no cutoff (live stays the pane\'s own)', () => {
  renderApp(replayDoors())
  expect(chartProps.current.replayControls).toBeTruthy()
  expect(chartProps.current.replayControls.active).toBe(false)
  expect(chartProps.current.replayCutoff).toBeNull()
  expect('liveUpdates' in chartProps.current).toBe(false)
})

test('a replay running: the chart gets the load day, the shown day and live off; the bar steps the workspace', () => {
  const ws = replayDoors({ replayCutoff: '2026-06-10', replayLoadCutoff: '2026-07-01' })
  renderApp(ws)
  const p = chartProps.current
  expect(p).toMatchObject({ replayCutoff: '2026-07-01', replayViewCutoff: '2026-06-10', liveUpdates: false })
  expect(p.replayControls.active).toBe(true)
  p.replayControls.step('2026-06-11')
  expect(ws.stepReplayTo).toHaveBeenCalledWith('2026-06-11')
  p.replayControls.play(true)
  expect(ws.setReplayPlayId).toHaveBeenCalledWith('w-chart')
})

test('a host without the workspace replay: no Bar replay row, no replay props', async () => {
  const user = userEvent.setup()
  renderApp({ stepReplayTo: undefined, startReplayAt: undefined })
  expect(chartProps.current.replayControls).toBeUndefined()
  await user.click(screen.getByRole('button', { name: /more tools/i }))
  expect(screen.queryByRole('button', { name: 'Bar replay' })).toBeNull()
})
