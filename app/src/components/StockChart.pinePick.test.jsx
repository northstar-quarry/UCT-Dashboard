// app/src/components/StockChart.pinePick.test.jsx
//
// ⭐⭐ PICK ON THE CHART (Pine `confirm = true`, 2026-12-10) on the REAL StockChart.
//
// A runtime document whose script has `input.time(…, confirm = true)` and `input.price(…,
// confirm = true)` declares both as settings with NO default (`runtimeInputs.js::pickOf`); the run
// waits for them (`runtime:awaiting-pick`). The chart arms a one-shot pick by itself, one input after
// another in source order: a time click writes the clicked bar's own open instant (ms, by index into
// the bars the run is handed), a price click the price under the pointer rounded to the scale's step.
// Escape / Cancel keeps the instance waiting and stops the auto-arm; a symbol change cancels it.
// (The chip menu's "Set <title> on chart" rows are `chart/pinePick.js::pickMenuRows`, railed in
// `chart/pinePick.test.js`: this harness has no runtime lane loaded, so a runtime chip is not drawn.)
//
// Harness: `StockChart.rsAnchor.test.jsx`'s (lightweight-charts stubbed, the library's click handlers
// captured), with `coordinateToPrice` answering 123.456 and the scale's `minMove` 0.01.
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

let clickHandlers = []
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
    subscribeClick: (h) => { clickHandlers.push(h) },
    unsubscribeClick: (h) => { clickHandlers = clickHandlers.filter((x) => x !== h) },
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
// Import AFTER the mocks are registered.
const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const registry = await import('./chart/engine/nativeRegistry')
const { findInstance } = await import('./chart/engine/instanceControls')
const { runtimeInputSpecsOf } = await import('./chart/engine/runtime/runtimeInputs')
const { barOpenInstant } = await import('./chart/indicators')
const { DATE_INPUT_PATTERN } = await import('./chart/engine/defSchema')

const DEF_ID = 'u_pine_pick_fixture'
const INST = 'pp-1'
const SYM = 'ENPH'
const SRC = `//@version=5
indicator("Pick fixture")
t = input.time(timestamp("18 May 2022 00:00 +0000"), "Start", confirm = true)
p = input.price(100.5, "Level", confirm = true)
plot(time >= t ? p : na, "a")
`
const FIXTURE = Object.freeze({
  schemaVersion: 1, id: DEF_ID, version: 1,
  meta: { name: 'Pick fixture', shortName: 'PF', category: 'Trend', runtimeHistory: 'listing' },
  placement: { target: 'price' },
  inputs: runtimeInputSpecsOf(SRC).specs,
  compute: { kind: 'runtime', rev: 1, fn: 'runtime:pick-fixture', outputs: { a: 0 }, source: SRC },
  plots: [{ key: 'a', label: 'PF', style: 'line', color: 'token:info', width: 1 }],
})
const bars = Array.from({ length: 80 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})

const settingsFor = (inputs) => mergeChartSettings({
  indicatorInstances: [{ instanceId: INST, defId: DEF_ID, inputs, hidden: false }],
})
const hintEl = () => document.querySelector('[data-pine-pick-hint]')
const fireClick = (param) => { for (const h of [...clickHandlers]) h(param) }

async function mountWith(inputs = {}, { tf = 'D', extra = {} } = {}) {
  const settings = settingsFor(inputs)
  const persisted = []
  const props = { sym: SYM, tf, barsOverride: bars, settingsOverride: settings, alwaysShowLegend: true, height: 400,
    onSettingsPersist: (next) => persisted.push(next), ...extra }
  const out = render(<MemoryRouter><StockChart {...props} /></MemoryRouter>)
  const rerenderWith = (patch) => out.rerender(<MemoryRouter><StockChart {...props} {...patch} /></MemoryRouter>)
  const last = () => { const cs = persisted[persisted.length - 1]; const i = cs && findInstance(cs, INST); return i ? i.inputs : null }
  return { ...out, persisted, last, rerenderWith }
}

const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
beforeEach(() => {
  cleanup()
  clickHandlers = []
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  const r = registry.installUserDefinitions([FIXTURE])
  expect(r.errors, 'the fixture installs').toEqual([])
})
afterEach(() => {
  cleanup()
  registry.uninstallUserDefinition(DEF_ID)
  Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('pick on the chart', () => {
  it('arms itself for a waiting script; the time click writes the bar\'s own open instant, then the price is asked', async () => {
    const { last, persisted, rerenderWith } = await mountWith({})
    await vi.waitFor(() => expect(hintEl()).not.toBeNull(), { timeout: 8000 })
    expect(hintEl().textContent).toContain('Click the chart to set Start. Esc cancels.')
    expect(hintEl().getAttribute('data-pine-pick-kind')).toBe('time')
    // a click past the newest candle (no bar under it) is not a pick
    await act(async () => { fireClick({ time: undefined, point: { x: 590, y: 100 } }) })
    expect(hintEl()).not.toBeNull()
    await act(async () => { fireClick({ time: bars[10].t, logical: 10, point: { x: 200, y: 100 } }) })
    const want = barOpenInstant(bars[10].t, 'D') * 1000
    expect(Number.isInteger(want)).toBe(true)
    expect(last()).toMatchObject({ t: want })
    // the host stores the write and hands it back (`onSettingsPersist` → `settingsOverride`)
    await act(async () => { rerenderWith({ settingsOverride: persisted[persisted.length - 1] }) })
    // the next pick, in source order, arms by itself
    await vi.waitFor(() => expect(hintEl() && hintEl().getAttribute('data-pine-pick-kind')).toBe('price'))
    expect(hintEl().textContent).toContain('Click the chart to set Level.')
    await act(async () => { fireClick({ time: bars[12].t, logical: 12, point: { x: 220, y: 140 } }) })
    expect(last()).toMatchObject({ t: want, p: 123.46 })
    await vi.waitFor(() => expect(hintEl()).toBeNull())
  })

  it('a script with every pick made arms nothing', async () => {
    await mountWith({ t: Date.UTC(2026, 0, 5), p: 101 })
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(hintEl()).toBeNull()
  })

  it('Escape keeps it waiting and does not re-arm by itself', async () => {
    const { persisted } = await mountWith({})
    await vi.waitFor(() => expect(hintEl()).not.toBeNull(), { timeout: 8000 })
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(hintEl()).toBeNull()
    const n = persisted.length
    await act(async () => { fireClick({ time: bars[10].t, logical: 10, point: { x: 200, y: 100 } }) })
    expect(persisted.length, 'a cancelled pick writes nothing').toBe(n)
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(hintEl(), 'not re-armed by itself').toBeNull()
  })

  it('Cancel is the touch twin of Escape', async () => {
    await mountWith({})
    await vi.waitFor(() => expect(hintEl()).not.toBeNull(), { timeout: 8000 })
    await act(async () => { fireEvent.click(document.querySelector('[data-pine-pick-cancel]')) })
    expect(hintEl()).toBeNull()
  })

  it('a symbol change cancels the armed pick', async () => {
    const { rerenderWith, persisted } = await mountWith({})
    await vi.waitFor(() => expect(hintEl()).not.toBeNull(), { timeout: 8000 })
    const n = persisted.length
    await act(async () => { rerenderWith({ sym: 'AAPL' }) })
    // it re-arms for the new symbol's chart by itself only after the change settles; the OLD pick is gone
    const h = hintEl()
    if (h) expect(h.textContent).toContain('set Start')
    expect(persisted.length).toBe(n)
  })
})

// (2026-12-30) A JavaScript program's date and price settings, set the same way. Unlike a Pine `confirm = true` input the
// program runs without them, so nothing arms by itself: the chip's menu does.
describe('a JavaScript program’s settings, set on the chart', () => {
  const JS_ID = 'u_0a1b2c3d4e60'
  const JS_DEF = {
    schemaVersion: 1, id: JS_ID, version: 1,
    meta: { name: 'Placed', shortName: 'Placed', category: 'Custom' }, placement: { target: 'price' },
    inputs: [{ key: 'start', label: 'Start', type: 'string', default: '2026-01-05', pattern: DATE_INPUT_PATTERN, maxLength: 10 },
      { key: 'level', label: 'Level', type: 'float', step: 0.01, pick: 'price' }],
    compute: { kind: 'script', rev: 1, fn: `script:${JS_ID}`, source: "indicator({ outputs: { x: {} }, inputs: { start: { type: 'date', default: '2026-01-05' }, level: { type: 'price' } }, compute(bar) { return { x: bar.input.level } } })" },
    plots: [{ key: 'x', label: 'Placed', style: 'line', color: 'token:info', width: 1 }],
  }
  beforeEach(() => { expect(registry.installUserDefinitions([JS_DEF]).errors).toEqual([]) })
  afterEach(() => { registry.uninstallUserDefinition(JS_ID) })
  const settings = mergeChartSettings({ indicatorInstances: [{ instanceId: INST, defId: JS_ID, inputs: {}, hidden: false }] })
  const arm = async (label) => {
    await vi.waitFor(() => expect(document.querySelector(`[data-instance-id="${INST}"]`)).not.toBeNull(), { timeout: 8000 })
    await act(async () => { fireEvent.contextMenu(document.querySelector(`[data-instance-id="${INST}"]`)) })
    await vi.waitFor(() => expect(document.body.textContent).toContain(label))
    await act(async () => { fireEvent.click([...document.querySelectorAll('button, [role="menuitem"]')].find((b) => b.textContent.trim() === label)) })
    await vi.waitFor(() => expect(hintEl()).not.toBeNull())
  }

  it('PC1 the menu arms it; a click on a bar sets its trading day, a click on the chart the price there', async () => {
    const { persisted, last } = await mountWith({}, { extra: { settingsOverride: settings } })
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(hintEl(), 'nothing is armed by itself').toBeNull()
    await arm('Set Start on chart')
    expect(hintEl().textContent).toContain('Click the chart to set Start. Esc cancels.')
    await act(async () => { fireClick({ time: undefined, point: { x: 590, y: 100 } }) })
    expect(hintEl(), 'a click past the newest bar is not a day').not.toBeNull()
    await act(async () => { fireClick({ time: bars[10].t, logical: 10, point: { x: 200, y: 100 } }) })
    expect(last()).toMatchObject({ start: bars[10].t })
    await vi.waitFor(() => expect(hintEl()).toBeNull())
    await arm('Set Level on chart')
    await act(async () => { fireClick({ time: bars[12].t, logical: 12, point: { x: 220, y: 140 } }) })
    expect(findInstance(persisted[persisted.length - 1], INST).prices).toEqual({ [SYM]: { level: 123.46 } })
  })

  it('PC2 a price already set has a grip; dragging it writes the setting once, and it leaves while a click is asked for', async () => {
    const placed = (over = {}) => mergeChartSettings({ indicatorInstances: [{ instanceId: INST, defId: JS_ID, inputs: { level: 101 }, hidden: false, ...over }] })
    const grip = () => document.querySelector('[data-placed-price="level"]')
    const { last, persisted, rerenderWith } = await mountWith({}, { extra: { settingsOverride: placed(), showDrawingTools: false } })
    expect(grip(), 'a chart without the drawing tools is read only').toBeNull()
    await act(async () => { rerenderWith({ settingsOverride: placed(), showDrawingTools: true }) })
    await vi.waitFor(() => expect(grip()).not.toBeNull(), { timeout: 8000 })
    const n = persisted.length
    await act(async () => {
      fireEvent.pointerDown(grip(), { clientX: 590, clientY: 0, pointerId: 1, button: 0 })
      fireEvent.pointerMove(grip(), { clientX: 590, clientY: 40, pointerId: 1 })
      fireEvent.pointerUp(grip(), { clientX: 590, clientY: 40, pointerId: 1 })
    })
    expect(persisted.length).toBe(n + 1)
    expect(findInstance(persisted[n], INST)).toMatchObject({ inputs: {}, prices: { [SYM]: { level: 123.46 } } })
    await act(async () => { rerenderWith({ settingsOverride: persisted[persisted.length - 1], showDrawingTools: true }) })
    await act(async () => { fireEvent.keyDown(grip(), { key: 'z', ctrlKey: true }) })
    expect(last(), 'taken back').toMatchObject({ level: 101 })
    await act(async () => { rerenderWith({ settingsOverride: placed({ hidden: true }), showDrawingTools: true }) })
    expect(grip(), 'a hidden indicator').toBeNull()
    await act(async () => { rerenderWith({ settingsOverride: placed({ visibility: { preset: 'intraday' } }), showDrawingTools: true }) })
    expect(grip(), 'not shown on this timeframe').toBeNull()
    await act(async () => { rerenderWith({ settingsOverride: placed(), showDrawingTools: true }) })
    await vi.waitFor(() => expect(grip()).not.toBeNull())
    await arm('Set Level on chart')
    expect(grip(), 'out of the way of the click').toBeNull()
  })

  it('PC3 a placed price is this ticker\'s: gone on another, placed there on its own, back on the first; Delete takes it off', async () => {
    const grip = () => document.querySelector('[data-placed-price="level"]')
    const start = mergeChartSettings({ indicatorInstances: [{ instanceId: INST, defId: JS_ID, inputs: {}, hidden: false, prices: { [SYM]: { level: 101 } } }] })
    const { persisted, rerenderWith } = await mountWith({}, { extra: { settingsOverride: start, showDrawingTools: true } })
    const show = (sym, settingsOverride) => act(async () => { rerenderWith({ sym, settingsOverride, showDrawingTools: true }) })
    await vi.waitFor(() => expect(grip()).not.toBeNull(), { timeout: 8000 })
    expect(grip().getAttribute('aria-valuenow')).toBe('101')
    await show('NVDA', start)
    expect(grip()).toBeNull()
    await arm('Set Level on chart')
    await act(async () => { fireClick({ time: bars[12].t, logical: 12, point: { x: 220, y: 140 } }) })
    const both = persisted[persisted.length - 1]
    expect(findInstance(both, INST)).toMatchObject({ inputs: {}, prices: { [SYM]: { level: 101 }, NVDA: { level: 123.46 } } })
    expect(findInstance(both, INST)).not.toHaveProperty('pricesFor')
    await show(SYM, both)
    await vi.waitFor(() => expect(grip()?.getAttribute('aria-valuenow')).toBe('101'))
    await act(async () => { fireEvent.keyDown(grip(), { key: 'Delete' }) })
    expect(findInstance(persisted[persisted.length - 1], INST).prices).toEqual({ NVDA: { level: 123.46 } })
  })
})
