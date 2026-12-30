// ⭐ (2026-12-26, first paint is final) THE FACADE TELLS OF A VIEW THE APP ASKS FOR, IN THE ASKING TASK (`window.onTarget`),
// on the REAL renderer:
//   O1 the premise: lightweight-charts does NOT apply `setVisibleLogicalRange` when asked. Read in the same task the view
//      is still the old one; it moves in the library's next frame (which is when it reports the range change), so a
//      reader keyed on that report alone (StockChart's axis tags) is always at least a frame behind the moved view;
//   O2 `onTarget` is told in a microtask of the asking task (before the library's frame), in FULL-history indices (the
//      window is on: the library's own index differs by its start), exactly the LAST range asked in that task, once;
//   O3 unsubscribed, it is told nothing, also when unsubscribed after the ask and before its microtask (a chart torn down
//      mid-press: StockChart's cleanup relies on this, it keeps no flag of its own); the window switched off (the
//      pass-through), `onTarget` is inert and the app needs no branch;
//   O4 (review of #6577, F1) a range asked and corrected in the SAME task (setCandleFrame / restoreView / updateChart's
//      frame: set in candle rows, then `scrollToPosition`) with a compare series whose extra times push the candle rows
//      off the axis's logical index: nothing is told, so the tags (judged here by StockChart's rule against the library's
//      own newest logical index) never flip; every other view move takes the asked range back the same way;
//   O5 the same on a HALF-SWITCHED axis (the new symbol's candles in, the old symbol's volume still on the axis): no flip;
//   O6 both timings: with a build that applies a range IN THE CALL (#6581's `setVisibleLogicalRangeNow`, emulated here
//      with the library's own `_internal_setLogicalRange`, the call the patch adds), the facade passes it through in full
//      indices and tells the library's OWN resulting range (clamped as it will be drawn), not the asked one; corrected in
//      the same task, it tells nothing.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createChart, CandlestickSeries, HistogramSeries, LineSeries } from 'lightweight-charts'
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
const micro = () => Promise.resolve().then(() => {})

// The axis-tag rule StockChart uses for a told view and for the library's own report: off <=> the view's right edge
// is left of the newest real candle's LOGICAL index (the library's, so a compare series' extra times count).
function tagWatch(chart, candles) {
  const ts = chart.timeScale()
  const newest = () => { const d = candles.data(); return ts.timeToIndex(d[d.length - 1].time, false) }   // (the facade answers in full indices)
  const off = (r) => r.to < newest() - 0.5
  const seen = []
  const un = chart.window.onTarget((r) => seen.push(off(r)))
  return { seen, settled: () => off(ts.getVisibleLogicalRange()), un }
}

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500 }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  chart.window.setPrimary?.(candles)
  chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
  candles.setData(BARS); vol.setData(VOL)
  chart.__candles = candles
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
    b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 200 })       // (asked, then asked again in the same task)
    b.ts.setVisibleLogicalRange({ from: N - 140.5, to: N - 10.5 })
    expect(told).toEqual([])                                          // (not yet: a later call in this task may correct it)
    await micro()
    expect(told).toEqual([{ from: N - 140.5, to: N - 10.5 }])         // once, the last one, before the library's frame
    expect(Math.round(b.ts.getVisibleLogicalRange().to)).toBe(N)      // (the frame has not run)
    // ...and a view left of the window start (the window is extended first): told the same full indices
    b.ts.setVisibleLogicalRange({ from: -40, to: 40 })
    await micro()
    expect(told[1]).toEqual({ from: -40, to: 40 })
    expect(b.chart.window.windowStart()).toBe(0)
  })

  it('O3 unsubscribed it is told nothing; the window off, onTarget is inert', async () => {
    const b = board()
    const told = []
    const off = b.chart.window.onTarget((r) => told.push(r))
    off()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await micro()
    expect(told).toEqual([])
    // unsubscribed AFTER the ask, before the asking task's microtask: told nothing
    const unA = b.chart.window.onTarget((r) => told.push(r))
    b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 150 })
    unA()
    await micro()
    expect(told).toEqual([])
    // (non-vacuity: subscribed through the microtask, the same ask is told)
    const un2 = b.chart.window.onTarget((r) => told.push(r))
    b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 150 })
    await micro()
    expect(told).toEqual([{ from: N - 300, to: N - 150 }])
    un2()
    told.length = 0
    localStorage.setItem(RENDER_WINDOW_OFF_KEY, '1')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const raw = createChart(el, { width: 900, height: 500 })
    const c = createWindowedChart(raw)
    expect(rawOf(c)).toBe(raw)                                        // (the pass-through: the library chart itself)
    const un = c.window.onTarget(() => told.push('x'))
    expect(typeof un).toBe('function')
    c.timeScale().setVisibleLogicalRange({ from: 0, to: 10 })
    await micro()
    expect(told).toEqual([])
  })

  it('O4 set then corrected in one task, a compare series on the axis: the tags never flip', async () => {
    const b = board()
    // the compare series: a time between every one of the newest 2,000 candles (the axis now has 2,000 more slots)
    const extra = []
    for (let i = 0; i < N; i++) { extra.push({ time: T(i), value: 50 }); if (i >= N - 2000) extra.push({ time: T(i) + 150, value: 50 }) }
    const cmp = b.chart.addSeries(LineSeries, {})
    cmp.setData(extra)
    const candles = b.chart.__candles
    await frame()
    b.ts.scrollToPosition(3, false)                                    // the present view
    await frame()
    const w = tagWatch(b.chart, candles)
    expect(w.settled()).toBe(false)
    // setCandleFrame from the present: a range in CANDLE rows (to = N + 3, far left of the logical newest), then the
    // right edge pinned by scrollToPosition, all in one task
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N + 3 })
    b.ts.scrollToPosition(3, false)
    await micro()
    await frame()
    expect(w.settled()).toBe(false)                                    // (it landed on the present)
    expect(w.seen.filter((x) => x !== w.settled())).toEqual([])        // nothing told that the landed view contradicts
    // every other view move in the asking task takes the asked range back too
    for (const move of [
      () => b.ts.scrollToRealTime(),
      () => b.ts.fitContent(),
      () => b.ts.resetTimeScale(),
      () => b.ts.applyOptions({ rightOffset: 4 }),
      () => b.ts.setVisibleRange({ from: T(N - 120), to: T(N - 1) }),
    ]) {
      w.seen.length = 0
      b.ts.setVisibleLogicalRange({ from: N - 150, to: N + 3 })
      move()
      await micro()
      expect(w.seen).toEqual([])
      await frame()
    }
    w.un()
  })

  it('O5 a half-switched axis (new candles, old volume), set then corrected in one task: the tags never flip', async () => {
    const b = board()
    const candles = b.chart.__candles
    b.ts.scrollToPosition(3, false)
    await frame()
    const w = tagWatch(b.chart, candles)
    expect(w.settled()).toBe(false)
    // the switch: the next symbol's candles (its own times, between the last one's) land; its volume has not yet
    const NEXT = BARS.map((x) => ({ ...x, time: x.time + 150, close: x.close + 1 }))
    candles.setData(NEXT)
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N + 3 })          // the new symbol's frame, in its candle rows
    b.ts.scrollToPosition(3, false)
    await micro()
    await frame()
    expect(w.settled()).toBe(false)
    expect(w.seen.filter((x) => x !== w.settled())).toEqual([])
    w.un()
  })

  it('O6 a range applied in the call (#6581): passed through in full indices, the library\'s own range told', async () => {
    const b = board()
    const rawTs = rawOf(b.chart).timeScale()
    const asked = []
    // the build's patch, emulated: queue it exactly as setVisibleLogicalRange does AND apply it to the time scale now
    rawTs.setVisibleLogicalRangeNow = function (t) { asked.push({ ...t }); this.setVisibleLogicalRange(t); this._private__timeScale._internal_setLogicalRange(t) }
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const ws = b.chart.window.windowStart()
    expect(ws).toBeGreaterThan(0)
    const told = []
    b.chart.window.onTarget((r) => told.push({ ...r }))
    // far right of the data: the library clamps it (it keeps some bars in view), so its range is not the asked one
    b.ts.setVisibleLogicalRangeNow({ from: N + 2000, to: N + 2150 })
    expect(asked[0]).toEqual({ from: N + 2000 - ws, to: N + 2150 - ws })   // (the library's index)
    const landed = b.ts.getVisibleLogicalRange()                         // applied in the call: moved already
    expect(Math.round(landed.to)).not.toBe(N)
    expect(told).toEqual([])
    await micro()
    expect(told.length).toBe(1)
    expect(told[0].to).toBeCloseTo(landed.to, 6)                         // the library's own range...
    expect(told[0].from).toBeCloseTo(landed.from, 6)
    expect(Math.abs(told[0].to - (N + 2150))).toBeGreaterThan(1)       // ...which is not the asked one (non-vacuity)
    // corrected in the same task: nothing told
    b.ts.setVisibleLogicalRangeNow({ from: N - 1200, to: N - 1050 })
    b.ts.scrollToPosition(3, false)
    await micro()
    expect(told.length).toBe(1)
  })
})
