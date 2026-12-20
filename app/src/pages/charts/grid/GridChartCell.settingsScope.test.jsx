// app/src/pages/charts/grid/GridChartCell.settingsScope.test.jsx
//
// ⛔⛔ OWNER 2026-12-05 (1a), which REPLACES Policy A (2026-11-02) on the grid: every
// cell follows the member's main chart, and an edit made in a cell lands on that main
// chart. Still never on the global chart_settings seed.
//
// ⭐ THE REAL StockChart, NOT A STAND-IN. The defect lived INSIDE StockChart's
// `handleUpdateChartSettings` (an override with no sink writes `indicatorInstances`
// to the GLOBAL `chart_settings`), so a mocked chart that calls whatever prop it is
// handed would only restate the wiring. Here the chart's own indicator door (the
// Ctrl+I RSI toggle — an ADD on a chart without RSI, a HIDE on one with it) drives
// the write, and the assertion is on what reached the preferences store.
//
// lightweight-charts is the shared jsdom double (mobileScaleAndVolume.test.jsx).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import bars200 from '../../parityBars/ramp200.json'

const H = vi.hoisted(() => ({
  setPref: null,
  prefs: {},
  reset() { H.prefs = {} },
}))

vi.mock('lightweight-charts', () => {
  const makeSeries = (options) => {
    const s = {
      __options: { ...(options || {}) },
      setData: () => {}, update: () => {},
      applyOptions: (o) => { Object.assign(s.__options, o || {}) },
      priceScale: () => ({ applyOptions: () => {}, width: () => 60 }),
      createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => s.__options,
      moveToPane: () => {}, getPane: () => ({ getHeight: () => 300 }),
      dataByIndex: () => null,
    }
    return s
  }
  const timeScale = new Proxy({
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {},
    getVisibleLogicalRange: () => null, getVisibleRange: () => null, setVisibleRange: () => {},
    scrollToPosition: () => {}, scrollPosition: () => 0,
    timeToCoordinate: () => 0, coordinateToTime: () => null,
    logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    options: () => ({}), width: () => 600, height: () => 24, barSpacing: () => 6,
  }, {
    get: (t, p) => {
      if (p in t) return t[p]
      if (typeof p === 'symbol' || p === 'then') return undefined
      return () => undefined
    },
  })
  const chart = {
    addSeries: (_c, options) => makeSeries(options),
    addCustomSeries: (_i, options) => makeSeries(options),
    removeSeries: () => {}, applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 60 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: 'CandlestickSeries', HistogramSeries: 'HistogramSeries', LineSeries: 'LineSeries',
    AreaSeries: 'AreaSeries', BaselineSeries: 'BaselineSeries', BarSeries: 'BarSeries',
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
  }
})

// The preferences store — the ONE place a global write can land. `setPref` is a
// spy every case reads; `prefs` is mutable per case.
vi.mock('../../../hooks/usePreferences', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, default: () => ({ prefs: H.prefs, setPref: H.setPref, loading: false }) }
})
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
// GridChartCell's own header chrome — not under test.
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((_p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span>search</span> }) }
})
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

HTMLCanvasElement.prototype.getContext = function getContext() {
  const ctx = { canvas: null, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: () => {} }), getImageData: () => ({ data: [] }) }
  for (const m of ['clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc',
    'stroke', 'fill', 'save', 'restore', 'setLineDash', 'translate', 'scale', 'rotate', 'setTransform',
    'quadraticCurveTo', 'bezierCurveTo', 'ellipse', 'rect', 'clip', 'drawImage', 'putImageData']) ctx[m] = () => {}
  return ctx
}

const { default: GridChartCell } = await import('./GridChartCell')
const { default: StockChart } = await import('../../../components/StockChart')

const BARS = bars200.bars
// The member's /charts chart widget has its own settings — the "own chart source"
// every unforked grid cell renders, i.e. the case where the override was a WHOLE
// blob and the old fallback copied it (and the new indicator) into global.
const WORKSPACE = JSON.stringify({ widgets: [{ id: 'w1', type: 'chart', opts: { settings: { background: '#101418' } } }] })

const chartSettingsWrites = () => H.setPref.mock.calls.filter(([k]) => k === 'chart_settings')
const rsiOf = (s) => (s?.indicatorInstances || []).filter((i) => i && i.defId === 'rsi' && !i.deleted)
const pressCtrlI = () => act(() => { fireEvent.keyDown(document, { ctrlKey: true, key: 'i', code: 'KeyI' }) })

function renderCell(cell, onChange, writeMainChart = null) {
  return render(
    <GridChartCell
      cell={cell} badge={null} rationale="" scanning={false} onChange={onChange}
      crosshairBus={null} rangeBus={null} isActive={() => true}
      dailyDefaultBars={126} canvasTheme={null} onOpenSettings={writeMainChart ? () => {} : null} onBarsReady={() => {}}
      isMaximized={false} onToggleMaximize={() => {}} deepWarm={false} writeMainChart={writeMainChart}
    />,
  )
}

beforeEach(() => {
  cleanup()
  H.reset()
  H.setPref = vi.fn()
  H.prefs = { charts_workspace_layout: WORKSPACE }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})

// ⭐ OWNER 2026-12-05 (1a), replacing Policy A on the grid: every cell draws the member's MAIN chart, and a
// settings edit made in any cell is written TO the main chart (`writeMainChart`), so the main chart and every
// cell change together. Never to the chart_settings seed (which a main chart with its own settings masks),
// never onto the cell. A per-cell fork stored before (`cell.settings`, `cell.chartType`) is not read.
describe('a multi-chart grid cell edits the main chart', () => {
  it('an indicator ADD is written to the main chart, carrying the main chart\'s look; nothing on the cell, nothing global', () => {
    const onChange = vi.fn()
    const write = vi.fn()
    renderCell({ id: 'c1', sym: 'AAPL', tf: 'D', chartType: null }, onChange, write)
    pressCtrlI()
    expect(write, 'the add reached nowhere — vacuous').toHaveBeenCalled()
    const next = write.mock.calls.at(-1)[0]
    expect(rsiOf(next)).toHaveLength(1)
    expect(next.background).toBe('#101418')
    expect(chartSettingsWrites()).toEqual([])
    expect(onChange.mock.calls.filter(([c]) => c.settings)).toEqual([])
  })

  it('a cell with a stored fork and a Style pick draws the main chart: its edit carries the main chart\'s look and type', () => {
    const write = vi.fn()
    renderCell({ id: 'c2', sym: 'AAPL', tf: 'D', chartType: 'bars', settings: { background: '#000000', chartType: 'line' } }, vi.fn(), write)
    pressCtrlI()
    const next = write.mock.calls.at(-1)[0]
    expect(next.background).toBe('#101418')
    expect(next.chartType).not.toBe('bars')
    expect(next.chartType).not.toBe('line')
  })

  it('the extended-hours toggle writes the main chart', () => {
    const onChange = vi.fn()
    const write = vi.fn()
    renderCell({ id: 'c3', sym: 'AAPL', tf: '5', chartType: null }, onChange, write)
    // (2026-12-19) the main chart's header session switch: its short RTH | EXT form
    fireEvent.click(screen.getByRole('button', { name: 'RTH' }))
    expect(write.mock.calls.at(-1)[0].extendedHoursShading).toBe(false)
    expect(onChange.mock.calls.filter(([c]) => c.settings)).toEqual([])
    expect(chartSettingsWrites()).toEqual([])
  })

  it('no per-cell Style picker and no "Reset to my chart", even on a cell that was forked', () => {
    renderCell({ id: 'c4', sym: 'AAPL', tf: 'D', chartType: 'bars', settings: { background: '#000000' } }, vi.fn(), vi.fn())
    expect(screen.queryByRole('combobox', { name: /chart style/i })).toBeNull()
    expect(screen.queryByText('Reset to my chart')).toBeNull()
  })

  it('the cell gear opens your chart settings', () => {
    renderCell({ id: 'c6', sym: 'AAPL', tf: 'D', chartType: null }, vi.fn(), vi.fn())
    expect(screen.getByRole('button', { name: 'Chart settings' })).toBeTruthy()
  })

  // (2026-12-19, owner: every chart carries the main chart's settings, and an edit made on any chart is the main
  // chart's edit) without a board writer (the screener) the edit reaches the MAIN chart through the own-chart
  // writer: here, with no /charts board saved, its seed. Never the cell's own settings.
  it('without a writer (the screener) there is no gear, and an edit writes the main chart, never the cell', () => {
    const onChange = vi.fn()
    renderCell({ id: 'c7', sym: 'AAPL', tf: 'D', chartType: null }, onChange)
    expect(screen.queryByRole('button', { name: 'Chart settings' })).toBeNull()
    pressCtrlI()
    expect(chartSettingsWrites().length).toBe(1)
    expect(onChange.mock.calls.filter(([c]) => c.settings)).toEqual([])
  })

  it('the sink settles: an edit re-renders the cell a BOUNDED number of times', async () => {
    // Independent QA 2026-11-02: no test bounded the renders of the sink. A sink that wrote on every
    // render would spin here.
    const { Profiler } = await import('react')
    let commits = 0
    const write = vi.fn()
    render(
      <Profiler id="cell" onRender={() => { commits += 1 }}>
        <GridChartCell
          cell={{ id: 'c1', sym: 'AAPL', tf: 'D', chartType: null }} badge={null} rationale="" scanning={false}
          onChange={() => {}} crosshairBus={null} rangeBus={null} isActive={() => true}
          dailyDefaultBars={126} canvasTheme={null} onOpenSettings={() => {}} onBarsReady={() => {}}
          isMaximized={false} onToggleMaximize={() => {}} deepWarm={false} writeMainChart={write}
        />
      </Profiler>,
    )
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    commits = 0
    pressCtrlI()
    await act(async () => { await new Promise((r) => setTimeout(r, 600)) })
    const afterEdit = commits
    expect(write, 'the edit never reached the writer — vacuous').toHaveBeenCalled()
    expect(write.mock.calls.length).toBeLessThanOrEqual(2)
    expect(afterEdit).toBeLessThan(20)
    await act(async () => { await new Promise((r) => setTimeout(r, 600)) })
    expect(commits, 'the cell kept re-rendering after the edit settled').toBe(afterEdit)
    expect(chartSettingsWrites()).toEqual([])
  })
})

describe('the other two scopes are unchanged', () => {
  it('CONTROL — a chart with no home of its own (no override, no sink) still edits the main chart', () => {
    render(<StockChart sym="AAPL" tf="D" barsOverride={BARS} />)
    pressCtrlI()
    const writes = chartSettingsWrites()
    expect(writes.length, 'the global-by-design chart wrote nowhere').toBeGreaterThan(0)
    expect(rsiOf(JSON.parse(writes.at(-1)[1]))).toHaveLength(1)
  })

  it('a ChartPane-shaped host (stored blob + sink, the ChartWidget recipe) stays isolated', () => {
    const stored = []
    render(<StockChart sym="AAPL" tf="D" barsOverride={BARS}
      settingsOverride={{ background: '#222222' }} onSettingsPersist={(s) => stored.push(s)} />)
    pressCtrlI()
    expect(stored.length).toBeGreaterThan(0)
    expect(rsiOf(stored.at(-1))).toHaveLength(1)
    expect(chartSettingsWrites()).toEqual([])
  })
})
