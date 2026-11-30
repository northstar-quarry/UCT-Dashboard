// (2026-11-30) the zoomed-out conflation switch (chart/conflationSwitch.js), on the real production build as patched.
//   C1 the switch: off by default, the build constant turns it on, a per-browser '0' / '1' wins over the build
//   C2 FAITHFUL: zoomed out with conflation on, a one-bar spike (high and low) is still drawn: the drawn candle extremes
//      reach the spike's own coordinates, and the line through a spike reaches it (no hidden spike)
//   C3 at a normal zoom conflation does nothing (the same drawing as off)
//   C4 zoomed out, a tick on the newest bar is a plain update(); a historical update is refused by the library (the
//      append path then falls back to a full set of that series: StockChart `_applyData`)
import { describe, it, expect, beforeAll } from 'vitest'
import { resolveConflationSwitch, conflationTimeScaleOptions, CONFLATION_STORAGE_KEY } from './conflationSwitch'
import { loadChartLibraryBuilds } from '../../testing/chartLibraryBuilds'

describe('C1 the switch', () => {
  it('off by default; build on; a browser value wins', () => {
    expect(resolveConflationSwitch({})).toBe(false)
    expect(resolveConflationSwitch({ buildConst: '1' })).toBe(true)
    expect(resolveConflationSwitch({ buildConst: '1', read: (k) => (k === CONFLATION_STORAGE_KEY ? '0' : null) })).toBe(false)
    expect(resolveConflationSwitch({ read: () => '1' })).toBe(true)
    expect(conflationTimeScaleOptions(false)).toEqual({})
    expect(conflationTimeScaleOptions(true, 2)).toEqual({ enableConflation: true, conflationThresholdFactor: 2 })
  })
})

// a 2D context that records what the library draws
let rects = [], lines = []
let lib
beforeAll(async () => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      if (k === 'fillRect') return (x, y, w, h) => rects.push([x, y, w, h])
      if (k === 'lineTo' || k === 'moveTo') return (x, y) => lines.push([x, y])
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
  lib = (await loadChartLibraryBuilds()).patched
}, 60_000)

const N = 6000
const T0 = 1_790_000_000
const SPIKE = 3001
function build(on, visible) {
  const el = document.createElement('div'); document.body.appendChild(el)
  const chart = lib.createChart(el, { width: 900, height: 500, autoSize: false, timeScale: { minBarSpacing: 0.05, ...conflationTimeScaleOptions(on, 1) } })
  const c = chart.addSeries(lib.CandlestickSeries, { wickVisible: true, borderVisible: false })
  const l = chart.addSeries(lib.LineSeries)
  const rows = Array.from({ length: N }, (_, i) => {
    const base = 100 + Math.sin(i / 300) * 2
    if (i === SPIKE) return { time: T0 + i * 60, open: base, high: 140, low: 70, close: base }
    return { time: T0 + i * 60, open: base, high: base + 0.5, low: base - 0.5, close: base + 0.1 }
  })
  c.setData(rows)
  l.setData(rows.map((r, i) => ({ time: r.time, value: i === SPIKE ? 130 : r.close })))
  chart.timeScale().setVisibleLogicalRange({ from: N - visible, to: N })
  return { chart, c, l }
}
function draw(h) {
  rects = []; lines = []
  h.chart.takeScreenshot()
  return { rects: rects.slice(), lines: lines.slice() }
}

describe('C2-C4 conflation on the real build', () => {
  it('C2 zoomed out (6,000 bars on ~900 px), the spike is still drawn: candle extremes and the line', () => {
    const h = build(true, N)
    expect(h.chart.timeScale().options().enableConflation).toBe(true)
    const d = draw(h)
    const yHigh = h.c.priceToCoordinate(140), yLow = h.c.priceToCoordinate(70)
    const tops = d.rects.map((r) => Math.min(r[1], r[1] + r[3]))
    const bottoms = d.rects.map((r) => Math.max(r[1], r[1] + r[3]))
    expect(Math.min(...tops), 'a wick reaches the spike high').toBeLessThanOrEqual(yHigh + 1)
    expect(Math.max(...bottoms), 'a wick reaches the spike low').toBeGreaterThanOrEqual(yLow - 1)
    const yLine = h.l.priceToCoordinate(130)
    expect(Math.min(...d.lines.map((p) => p[1])), 'the line reaches its spike').toBeLessThanOrEqual(yLine + 1)
    // non-vacuity: conflation is acting (far fewer candle shapes and line points drawn than with it off)
    const off = build(false, N)
    const d0 = draw(off)
    expect(d.rects.length * 2, `conflated ${d.rects.length} rects vs ${d0.rects.length}`).toBeLessThan(d0.rects.length)
    expect(d.lines.length * 2, `conflated ${d.lines.length} line points vs ${d0.lines.length}`).toBeLessThan(d0.lines.length)
    off.chart.remove()
    h.chart.remove()
  })

  it('C3 at a normal zoom, conflation changes nothing drawn', () => {
    const a = build(false, 150), b = build(true, 150)
    expect(JSON.stringify(draw(b))).toBe(JSON.stringify(draw(a)))
    a.chart.remove(); b.chart.remove()
  })

  it('C4 zoomed out: a tick on the newest bar is a plain update; a historical update is refused', () => {
    const h = build(true, N)
    draw(h)
    const last = { time: T0 + (N - 1) * 60, open: 100, high: 101, low: 99, close: 100.7 }
    expect(() => h.c.update(last)).not.toThrow()
    expect(h.c.dataByIndex(N - 1, 0).close).toBe(100.7)
    expect(() => h.c.update({ ...last, time: T0 + (N - 2) * 60 }, true)).toThrow(/conflation/i)
    h.chart.remove()
  })
})
