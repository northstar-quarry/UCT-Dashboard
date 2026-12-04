// (2026-11-30) the zoomed-out conflation switch (chart/conflationSwitch.js), on the real production build as patched.
//   C1 the switch: ON by default (2026-12-04), the build constant '0' turns it off, a per-browser '0' / '1' wins over the build
//   C2 FAITHFUL: zoomed out with conflation on, a one-bar spike (high and low) is still drawn: the drawn candle extremes
//      reach the spike's own coordinates, and the line through a spike reaches it (no hidden spike)
//   C3 at a normal zoom conflation does nothing (the same drawing as off)
//   C4 zoomed out, a tick on the newest bar is a plain update(); a minute roll's historical update (the feed's final
//      of the minute that closed, the new minute already held) is APPLIED (chartLibraryPatch: 5.2 as shipped refuses it
//      and the append path fell back to a full set of every series) and the chart draws byte-identical to a fresh set
//   C5 the crosshair answers the same time, bar index and bar with conflation on and off, at every position
import { describe, it, expect, beforeAll } from 'vitest'
import { resolveConflationSwitch, conflationTimeScaleOptions, CONFLATION_STORAGE_KEY } from './conflationSwitch'
import { loadChartLibraryBuilds } from '../../testing/chartLibraryBuilds'

describe('C1 the switch', () => {
  it('on by default; the build constant 0 turns it off; a browser value wins', () => {
    expect(resolveConflationSwitch({})).toBe(true)
    expect(resolveConflationSwitch({ buildConst: '' })).toBe(true)
    expect(resolveConflationSwitch({ buildConst: '0' })).toBe(false)
    expect(resolveConflationSwitch({ buildConst: '0', read: (k) => (k === CONFLATION_STORAGE_KEY ? '1' : null) })).toBe(true)
    expect(resolveConflationSwitch({ buildConst: '1' })).toBe(true)
    expect(resolveConflationSwitch({ buildConst: '1', read: (k) => (k === CONFLATION_STORAGE_KEY ? '0' : null) })).toBe(false)
    expect(resolveConflationSwitch({ read: () => '1' })).toBe(true)
    expect(conflationTimeScaleOptions(false)).toEqual({})
    expect(conflationTimeScaleOptions(true, 2)).toEqual({ enableConflation: true, conflationThresholdFactor: 2 })
  })
})

// a 2D context that records what the library draws
let rects = [], lines = []
let lib, shipped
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
  const builds = await loadChartLibraryBuilds()
  lib = builds.patched
  shipped = builds.shipped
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

  it("C4 zoomed out: a tick is a plain update, and the roll's historical update is applied and drawn as a fresh set", () => {
    const h = build(true, N)
    draw(h)
    const last = { time: T0 + (N - 1) * 60, open: 100, high: 101, low: 99, close: 100.7 }
    expect(() => h.c.update(last)).not.toThrow()
    expect(h.c.dataByIndex(N - 1, 0).close).toBe(100.7)
    // the roll: the live writer puts the new minute, then the feed's final restates the minute that closed
    const next = { time: T0 + N * 60, open: 100.7, high: 100.9, low: 100.6, close: 100.8 }
    const final = { ...last, high: 101.4, close: 100.65 }
    h.c.update(next); h.l.update({ time: next.time, value: next.close })
    expect(() => h.c.update(final, true)).not.toThrow()
    expect(() => h.l.update({ time: final.time, value: final.close }, true)).not.toThrow()
    expect(h.c.dataByIndex(N - 1, 0)).toMatchObject({ time: final.time, high: 101.4, close: 100.65 })
    expect(h.c.dataByIndex(N, 0).time).toBe(next.time)
    // the same rows set fresh on a second chart, the same view: the same drawing, rect for rect and point for point
    const rows = h.c.data().map((r) => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close }))
    const vals = h.l.data().map((r) => ({ time: r.time, value: r.value }))
    const f = build(true, N)
    draw(f)
    f.c.setData(rows); f.l.setData(vals)
    h.chart.timeScale().setVisibleLogicalRange({ from: 0, to: N + 1 })
    f.chart.timeScale().setVisibleLogicalRange({ from: 0, to: N + 1 })
    const a = draw(h), b = draw(f)
    expect(a.rects.length).toBeGreaterThan(50)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    // non-vacuity: the drawing sees the restated bar (the same rows without it draw differently)
    const g = build(true, N)
    draw(g)
    g.c.setData(rows.map((r) => (r.time === final.time ? { ...r, high: 140 } : r))); g.l.setData(vals)
    g.chart.timeScale().setVisibleLogicalRange({ from: 0, to: N + 1 })
    expect(JSON.stringify(draw(g))).not.toBe(JSON.stringify(b))
    h.chart.remove(); f.chart.remove(); g.chart.remove()
  })

  it('C4 control: the library as shipped refuses that historical update while conflating (what the edit removes)', () => {
    const el = document.createElement('div'); document.body.appendChild(el)
    const chart = shipped.createChart(el, { width: 900, height: 500, autoSize: false, timeScale: { minBarSpacing: 0.05, ...conflationTimeScaleOptions(true, 1) } })
    const c = chart.addSeries(shipped.CandlestickSeries)
    c.setData(Array.from({ length: N }, (_, i) => ({ time: T0 + i * 60, open: 100, high: 101, low: 99, close: 100 })))
    chart.timeScale().setVisibleLogicalRange({ from: 0, to: N })
    chart.takeScreenshot()
    expect(() => c.update({ time: T0 + (N - 2) * 60, open: 100, high: 102, low: 99, close: 101 }, true)).toThrow(/conflation/i)
    chart.remove()
  })
})

describe('C5 the crosshair with conflation on and off', () => {
  // the library's own pointer path: a mouseenter, then mousemoves across the plot; what subscribeCrosshairMove reports
  function sweep(on) {
    const h = build(on, N)
    draw(h)
    const seen = []
    h.chart.subscribeCrosshairMove((p) => { const d = p.seriesData && p.seriesData.get(h.c); seen.push([p.time, p.logical, d && d.high, d && d.low, d && d.close]) })
    let hit = null
    for (const n of h.chart.chartElement().querySelectorAll('td, canvas, div')) {
      const before = seen.length
      n.dispatchEvent(new MouseEvent('mouseenter', { clientX: 5, clientY: 200 }))
      n.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 200 }))
      if (seen.length > before) { hit = n; break }
    }
    seen.length = 0
    if (hit) for (let x = 1; x < 800; x += 3) hit.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: 200 }))
    const conflating = draw(h).rects.length
    h.chart.remove()
    return { seen, conflating }
  }
  it('the same time, bar index and bar at every position (and conflation is acting while it is swept)', () => {
    const off = sweep(false), on = sweep(true)
    expect(off.seen.length).toBeGreaterThan(200)
    expect(new Set(off.seen.map((r) => r[0])).size).toBeGreaterThan(200)
    expect(on.conflating * 2).toBeLessThan(off.conflating)
    expect(JSON.stringify(on.seen)).toBe(JSON.stringify(off.seen))
    // the spike bar answers its own high and low under the crosshair, conflated or not
    expect(on.seen.some((r) => r[2] === 140 && r[3] === 70) || on.seen.every((r) => r[1] !== SPIKE)).toBe(true)
  })
})
