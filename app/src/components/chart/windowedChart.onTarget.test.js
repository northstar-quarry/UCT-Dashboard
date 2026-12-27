// ⭐ (2026-12-26, first paint is final) THE FACADE TELLS OF A VIEW THE APP ASKS FOR, IN THE ASKING TASK (`window.onTarget`),
// on the REAL renderer:
//   O1 the premise: lightweight-charts does NOT apply `setVisibleLogicalRange` when asked. Read in the same task the view
//      is still the old one; it moves in the library's next frame (which is when it reports the range change), so a
//      reader keyed on that report alone (StockChart's axis tags) is always at least a frame behind the moved view;
//   O2 `onTarget` is told at once, in FULL-history indices (the window is on: the library's own index differs by its
//      start), exactly the range asked;
//   O3 unsubscribed, it is told nothing; the window switched off (the pass-through), `onTarget` is inert and the app
//      needs no branch.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createChart, CandlestickSeries, HistogramSeries } from 'lightweight-charts'
import { createWindowedChart, rawOf, renderWindowRows, RENDER_WINDOW_OFF_KEY } from './windowedChart'

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
})
beforeEach(() => { localStorage.removeItem(RENDER_WINDOW_OFF_KEY) })

const N = 6000
const T = (i) => 1_500_000_000 + i * 300
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + i % 7, high: 103 + i % 7, low: 98 + i % 7, close: 101 + i % 5 }))
const VOL = BARS.map((b) => ({ time: b.time, value: 1000 + (b.time % 97) }))
const frame = () => new Promise((r) => setTimeout(r, 60))

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500 }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  chart.window.setPrimary?.(candles)
  chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
  candles.setData(BARS); vol.setData(VOL)
  return { chart, ts: chart.timeScale() }
}

describe('the render window tells of a view the app asks for', () => {
  it('O1 the library moves the view only in its next frame (why the tags need the asked view)', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const before = b.ts.getVisibleLogicalRange()
    expect(Math.round(before.to)).toBe(N)
    b.ts.setVisibleLogicalRange({ from: N - 1200, to: N - 1050 })
    const same = b.ts.getVisibleLogicalRange()                       // asked, same task: not moved yet
    expect(Math.round(same.to)).toBe(Math.round(before.to))
    await frame()
    expect(Math.round(b.ts.getVisibleLogicalRange().to)).toBe(N - 1050)
  })

  it('O2 onTarget is told at once, in full-history indices, exactly the range asked', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    expect(b.chart.window.windowStart()).toBeGreaterThan(0)          // (the window is on: full index != the library's)
    const told = []
    b.chart.window.onTarget((r) => told.push({ ...r }))
    b.ts.setVisibleLogicalRange({ from: N - 140.5, to: N - 10.5 })
    expect(told).toEqual([{ from: N - 140.5, to: N - 10.5 }])
    // ...and a view left of the window start (the window is extended first): told the same full indices
    b.ts.setVisibleLogicalRange({ from: -40, to: 40 })
    expect(told[1]).toEqual({ from: -40, to: 40 })
    expect(b.chart.window.windowStart()).toBe(0)
  })

  it('O3 unsubscribed it is told nothing; the window off, onTarget is inert', async () => {
    const b = board()
    const told = []
    const off = b.chart.window.onTarget((r) => told.push(r))
    off()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    expect(told).toEqual([])
    localStorage.setItem(RENDER_WINDOW_OFF_KEY, '1')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const raw = createChart(el, { width: 900, height: 500 })
    const c = createWindowedChart(raw)
    expect(rawOf(c)).toBe(raw)                                        // (the pass-through: the library chart itself)
    const un = c.window.onTarget(() => told.push('x'))
    expect(typeof un).toBe('function')
    c.timeScale().setVisibleLogicalRange({ from: 0, to: 10 })
    expect(told).toEqual([])
  })
})
