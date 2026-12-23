// app/src/components/StockChart.tvFirstBar.test.jsx
//
// PINE_TV_START ON THE REAL StockChart: the chart asks for TradingView's first bar only where the server switched it on,
// hands what it is told to the script's run, and the indicator says so. (Harness: `StockChart.pinePick.test.jsx`'s. Its
// bars come in as an override, which the product never answers for: the exchange and the override are set right here.)
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('lightweight-charts', () => {
  const series = {
    setData: () => {}, update: () => {}, applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0,
    coordinateToPrice: () => 123.456, options: () => ({ priceFormat: { minMove: 0.01 } }), dataByIndex: () => null,
    getPane: () => ({ getHeight: () => 300, paneIndex: () => 0, setStretchFactor: () => {}, getSeries: () => [] }),
    barsInLogicalRange: () => null, data: () => [], seriesType: () => 'Candlestick',
    priceFormatter: () => ({ format: (v) => String(v) }), moveToPane: () => {},
  }
  const timeScale = {
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {},
    getVisibleLogicalRange: () => null, setVisibleRange: () => {}, scrollToPosition: () => {},
    subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
    timeToCoordinate: () => 0, coordinateToTime: () => null, resetTimeScale: () => {},
    options: () => ({}), width: () => 600,
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0,
    timeToIndex: () => 0, height: () => 40, scrollPosition: () => 0,
    subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
    addCustomSeries: () => series,
    removeSeries: () => {}, applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, paneIndex: () => 0, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], attachPrimitive: () => {} }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {},
    createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
    BaselineSeries: {}, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
  }
})
vi.mock('../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, staleSymbols: new Set(), isStreaming: false, status: 'idle' }),
}))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../utils/barsIDB', () => ({
  idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b,
  idbDelete: async () => {}, idbDeleteIntraday: async () => {}, idbCountPresent: async () => 0,
  idbImportPack: async () => {}, idbApplyDelta: async () => {},
  _findRecentBarByT: () => null, _closeMismatch: () => false,
}))
const ASKED = vi.hoisted(() => [])
vi.mock('./chart/engine/tvRunStartStamp', async (importOriginal) => {
  const own = await importOriginal()
  return { ...own, tvRunStartFor: (a) => { ASKED.push(a); return own.tvRunStartFor({ ...a, exchange: 'NYSE Arca', cut: false }) } }
})
// Import AFTER the mocks are registered.
const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const registry = await import('./chart/engine/nativeRegistry')
const { runtimeColumnsFor } = await import('./chart/engine/runtime/runtimeColumns')
const { chartClockNotesFor } = await import('./chart/engine/chartClockNotice')
const { runtimeErrorNoticeFor } = await import('./chart/engine/runtimeErrorNotice')
const { latchRuntimePanePermission, __resetRuntimePanePermission, __permitRuntimePaneForTests } = await import('../lib/runtimePanePermission')
const { sessionBars } = await import('./chart/engine/__tests__/tvFirstBarChart')
const { __resetTvRunStarts } = await import('./chart/engine/tvRunStartStamp')

const FIXTURE = Object.freeze({
  schemaVersion: 1, id: 'u_tv_first_bar', version: 1,
  meta: { name: 'Count', shortName: 'C', category: 'Trend', runtimeHistory: 'listing' },
  placement: { target: 'pane' }, inputs: [],
  compute: { kind: 'runtime', rev: 1, fn: 'runtime:count', outputs: { a: 0 },
    source: '//@version=5\nindicator("Count")\nvar int n = 0\nn += 1\nplot(n, "a")\n' },
  plots: [{ key: 'a', label: 'C', style: 'line', color: 'token:info', width: 1 }],
})
const BARS = sessionBars('2026-06-08', '2026-11-20', 5, true)
const SETTINGS = mergeChartSettings({ indicatorInstances: [{ instanceId: 'tv-1', defId: FIXTURE.id, inputs: {}, hidden: false }] })
const SCOPE = 'tv-first-bar'
const mount = (more = {}) => render(<MemoryRouter><StockChart sym="SPY" tf="5" barsOverride={BARS} settingsOverride={SETTINGS}
  height={400} forceExtendedHours noticeScope={SCOPE} {...more} /></MemoryRouter>)
const said = () => chartClockNotesFor(['tv-1'], SCOPE).map((n) => n.reason)

const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
beforeEach(() => {
  ASKED.length = 0
  __resetTvRunStarts()
  __permitRuntimePaneForTests()
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  for (const k of ['MEMBER_PANE', 'OBJECTS_ONLY_PANE', 'RUNTIME_PANE']) vi.stubEnv(`VITE_PINE_${k}_ENABLED`, '1')
  registry.registerRuntimeLane(runtimeColumnsFor)
  expect(registry.installUserDefinitions([FIXTURE]).errors).toEqual([])
})
afterEach(() => {
  cleanup()
  registry.uninstallUserDefinition(FIXTURE.id)
  registry.registerRuntimeLane(null)
  __resetRuntimePanePermission(); __permitRuntimePaneForTests()
  Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight)
  vi.unstubAllGlobals(); vi.unstubAllEnvs()
})

describe('the chart and the switch', () => {
  it('off: the question is never asked, and the script is refused as today', async () => {
    mount()
    await vi.waitFor(() => expect(runtimeErrorNoticeFor('tv-1', SCOPE)).toMatch(/history is not known to start at the symbol's first bar/), { timeout: 8000 })
    expect(ASKED).toHaveLength(0)
    expect(said()).toEqual([])
  })
  it('on: asked of this chart, drawn from that bar, and said in one sentence', async () => {
    latchRuntimePanePermission({ pine_tv_start_enabled: true })
    mount()
    await vi.waitFor(() => expect(said()).toEqual(['Calculated from Jun 22, 2026, the first bar TradingView uses on this chart.']), { timeout: 8000 })
    expect(runtimeErrorNoticeFor('tv-1', SCOPE)).toBeNull()
    expect(ASKED[0]).toMatchObject({ sym: 'SPY', tf: '5', extended: true, cut: true })      // (cut: these bars are an override)
    expect(ASKED[0].bars).toHaveLength(BARS.length)
    await act(async () => {})
  })
})
