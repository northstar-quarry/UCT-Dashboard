// app/src/components/StockChart.multiPane.test.jsx
//
// ⭐⭐ (2026-12-12, plan V1) ONE INDICATOR, MANY PANES, ON THE REAL StockChart (lightweight-charts stubbed, recording which
// pane each series is added to, the rsPriceHost harness's mocks). One stored instance of a definition whose outputs name
// three panes ('price', its own, 'own2') draws each output in its pane: the line on the candles' pane, the next in a
// pane of its own, the third in a second own pane below it; a member's hidden pane draws nothing; and a saved one-pane
// indicator draws every series in its one pane as before.
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const added = []
vi.mock('lightweight-charts', () => {
  const makeSeries = (opts, paneIndex) => ({
    setData: () => {}, update: () => {}, applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {},
    priceToCoordinate: () => 100, coordinateToPrice: () => 0, options: () => opts || {}, dataByIndex: () => null,
    getPane: () => ({ getHeight: () => 300, paneIndex: () => paneIndex || 0, setStretchFactor: () => {}, getSeries: () => [] }),
    barsInLogicalRange: () => null, data: () => [], seriesType: () => 'Line',
    priceFormatter: () => ({ format: (v) => String(v) }), moveToPane: () => {},
  })
  const timeScale = {
    applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {},
    getVisibleLogicalRange: () => null, setVisibleRange: () => {}, scrollToPosition: () => {},
    subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
    timeToCoordinate: () => 500, coordinateToTime: () => null, resetTimeScale: () => {},
    options: () => ({}), width: () => 600,
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0,
    timeToIndex: () => 0, height: () => 40, scrollPosition: () => 0,
    subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
  }
  const add = (_t, opts, paneIndex) => { added.push({ opts: opts || {}, paneIndex: paneIndex || 0 }); return makeSeries(opts, paneIndex) }
  const chart = {
    addSeries: add, addCandlestickSeries: (o) => add(null, o, 0), addHistogramSeries: (o) => add(null, o, 0),
    addLineSeries: (o) => add(null, o, 0), addAreaSeries: (o) => add(null, o, 0), addBarSeries: (o) => add(null, o, 0),
    addCustomSeries: (_v, o, p) => add(null, o, p),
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

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const registry = await import('./chart/engine/nativeRegistry')

// three columns from one native compute (Bollinger's), each output naming its pane
const BB = registry.getDefinition('bb')
const PRICE = '#ff9800'; const OWN = '#7e57c2'; const OWN2 = '#26a69a'
const fixture = (id, panes) => Object.freeze({
  schemaVersion: 1, id, version: 1, compute: BB.compute,
  meta: { name: 'Multi Pane Fixture', shortName: 'MPF', category: 'Custom', repaint: 'non-repainting' },
  placement: { target: 'pane', pane: { height: 0.2 } },
  inputs: BB.inputs,
  plots: [
    { key: 'upper', label: 'Upper', style: 'line', color: PRICE, ...(panes ? { pane: 'price' } : {}) },
    { key: 'middle', label: 'Middle', style: 'line', color: OWN },
    { key: 'lower', label: 'Lower', style: 'line', color: OWN2, ...(panes ? { pane: 'own2' } : {}) },
  ],
  events: [],
})
const MULTI = fixture('u_mp_fixture1', true)
const SINGLE = fixture('u_mp_fixture2', false)

const bars = Array.from({ length: 80 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})
const mount = (defId, inst = {}) => render(
  <MemoryRouter><StockChart sym="NVDA" tf="D" barsOverride={bars} alwaysShowLegend height={400}
    settingsOverride={mergeChartSettings({ indicatorInstances: [{ instanceId: 'mp-1', defId, inputs: {}, hidden: false, ...inst }] })} /></MemoryRouter>)
const paneOf = (colour) => [...new Set(added.filter((a) => String(a.opts.color || '').toLowerCase() === colour).map((a) => a.paneIndex))]

beforeEach(() => {
  cleanup()
  added.length = 0
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  expect(registry.installUserDefinitions([MULTI, SINGLE]).errors, 'the fixtures install').toEqual([])
})
afterEach(() => {
  cleanup()
  registry.uninstallUserDefinition(MULTI.id)
  registry.uninstallUserDefinition(SINGLE.id)
  vi.unstubAllGlobals()
})

describe('one stored instance, three panes', () => {
  it('the price output on the candles, the rest in two panes of their own, one below the other', async () => {
    mount(MULTI.id)
    await vi.waitFor(() => expect(paneOf(OWN2), 'the second own pane drew').toHaveLength(1), { timeout: 8000 })
    const [price] = paneOf(PRICE); const [own] = paneOf(OWN); const [own2] = paneOf(OWN2)
    expect(price).toBe(0)
    expect(own).toBeGreaterThan(0)
    expect(own2).toBe(own + 1)
  })
  it('a pane the member hid draws nothing; the others draw', async () => {
    mount(MULTI.id, { presentation: { hiddenPanes: ['own2'] } })
    await vi.waitFor(() => expect(paneOf(OWN), 'the own pane drew').toHaveLength(1), { timeout: 8000 })
    expect(paneOf(PRICE)).toEqual([0])
    expect(paneOf(OWN2)).toEqual([])
  })
})

describe('⛔ a saved one-pane indicator draws as before', () => {
  it('every series in its one own pane', async () => {
    mount(SINGLE.id)
    await vi.waitFor(() => expect(paneOf(OWN2)).toHaveLength(1), { timeout: 8000 })
    const panes = new Set([...paneOf(PRICE), ...paneOf(OWN), ...paneOf(OWN2)])
    expect(panes.size).toBe(1)
    expect([...panes][0]).toBeGreaterThan(0)
  })
})
