// ⚡ (2026-12-20, GO TO A DATE: 34-75 ms of every series re-set before the chart's draw) A VIEW THAT LANDS CLEAR OF THE
// WINDOW RE-PLACES IT, on the real renderer.
//
// Traced on production (rig-coverage de-trace, held and origin date jumps): the anchor frame's setVisibleLogicalRange
// reached left of the window the load had cut around the present, and the extension (ensureFrom -> extendTo) re-set
// EVERY series with every row from the date to the window's end, in the Enter's task or the scheduler task right after
// it. The anchor frame now asks the window to re-place itself (control.placeFor) before it sets the range: a frame with no
// bar inside the window gets the window a new load would cut for it. (Only the date box's frame asks: a pan, a zoom and the
// range buttons keep extending, as realLwc and netChangePaint.window pin.)
//   J1 a jump years back: the library holds a few screens around the view, cut on the right too (CONTROL: the same jump
//      as an extension held everything from the date to the present)
//   J2 the same picture as a load opened at that view (range in full indices, times, x of the edge bars, prices)
//   J3 a jump forward from a dated view to the present: no cut, the newest bar in the library
//   J4 a frame that overlaps the window is not re-placed (it extends, as before: the window's end stays where it was)
//   J5 the window off (every bar): nothing is re-placed
//   J6 a range set WITHOUT the anchor frame's ask (a range button, a pan) still extends, as before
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

const N = 12000
const T = (i) => 1_500_000_000 + i * 3600
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + (i % 37), high: 104 + (i % 37) + (i % 5), low: 97 + (i % 37) - (i % 3), close: 101 + (i % 29) }))
const VOL = BARS.map((b) => ({ time: b.time, value: 1000 + (b.time % 97) }))
const MA = BARS.map((b, i) => (i < 20 ? { time: b.time } : { time: b.time, value: 101 + (i % 31) }))
const frame = () => new Promise((r) => setTimeout(r, 60))
const SPAN = 200
const DATE_TO = 3000.5                       // the date's last bar at the right edge (+0.5), as the anchor frame sets it
const AT_DATE = { from: DATE_TO - SPAN, to: DATE_TO }
/** what StockChart's applyAnchorFrame does: ask the window to re-place for the frame, then set the range */
const anchorFrame = (b, r) => { const moved = b.chart.window.placeFor(r.from, r.to); b.ts.setVisibleLogicalRange(r); return moved }

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500, timeScale: { rightOffset: 8 } }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  const ma = chart.addSeries(LineSeries, {})
  chart.window.setPrimary(candles)
  return { chart, candles, vol, ma, ts: chart.timeScale() }
}
/** a load opened at the present (`tail` 0) or at a view (`from`, `to`) */
async function open(b, view = null) {
  const from = view ? view.from : N - 1 - SPAN
  const to = view ? view.to : N - 1
  b.chart.window.setWindow(renderWindowRows(to - from, N - 1 - from), { span: to - from, tail: view ? N - 1 - Math.floor(to) : 0 })
  b.candles.setData(BARS); b.vol.setData(VOL); b.ma.setData(MA)
  b.ts.setVisibleLogicalRange({ from, to })
  await frame()
}
function picture(b) {
  const r = b.ts.getVisibleLogicalRange()
  const vr = b.ts.getVisibleRange()
  const from = Math.ceil(r.from)
  const to = Math.floor(r.to)
  return {
    range: [Math.round(r.from * 1000) / 1000, Math.round(r.to * 1000) / 1000],
    times: [vr.from, vr.to],
    xFirst: Math.round(b.ts.logicalToCoordinate(from) * 1000) / 1000,
    xLast: Math.round(b.ts.logicalToCoordinate(to) * 1000) / 1000,
    priceTop: Math.round(b.candles.coordinateToPrice(0) * 1e6) / 1e6,
    priceBottom: Math.round(b.candles.coordinateToPrice(400) * 1e6) / 1e6,
  }
}

describe('a view clear of the render window re-places it', () => {
  it('J1 a jump years back: a few screens around the view, cut on the right too; CONTROL the extension held it all', async () => {
    const b = board(); await open(b)
    expect(b.chart.window.windowStart(), 'NON-VACUITY: the present load is windowed').toBeGreaterThan(DATE_TO)
    expect(anchorFrame(b, AT_DATE), 're-placed').toBe(true)
    await frame()
    const held = rawOf(b.candles).data()
    expect(held.length, 'the library holds a few screens').toBeLessThanOrEqual(1500)
    expect(b.chart.window.windowEnd(), 'cut on the right').not.toBeNull()
    expect(b.chart.window.windowStart()).toBeLessThanOrEqual(AT_DATE.from)
    expect(b.chart.window.windowEnd()).toBeGreaterThan(AT_DATE.to)
    // every series holds the cut (no series widens the library's axis past the candles')
    for (const s of [b.vol, b.ma]) expect(rawOf(s).data().length).toBeLessThanOrEqual(1500)
    // CONTROL: the extension the facade made before (ensureFrom straight on the control) holds every row to the present
    const c = board(); await open(c)
    c.chart.window.ensureFrom(AT_DATE.from, SPAN)
    expect(rawOf(c.candles).data().length, 'CONTROL: an extension keeps the window end').toBeGreaterThan(N - 1 - AT_DATE.to)
  })

  it('J2 the same picture as a load opened at that view', async () => {
    const a = board(); await open(a, AT_DATE)
    const b = board(); await open(b)
    anchorFrame(b, AT_DATE)
    await frame()
    expect(picture(b)).toEqual(picture(a))
    expect(b.chart.window.windowStart()).toBe(a.chart.window.windowStart())
    // (the end: the load's own first view, before its range lands, can move it a reach further: compared as a cut, not a number)
    expect(b.chart.window.windowEnd()).not.toBeNull()
  })

  it('J3 a jump forward from a dated view to the present: no cut, the newest bar in the library', async () => {
    const b = board(); await open(b, AT_DATE)
    expect(b.chart.window.windowEnd(), 'NON-VACUITY: the dated view is cut').not.toBeNull()
    anchorFrame(b, { from: N - 1 - SPAN, to: N - 1 })
    await frame()
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(rawOf(b.candles).data().at(-1).time).toBe(T(N - 1))
    expect(rawOf(b.candles).data().length).toBeLessThanOrEqual(1500)
    const a = board(); await open(a)
    expect(picture(b)).toEqual(picture(a))
  })

  it('J4 a view that overlaps the window still extends: the end stays', async () => {
    const b = board(); await open(b, AT_DATE)
    const we = b.chart.window.windowEnd()
    const ws = b.chart.window.windowStart()
    // a wider frame to the left that still shows the date's bars
    expect(anchorFrame(b, { from: ws - 900, to: AT_DATE.to })).toBe(false)
    await frame()
    expect(b.chart.window.windowStart(), 'NON-VACUITY: the window moved').toBeLessThan(ws)
    expect(b.chart.window.windowEnd(), 'an extension: the end where it was').toBe(we)
  })

  it('J5 the window off (every bar): nothing is re-placed', async () => {
    const b = board(); await open(b)
    b.chart.window.setWindow(null)
    await frame()
    expect(anchorFrame(b, AT_DATE)).toBe(false)
    await frame()
    expect(b.chart.window.windowStart()).toBe(0)
    expect(b.chart.window.windowEnd()).toBeNull()
    expect(rawOf(b.candles).data().length).toBe(N)
  })

  it('J6 a range set without the anchor frame\'s ask still extends: the window end stays', async () => {
    const b = board(); await open(b)
    b.ts.setVisibleLogicalRange(AT_DATE)
    await frame()
    expect(b.chart.window.windowStart()).toBeLessThanOrEqual(AT_DATE.from)
    expect(b.chart.window.windowEnd(), 'an extension: no right cut').toBeNull()
    expect(rawOf(b.candles).data().length).toBeGreaterThan(N - 1 - AT_DATE.to)
  })
})
