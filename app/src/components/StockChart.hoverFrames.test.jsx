// (2026-11-29, the wheel's late arrival) A RESTING CURSOR LEAVES NO FRAME LOOP. While a page keeps frames coming,
// Chromium aligns input to them (a wheel 1-2 frames late before any page code); a chart's own loops woken by a hover
// were the frames. On the real StockChart (lightweight-charts stubbed):
//   F1 while the cursor moves, the chart has at most ONE animation frame request pending (its loops, and the watermark's
//      hover check, share one chain: adaptiveFrameLoop sharedRaf)
//   F2 within IDLE_AFTER_FRAMES + 1 frames of the last move, it asks none at all (nothing is dirty: no loop runs)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const S = vi.hoisted(() => ({ paneHeights: [300], volPane: null, axisH: 28, axisW: 76, sizeSubs: [] }))
// (review of #3198) the watermark's hover check must really run in this harness: its controller is the real one,
// with `setArmed` counted (the hover path calls it from the frame it asked for on the shared chain)
const W = vi.hoisted(() => ({ armed: 0, made: 0 }))
vi.mock('./chart/watermarkPrimitive', async (orig) => {
  const m = await orig()
  return {
    ...m,
    createWatermarkPrimitive: (...a) => {
      const c = m.createWatermarkPrimitive(...a)
      W.made++
      const set = c.setArmed.bind(c)
      c.setArmed = (v) => { W.armed++; return set(v) }
      return c
    },
  }
})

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
    priceScale: () => ({ applyOptions: () => {}, width: () => S.axisW }),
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
const { IDLE_AFTER_FRAMES } = await import('./chart/adaptiveFrameLoop')

const bars = Array.from({ length: 60 }, (_, i) => {
  const t = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t, o: 100, h: 101, l: 99, c: 100 + (i % 5), v: 1000 + i }
})
const realRaf = globalThis.requestAnimationFrame.bind(globalThis)
const realCaf = globalThis.cancelAnimationFrame.bind(globalThis)
let asked = 0
let maxPending = 0
const frame = () => act(async () => { await new Promise((r) => realRaf(r)) })
const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
afterEach(() => { Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight); globalThis.requestAnimationFrame = realRaf; window.requestAnimationFrame = realRaf; globalThis.cancelAnimationFrame = realCaf; window.cancelAnimationFrame = realCaf })
beforeEach(() => {
  cleanup()
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  Object.assign(S, { paneHeights: [300], volPane: null, axisH: 28, axisW: 76, sizeSubs: [] })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  asked = 0
  // `live`: requests asked and neither run nor cancelled; `maxPending`: the most at once (one chain: never more than one)
  const live = new Set()
  const counting = (fn) => {
    asked++
    const id = realRaf((t) => { live.delete(id); fn(t) })
    live.add(id)
    maxPending = Math.max(maxPending, live.size)
    return id
  }
  const cancelling = (id) => { live.delete(id); return realCaf(id) }
  globalThis.cancelAnimationFrame = cancelling
  window.cancelAnimationFrame = cancelling
  globalThis.requestAnimationFrame = counting
  window.requestAnimationFrame = counting
})

describe('a resting cursor leaves no frame loop', () => {
  it('F1 one animation frame request pending at most while the cursor moves; F2 none once it rests', async () => {
    const { container } = render(<StockChart sym="ENPH" tf="D" barsOverride={bars} showRangeSelector />)
    for (let i = 0; i < 40; i++) await frame()            // mounted and settled
    const targets = [...container.querySelectorAll('div')]
    const perFrame = []
    W.armed = 0
    maxPending = 0
    for (let k = 0; k < 6; k++) {
      asked = 0
      for (const el of targets) el.dispatchEvent(new PointerEvent('pointermove', { bubbles: false, clientX: 100 + k * 5, clientY: 100 }))
      await frame()
      perFrame.push(asked)
    }
    expect(perFrame.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)   // the hover did wake the chart's frame work
    // ...and the watermark's hover check ran on it: the controller exists and its frame callbacks armed it
    expect(W.made).toBeGreaterThan(0)
    expect(W.armed).toBeGreaterThan(0)
    expect(maxPending).toBeLessThanOrEqual(1)                         // F1: one chain
    for (let i = 0; i < IDLE_AFTER_FRAMES + 1; i++) await frame()
    const still = []
    for (let i = 0; i < 6; i++) { asked = 0; await frame(); still.push(asked) }
    expect(still).toEqual([0, 0, 0, 0, 0, 0])
  })
})
