// THE OVERLAY PLACEMENT PASS READS NO LAYOUT IN A FRAME (2026-12-02, speed rig 46922771273 at 4x CPU).
// 98 of the 111 ms of getBoundingClientRect in a timeframe press, in every one of 72 presses, were StockChart's per-frame
// overlay pass: the study stack's and the legend's rects against the container's, two getComputedStyle and the disclosure
// button's offsetHeight, each read after the frame's DOM writes, once per awake frame per chart. They are now measured in
// the ResizeObserver's delivery and kept (as the container's box was on 2026-12-01).
// The real StockChart with `verticalLegend` (the /charts legend), lightweight-charts stubbed (the lookback placement
// harness). jsdom lays nothing out: the rails count the READS, by the element read.
//   R1 (red first) with the observer delivered, awake frames read no rect / style / offset of the stack, legend, container
//   R2 the delivery is where they are read, and the observer watches the stack and the legend
//   R3 CONTROL: before the observer's first delivery the pass measures them itself in a frame (the spy sees real reads),
//      once: later frames read nothing
//   R5 (review of #3728) a legend moved by --price-pane-top or its inline top, with no delivery, is measured again by the
//      next pass (an inline-style anchor, no layout read at rest: R1)
//   R6 (2026-12-29, red first; 22 clicks onto a drawn chart traced at 3x CPU) the lookback bar's box, which the pass took to
//      reading on 12-27, is the observer's too: a chart that drew while hidden reads it in no frame that shows it
//   R7 CONTROL of R6: with no delivery the pass reads it itself in that frame, once
//   R4 the kept boxes are what the pass acts on: a legend past the collapse line collapses at the delivery, not before

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const S = vi.hoisted(() => ({ paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [] }))

vi.mock('lightweight-charts', () => {
  const makeSeries = (isVolume) => ({
    setData: () => {}, update: () => {}, applyOptions: () => {}, options: () => ({}),
    // the VOLUME series answers with the pane the test says it is in (null = not created yet)
    getPane: () => (isVolume
      ? (S.volPane == null ? null : { paneIndex: () => S.volPane, getHeight: () => S.paneHeights[S.volPane] || 0, setStretchFactor: () => {}, getSeries: () => [] })
      : { paneIndex: () => 0, getHeight: () => S.paneHeights[0], setStretchFactor: () => {}, getSeries: () => [] }),
    priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
    priceFormatter: () => ({ format: (v) => String(v) }), data: () => [], moveToPane: () => {},
  })
  const Histogram = { __volume: true }
  const chart = {
    addSeries: (type) => makeSeries(type === Histogram), addCustomSeries: () => makeSeries(true), removeSeries: () => {},
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => S.axisW, options: () => ({ visible: S.axisVisible }) }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => S.axisH,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
      subscribeSizeChange: (fn) => { S.sizeSubs.push(fn) }, unsubscribeSizeChange: () => {},
    }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => S.paneHeights.map((h, i) => ({ getHeight: () => h, paneIndex: () => i, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], attachPrimitive: () => {} })),
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: Histogram, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {},
    createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const { default: StockChart } = await import('./StockChart')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')
const { LOOKBACK_REVEAL_MAX_MS, lookbackPlacementSettled } = await import('./chart/chromeGeometry')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { addInstance, setInstanceInput } = await import('./chart/engine/instanceControls')
const registry = await import('./chart/engine/nativeRegistry')
const { lastCreatedInstance } = await import('./chart/discoveryCatalog')
const { volumePaneRequired, nativeVolumeOwnsPane } = await import('./chart/engine/volumePresentation')

const bars = Array.from({ length: 60 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})

const SETTINGS = {
  indicatorInstances: [
    { instanceId: 'op-rsi', defId: 'rsi', inputs: {}, hidden: false },
    { instanceId: 'op-ma', defId: 'movingAverage', inputs: { source: 'close', period: 20 }, hidden: false },
    { instanceId: 'op-ma2', defId: 'movingAverage', inputs: { source: 'close', period: 50 }, hidden: false },
  ],
}
const noop = () => {}
const frames = (n = 4) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) })

const isLookback = (el) => [...el.children].some((b) => b.tagName === 'BUTTON' && b.textContent.trim() === '3M')
// the read spy: rect / computed style / offsetHeight reads, with the element read and whether a frame callback ran it
const READS = { inRaf: false, log: [] }
// (`by`: the product file that read it, so a neighbour's own loop, e.g. the margin handles', is not counted as this pass)
const note = (kind, el) => { READS.log.push({ kind, el, raf: READS.inRaf, by: (/components\/([A-Za-z/]+)\.jsx?:\d+/.exec(String(new Error().stack)) || [])[1] || 'other' }) }
{
  const g = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () { note('rect', this); return g.call(this) }
  const cs = window.getComputedStyle
  window.getComputedStyle = function (el, ...rest) { note('style', el); return cs.call(window, el, ...rest) }
  const d = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { note('offset', this); return d.get.call(this) } })
  // (R6) the lookback bar has a width here; every other element keeps jsdom's 0
  const w = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { if (!isLookback(this)) return w.get.call(this); note('width', this); return 180 } })
  const raf0 = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = (cb) => raf0((t) => { const was = READS.inRaf; READS.inRaf = true; try { cb(t) } finally { READS.inRaf = was } })
}

const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
let observers = []
class FakeRO {
  constructor(cb) { this.cb = cb; this.els = []; observers.push(this) }
  observe(el) { if (!this.els.includes(el)) this.els.push(el) }
  unobserve(el) { this.els = this.els.filter((x) => x !== el) }
  disconnect() { this.els = [] }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight) })
beforeEach(() => {
  observers = []
  READS.log.length = 0
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  Object.assign(S, { paneHeights: [300], volPane: null, axisH: 28, axisW: 76, axisVisible: true, sizeSubs: [] })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
})

const stackOf = (c) => c.querySelector('[class*="studyStack"]')
async function mountLegend() {
  const r = render(<StockChart sym="ENPH" tf="D" barsOverride={bars} verticalLegend alwaysShowLegend showRangeSelector settingsOverride={SETTINGS} onSettingsPersist={noop} />)
  await vi.waitFor(() => expect(stackOf(r.container)).not.toBeNull(), { timeout: 8000 })
  await frames(6)
  const stack = stackOf(r.container)
  // the pass's observer: the one watching the stack (with no observer, none)
  const ro = observers.find((o) => o.els.includes(stack)) || null
  return { r, stack, ro, chartBox: ro ? ro.els[0] : null }
}
/** the reads of the chrome the pass measures: the stack, and what contains it (the legend, the chart's container) */
const chromeReads = (stack, { raf }) => READS.log.filter((x) => x.raf === raf && x.by === 'StockChart' && x.el instanceof Element
  && (x.el === stack || x.el.contains(stack)) && x.el !== document.documentElement && x.el !== document.body)
const label = (stack) => (x) => `${x.kind}:${x.el === stack ? 'stack' : 'around'}`
const wakeFrames = async (el, n = 6) => {
  for (let i = 0; i < n; i++) {
    act(() => { el.dispatchEvent(new Event('pointermove', { bubbles: true })) })
    await frames(1)
  }
}

describe('the overlay placement pass reads no layout in a frame', () => {
  it('R1 (red first) with the observer delivered, awake frames read no rect, style or offset of the stack, the legend or the container', async () => {
    vi.stubGlobal('ResizeObserver', FakeRO)
    const { stack, ro, chartBox } = await mountLegend()
    expect(ro, 'CONTROL: the pass observes the study stack').not.toBeNull()
    act(() => { ro.cb([{ target: chartBox, contentRect: { width: 600, height: 400 } }], ro) })
    await frames(2)
    READS.log.length = 0
    await wakeFrames(stack, 8)
    expect(chromeReads(stack, { raf: true }).map(label(stack)), 'layout read in a frame by the overlay pass').toEqual([])
  }, 30000)

  it('R2 the delivery is where they are read, and the observer watches the stack and the legend', async () => {
    vi.stubGlobal('ResizeObserver', FakeRO)
    const { stack, ro, chartBox } = await mountLegend()
    expect(ro.els.some((el) => el !== stack && el.contains(stack) && el !== chartBox), 'the legend around the stack is observed').toBe(true)
    READS.log.length = 0
    act(() => { ro.cb([{ target: stack, contentRect: { width: 200, height: 40 } }], ro) })
    const kinds = new Set(chromeReads(stack, { raf: false }).map(label(stack)))
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['rect:around', 'rect:stack', 'style:stack']))
  }, 30000)

  it('R3 CONTROL: before the first delivery the pass measures them itself in a frame, once', async () => {
    vi.stubGlobal('ResizeObserver', FakeRO)
    const { stack } = await mountLegend()          // (no delivery made)
    const first = chromeReads(stack, { raf: true }).map(label(stack))
    expect(first.filter((k) => k === 'rect:stack').length, 'the spy sees the stack rect read in a frame').toBeGreaterThan(0)
    expect(first).toContain('style:stack')
    expect(first).toContain('rect:around')
    READS.log.length = 0
    await wakeFrames(stack, 8)
    expect(chromeReads(stack, { raf: true }).map(label(stack)), 'measured again in a later frame').toEqual([])
  }, 30000)
})

describe('the lookback bar the frame that shows a chart has to place', () => {
  // a chart on a hidden double-buffer layer takes another row's studies (the placement effect runs again, hidden), then is shown
  async function drawnWhileHidden({ deliver }) {
    vi.stubGlobal('ResizeObserver', FakeRO)
    const vis = createBoardVisibility({ layer: true })
    const ui = (settings) => <BoardVisibilityContext.Provider value={vis}><StockChart sym="ENPH" tf="D" barsOverride={bars} verticalLegend alwaysShowLegend showRangeSelector settingsOverride={settings} onSettingsPersist={noop} /></BoardVisibilityContext.Provider>
    const r = render(ui(SETTINGS))
    await vi.waitFor(() => expect(stackOf(r.container)).not.toBeNull(), { timeout: 8000 })
    await frames(6)
    act(() => { vis.set('hidden') })
    const before = observers.length
    r.rerender(ui({ indicatorInstances: [...SETTINGS.indicatorInstances, { instanceId: 'op-rsi2', defId: 'rsi', inputs: { period: 5 }, hidden: false }] }))
    await frames(4)
    const stack = stackOf(r.container)
    const ro = observers.slice(before).find((o) => o.els.length && o.els[0].contains && r.container.contains(o.els[0]) && String(o.cb).includes('runPendingStart')) || null
    expect(ro, 'CONTROL: the placement effect ran again while hidden, with an observer of its own').not.toBeNull()
    if (deliver) act(() => { ro.cb([{ target: ro.els[0], contentRect: { width: 600, height: 400 } }], ro) })
    READS.log.length = 0
    act(() => { vis.set('visible') })
    await frames(5)
    return { r, stack, ro }
  }
  const barReads = () => READS.log.filter((x) => x.raf && x.kind === 'width' && x.by === 'StockChart').length

  it('R6 (red first) a chart that drew while hidden reads the bar in no frame that shows it', async () => {
    await drawnWhileHidden({ deliver: true })
    expect(barReads()).toBe(0)
  }, 30000)

  it('R7 CONTROL: with no delivery the pass reads it itself in that frame, once', async () => {
    await drawnWhileHidden({ deliver: false })
    expect(barReads()).toBe(1)
  }, 30000)
})

describe('the pass acts on the boxes the observer measured', () => {
  it('R4 a legend that grew past the collapse line collapses when the observer delivers it, not before', async () => {
    vi.stubGlobal('ResizeObserver', FakeRO)
    const { r, stack, ro, chartBox } = await mountLegend()
    expect(stackOf(r.container), 'CONTROL: the full legend, with its study stack, is shown').not.toBeNull()
    const g = Element.prototype.getBoundingClientRect
    // the legend around the stack now reaches far below the price pane
    Element.prototype.getBoundingClientRect = function () {
      const b = g.call(this)
      const legend = this !== chartBox && this !== stack && this.contains(stack) && chartBox.parentElement.contains(this)
      return legend ? { top: 0, bottom: 5000, left: 0, right: 0, width: 0, height: 5000 } : b
    }
    try {
      await wakeFrames(stack, 6)
      expect(stackOf(r.container), 'the pass measured the legend itself in a frame').not.toBeNull()
      act(() => { ro.cb([{ target: stack, contentRect: {} }], ro) })
      await frames(6)
      expect(stackOf(r.container), 'the delivered legend bottom was not acted on').toBeNull()
    } finally { Element.prototype.getBoundingClientRect = g }
  }, 30000)

  // (review of #3728, F1) the legend's top follows --price-pane-top on the wrapper and its own inline `top`: neither
  // resizes an observed node, so no delivery comes
  for (const [name, move] of [
    ['--price-pane-top on the wrapper', (r) => { r.container.firstElementChild.style.setProperty('--price-pane-top', '100px') }],
    ['the legend inline top', (r, stack, chartBox) => { let leg = stack; while (leg.parentElement && leg.parentElement !== chartBox.parentElement && !leg.parentElement.contains(chartBox)) leg = leg.parentElement; leg.style.top = '106px' }],
  ]) {
    it(`R5 a legend moved by ${name}, with no delivery, is measured again by the next pass and acted on`, async () => {
      vi.stubGlobal('ResizeObserver', FakeRO)
      const { r, stack, ro, chartBox } = await mountLegend()
      act(() => { ro.cb([{ target: chartBox, contentRect: { width: 600, height: 400 } }], ro) })
      await frames(2)
      expect(stackOf(r.container), 'CONTROL: the full legend is shown').not.toBeNull()
      const g = Element.prototype.getBoundingClientRect
      Element.prototype.getBoundingClientRect = function () {
        const b = g.call(this)
        const legend = this !== chartBox && this !== stack && this.contains(stack) && chartBox.parentElement.contains(this)
        return legend ? { top: 0, bottom: 5000, left: 0, right: 0, width: 0, height: 5000 } : b
      }
      try {
        await wakeFrames(stack, 4)
        expect(stackOf(r.container), 'CONTROL: nothing moved the anchor, so the kept box stands').not.toBeNull()
        READS.log.length = 0
        act(() => { move(r, stack, chartBox) })
        await wakeFrames(chartBox, 6)
        expect(stackOf(r.container), 'the moved legend was not measured again').toBeNull()
      } finally { Element.prototype.getBoundingClientRect = g }
    }, 30000)
  }
})
