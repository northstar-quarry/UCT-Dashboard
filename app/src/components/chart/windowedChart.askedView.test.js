// ⛔ (2027-01-02, a chart that opened zoomed in) THE FACADE KNOWS THE VIEW THE APP ASKED FOR AND THE LIBRARY HAS NOT DRAWN YET
// (`window.askedView`), on the REAL renderer. StockChart takes it for "the view before this pass" while there is one
// (StockChart.firstViewKept.test). What it must never do is name a view the library then does not draw:
//   A1 the premise and the answer: asked, the library still reports the view before it, `askedView` the asked one in full-history
//      indices (the window is on); drawn, `askedView` is null and the library reports what it said
//   A2 a range and then a position in the same frame, and a position alone: the view the library then draws
//   A3 the same under a right cut (a view years back, the window's end left of the newest bar)
//   A4 any view move whose result is not known here takes it back: null
//   A5 older rows joined in front before the draw: null (the numbers mean other bars now); a newest bar appended: still known
//   A6 a compare series on the axis (logical index is not the candle's row): a position's view is the library's
//   A7 a chart that was never drawn reports the library's own start view (6 px a candle over the whole box), and goes on doing so after
//      a range is asked; a range applied in the call (#6581) is reported at once: null
//   A8 the window switched off (the pass-through): null, the app needs no branch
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

const near = (r, w, tol = 1e-6) => { expect(r, JSON.stringify(w)).toBeTruthy(); expect(Math.abs(r.from - w.from), `${JSON.stringify(r)} ~ ${JSON.stringify(w)}`).toBeLessThan(tol); expect(Math.abs(r.to - w.to), `${JSON.stringify(r)} ~ ${JSON.stringify(w)}`).toBeLessThan(tol) }

function board({ rows = BARS, windowed = true } = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500 }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  chart.window.setPrimary?.(candles)
  if (windowed) chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
  candles.setData(rows); vol.setData(rows === BARS ? VOL : rows.map((b) => ({ time: b.time, value: 5 })))
  return { chart, candles, vol, ts: chart.timeScale(), asked: () => chart.window.askedView() }
}
/** Ask, read what the facade knows, let the library draw, and compare with what it then reports. */
async function asDrawn(b, ask, tol = 0.02) {
  ask()
  const said = b.asked()
  await frame()
  near(said, b.ts.getVisibleLogicalRange(), tol)
  expect(b.asked()).toBe(null)
  return said
}

describe('the render window knows the view that is asked and not drawn yet', () => {
  it('A1 the asked range until the library has drawn it, in full-history indices; then null', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    expect(b.chart.window.windowStart()).toBeGreaterThan(0)          // (the library's own index is another number)
    expect(b.asked()).toBe(null)
    const before = b.ts.getVisibleLogicalRange()
    b.ts.setVisibleLogicalRange({ from: N - 391.5, to: N + 20.25 })
    near(b.ts.getVisibleLogicalRange(), before)                       // (the premise: the library has not moved)
    near(b.asked(), { from: N - 391.5, to: N + 20.25 })
    await frame()
    expect(b.asked()).toBe(null)
    near(b.ts.getVisibleLogicalRange(), { from: N - 391.5, to: N + 20.25 }, 0.02)
  })

  it('A2 a range and a position in one frame, and a position alone: the view the library draws', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const both = await asDrawn(b, () => { b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 40 }); b.ts.scrollToPosition(7.5, false) })
    expect(both.to - both.from).toBeCloseTo(260, 1)                    // (the asked width, not the drawn one's 150)
    expect(both.to).toBeCloseTo(N - 1 + 7.5, 1)
    const alone = await asDrawn(b, () => b.ts.scrollToPosition(-30, false))
    expect(alone.to - alone.from).toBeCloseTo(260, 1)
    // two positions: the last one
    await asDrawn(b, () => { b.ts.scrollToPosition(-5, false); b.ts.scrollToPosition(12, false) })
  })

  it('A3 under a right cut: a range there, and a position that stays inside the cut', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    b.chart.window.setWindow(renderWindowRows(150, 4000), { span: 150, tail: 4000 })
    b.candles.setData(BARS); b.vol.setData(VOL)
    b.ts.setVisibleLogicalRange({ from: 1850, to: 2000 })
    await frame()
    expect(b.chart.window.windowEnd()).not.toBe(null)                  // (non-vacuity: the newest bar is not in the library)
    await asDrawn(b, () => b.ts.setVisibleLogicalRange({ from: 1840, to: 1990 }))
    await asDrawn(b, () => b.ts.scrollToPosition(-(N - 1 - 1980), false))
    expect(b.chart.window.windowEnd()).not.toBe(null)
  })

  it('A4 a view move whose result is not known here takes it back', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    for (const [name, move] of [
      ['scrollToRealTime', () => b.ts.scrollToRealTime()],
      ['fitContent', () => b.ts.fitContent()],
      ['resetTimeScale', () => b.ts.resetTimeScale()],
      ['a right offset', () => b.ts.applyOptions({ rightOffset: 4 })],
      ['setVisibleRange', () => b.ts.setVisibleRange({ from: T(N - 120), to: T(N - 1) })],
      ['an animated position', () => b.ts.scrollToPosition(2, true)],
    ]) {
      b.ts.setVisibleLogicalRange({ from: N - 300, to: N + 3 })
      expect(b.asked(), name).toBeTruthy()
      move()
      expect(b.asked(), name).toBe(null)
      await frame()
    }
    // ...and options that do not move the view leave it known
    b.ts.setVisibleLogicalRange({ from: N - 300, to: N + 3 })
    b.ts.applyOptions({ timeVisible: true })
    near(b.asked(), { from: N - 300, to: N + 3 })
  })

  it('A5 older rows joined in front: null; a newest bar appended: still the asked view', async () => {
    const b = board({ rows: BARS.slice(-3000) })
    b.ts.setVisibleLogicalRange({ from: 2850, to: 3000 })
    await frame()
    b.ts.setVisibleLogicalRange({ from: 2700, to: 3005 })
    b.candles.update({ ...BARS[N - 1], time: T(N) })
    near(b.asked(), { from: 2700, to: 3005 })
    b.candles.setData(BARS)                                             // (3,000 older rows in front: row 2,700 is another bar)
    expect(b.asked()).toBe(null)
    await frame()
  })

  it('A6 a compare series between the candles: a position is counted on the library\'s axis, and so is its view', async () => {
    const b = board({ windowed: false })
    const extra = []
    for (let i = 0; i < N; i++) { extra.push({ time: T(i), value: 50 }); if (i >= N - 500) extra.push({ time: T(i) + 150, value: 50 }) }
    b.chart.addSeries(LineSeries, {}).setData(extra)
    await frame()
    b.ts.scrollToPosition(3, false)
    await frame()
    await asDrawn(b, () => { b.ts.setVisibleLogicalRange({ from: N - 150, to: N + 3 }); b.ts.scrollToPosition(3, false) })
  })

  it('A7 a chart never drawn reports the library\'s own start view; a range applied in the call is reported at once', async () => {
    const b = board({ rows: BARS.slice(-400) })
    near(b.ts.getVisibleLogicalRange(), { from: 250, to: 399 })  // (150 candles of 6 px over the whole 900 px box: no price column yet)
    b.ts.setVisibleLogicalRange({ from: 320, to: 404 })
    near(b.ts.getVisibleLogicalRange(), { from: 250, to: 399 })  // (...and goes on doing so until it draws)
    near(b.asked(), { from: 320, to: 404 })
    rawOf(b.chart).timeScale().setVisibleLogicalRangeNow = function (t) { this.setVisibleLogicalRange(t); this._private__timeScale._internal_setLogicalRange(t) }
    b.ts.setVisibleLogicalRangeNow({ from: 250, to: 402 })
    near(b.ts.getVisibleLogicalRange(), { from: 250, to: 402 }, 0.02)
    expect(b.asked()).toBe(null)
    await frame()
    near(b.ts.getVisibleLogicalRange(), { from: 250, to: 402 }, 0.02)
  })

  it('A8 the window switched off: inert', () => {
    localStorage.setItem(RENDER_WINDOW_OFF_KEY, '1')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const c = createWindowedChart(createChart(el, { width: 900, height: 500 }))
    c.timeScale().setVisibleLogicalRange({ from: 0, to: 10 })
    expect(c.window.askedView()).toBe(null)
  })
})
