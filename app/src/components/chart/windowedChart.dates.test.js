// DAILY / WEEKLY / MONTHLY BARS WRITTEN IN PLACE, through the facade on the real library (2026-12-10). The library puts its own
// {year, month, day} on the point it is handed; the facade read the point's time after that, could not order it, and filed
// every update as a bar NEWER than the newest: `data()` then listed those weeks twice (a sweep read "78 -> 80 visible bars").
//   D1 an update of the newest bar and restatements of older ones: data() holds each time once, with the new values
//   D2 a restated bar survives the window's extension (a pan left), in the rows and in the library
//   D3 a new bar is appended once
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createChart, CandlestickSeries, HistogramSeries } from 'lightweight-charts'
import { createWindowedChart, rawOf, renderWindowRows, RENDER_WINDOW_OFF_KEY } from './windowedChart'

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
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

const week = (i) => new Date(Date.UTC(1980, 0, 4) + i * 7 * 864e5).toISOString().slice(0, 10)
const bars = (n) => Array.from({ length: n }, (_, i) => Object.freeze({ time: week(i), open: 10, high: 12, low: 8, close: 11 }))
function board(n, windowed = false) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500 }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  chart.window.setPrimary(candles)
  if (windowed) chart.window.setWindow(renderWindowRows(80, 0), { span: 80 })
  candles.setData(bars(n)); vol.setData(bars(n).map((b) => ({ time: b.time, value: 5 })))
  return { chart, candles, vol }
}
const at = (i, close) => ({ time: week(i), open: 10, high: 12, low: 8, close })

describe('date bars written in place', () => {
  it('D1 + D3 each time once, with its new values', () => {
    const { candles, vol } = board(60)
    for (const s of [candles, vol]) {
      const p = (i, v) => (s === candles ? at(i, v) : { time: week(i), value: v })
      s.update(p(57, 11.5), true); s.update(p(58, 11.6), true); s.update(p(59, 11.7))
      const read = () => s.data().map((b) => [b.time, b.close ?? b.value])
      expect(read().length).toBe(60)
      expect(read().slice(-3)).toEqual([[week(57), 11.5], [week(58), 11.6], [week(59), 11.7]])
      s.update(p(59, 11.8)); s.update(p(60, 11.9))
      expect(read().slice(-3)).toEqual([[week(58), 11.6], [week(59), 11.8], [week(60), 11.9]])
      expect(read().length).toBe(61)
      expect(rawOf(s).data().length, 'the library never had them twice').toBe(61)
    }
  })
  it('D2 a restated bar survives an extension of the window', async () => {
    const { chart, candles } = board(2400, true)
    const ws = chart.window.windowStart()
    expect(ws, 'NON-VACUITY: windowed').toBeGreaterThan(0)
    candles.update(at(2397, 11.5), true)
    candles.update(at(2399, 11.7))
    // a pan left: the view still holds bars of the window (a view clear of it re-places the window: windowedChart.jump.test)
    chart.timeScale().setVisibleLogicalRange({ from: ws - 400, to: ws + 40 })
    await new Promise((r) => setTimeout(r, 60))
    expect(chart.window.windowStart(), 'NON-VACUITY: extended').toBeLessThan(ws)
    const raw = rawOf(candles).data()
    for (const rows of [candles.data(), raw]) {
      expect(rows.slice(-3).map((b) => b.close)).toEqual([11.5, 11, 11.7])
      expect(new Set(rows.map((b) => JSON.stringify(b.time))).size).toBe(rows.length)
    }
    expect(candles.data().length).toBe(2400)
  })
})
