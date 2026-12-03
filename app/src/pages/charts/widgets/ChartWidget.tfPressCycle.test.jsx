// ⚡ (2026-12-02, the timeframe press: cloud rig 46967344880) THE BOARD'S AFTER-PAINT LAYOUT WRITE RE-RENDERS NO PANE OF
// THE PRESSED CHART. The press already shows the new timeframe (usePressedTf: this chart's own state); the board's write
// a frame later lands the same timeframe in `opts`. Every event handler ChartWidget hands its pane closed over `opts`
// (useCallback deps), so the write handed the pane new functions and re-rendered it (and its header, menus and slots)
// for nothing it shows. They are useLatestCallback now: one identity for the widget's life, the newest opts at call time.
//   P1 (red first) the press renders the pane once; the layout write that lands the same timeframe renders it 0 times
//   P2 (control) a write that changes what the pane shows (the watermark position) still renders it, and the handlers
//      read the NEWEST opts (a reset after a tf write keeps the written tf)
import { render, cleanup, act, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { WidgetDoorContext } from '../widgetDoors'
import { WidgetChromeContext } from '../widgetChromeContext'

const N = vi.hoisted(() => ({ chart: 0, pane: 0, props: null, menu: 0 }))
vi.mock('../../../components/StockChart', () => ({
  default: (props) => { N.chart++; N.props = props; return <span data-testid="chart-tf">{props.tf}</span> },
}))
vi.mock('../../../components/chart/pane/ChartPane', async (orig) => {
  const m = await orig()
  const { forwardRef, memo } = await import('react')
  const { samePaneProps } = await import('../../../components/chart/pane/samePaneProps')
  const Real = m.default
  // each render records which props changed since the last one (a red names them)
  let last = null
  const delta = (a, b, path, out, d = 0) => {
    if (Object.is(a, b)) return
    if (d > 6 || !a || !b || typeof a !== 'object' || typeof b !== 'object') { out.push(path); return }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (k !== '_owner' && k !== '_store') delta(a[k], b[k], path + '.' + k, out, d + 1)
  }
  // the counter sits INSIDE the pane's own memo (its real comparator), so it counts the renders the pane does
  return { ...m, default: memo(forwardRef((p, ref) => {
    N.pane++
    const out = []
    if (last) delta(last, p, 'props', out)
    N.changed = out.slice(0, 12)
    last = p
    return <Real {...p} ref={ref} />
  }), samePaneProps) }
})
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }), parsePref: (_r, f) => f }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null, prefetchTickerMeta: () => {} }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchAllTimeframes: () => {} }))

import ChartWidget from './ChartWidget'

const BAR = ['5', '15', '60', 'D', 'W']
const queue = []
const ctl = { setOpts: null, opts: null }
const CHROME = { left: <span>dot</span>, right: <span>controls</span>, dragHandleClass: 'charts-widget-drag-handle' }
const VALUE = {
  groupSyms: { A: 'NVDA', B: null, C: null, D: null }, setGroupSym: () => {}, chartsTheme: 'default',
  setGroupTf: () => {}, registerGroupTf: () => () => {},
  pressChartTf: (chartId, key, base, tf) => { queue.push({ chartId, key, base, tf }); return true },
  crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
  activeChartRef: { current: null }, chartApiById: { current: new Map() },
}
function Wrap() {
  const [opts, setOpts] = useState({ tf: 'D', settings: { header: { timeframes: BAR } } })
  useEffect(() => { ctl.setOpts = setOpts }, [])
  ctl.opts = opts
  return (
    <MemoryRouter initialEntries={['/charts']}>
      <WorkspaceContext.Provider value={VALUE}>
        <WidgetDoorContext.Provider value="w1">
          <WidgetChromeContext.Provider value={CHROME}>
            <ChartWidget color="A" chartId="w1" opts={opts} onOptsChange={(o) => setOpts(o)} />
          </WidgetChromeContext.Provider>
        </WidgetDoorContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

beforeEach(() => { vi.useFakeTimers(); queue.length = 0; Object.assign(N, { chart: 0, pane: 0, props: null }) })
afterEach(() => { cleanup(); vi.useRealTimers() })

function pressAndWrite() {
  render(<Wrap />)
  act(() => { vi.advanceTimersByTime(3000) })
  const b0 = { ...N }
  act(() => { N.props.onTfChange('15') })
  const b1 = { ...N }
  expect(queue.length, 'NON-VACUITY: the press never reached the board queue').toBe(1)
  // the board's write after the paint: the same timeframe lands in opts
  act(() => { ctl.setOpts((o) => ({ ...o, tf: '15' })) })
  const b2 = { ...N }
  const changed = b2.pane > b1.pane ? N.changed : []
  return { changed, press: b1.pane - b0.pane, write: b2.pane - b1.pane, chartAtPress: b1.chart - b0.chart }
}

test('P1 (red first) the press renders the pane once; the layout write that lands the same timeframe renders it 0 times', () => {
  const r = pressAndWrite()
  expect(r.press, 'SCENE: the press did not render the pane').toBeGreaterThan(0)
  expect(r.chartAtPress, 'SCENE: the press did not reach the chart').toBeGreaterThan(0)
  expect(ctl.opts.tf, 'NON-VACUITY: the write never landed').toBe('15')
  expect(r.write, `pane renders for the board write of the timeframe the press already shows (changed: ${r.changed.join(', ')})`).toBe(0)
})

test('P2 (control) a write that changes what the pane shows renders it; the handlers read the newest opts', () => {
  pressAndWrite()
  const before = N.pane
  act(() => { ctl.setOpts((o) => ({ ...o, watermarkPos: { x: 0.2, y: 0.3, anchor: null } })) })
  expect(N.pane - before, 'a watermark move never reached the pane').toBeGreaterThan(0)
  act(() => { N.props.onWatermarkAdjustEnd({ x: 0.5, y: 0.5, anchor: null }) })
  expect(ctl.opts.tf, 'a handler wrote a stale opts over the landed timeframe').toBe('15')
  expect(ctl.opts.watermarkPos).toEqual({ x: 0.5, y: 0.5, anchor: null })
})
