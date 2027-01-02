// ⛔ (2027-01-02, a chart that opened zoomed in) UNTIL A CHART'S FIRST DRAW THE FACADE KNOWS THE VIEW THE APP ASKED FOR
// (`window.askedView`), on the REAL renderer. StockChart takes it for "the view before this pass" while there is one
// (StockChart.firstViewKept.test). What it must never do is name a view the library then does not draw, or one after that draw:
//   A1 the premise and the answer: asked, a chart never drawn reports the library's own start view, `askedView` the asked one in
//      full-history indices (the window is on); drawn, `askedView` is null and the library reports what it said
//   A2 a range and then a position before the draw: the view the library then draws (two positions: the last one); a position alone: null
//   A3 under a right cut (a view years back, the window's end left of the newest bar): the asked range is the one drawn
//   A4 any view move whose result is not known here takes it back: null
//   A5 a range alone: older rows joined in front before the draw: null (the numbers mean other bars now); a newest bar appended: still known
//   A10 a range and then a position, the way StockChart asks: the library counts the right edge from the newest bar at the DRAW, so 1, 8 and
//      30 newer bars, older rows in front, or both, and the view it says is still the one that is drawn
//   A6 a compare series on the axis (logical index is not the candle's row): a position's view is the library's
//   A7 a range applied in the call (#6581): the library's own report is right at once, so null
//   A8 the window switched off (the pass-through): null, the app needs no branch
//   A9 after the first draw it is null for good, whatever is asked: every later pass reads the library's report, as before this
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

function board({ rows = BARS, windowed = true, tail = 0 } = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500 }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  chart.window.setPrimary?.(candles)
  if (windowed) chart.window.setWindow(renderWindowRows(150, tail), { span: 150, tail })
  candles.setData(rows); vol.setData(rows === BARS ? VOL : rows.map((b) => ({ time: b.time, value: 5 })))
  return { chart, candles, vol, ts: chart.timeScale(), asked: () => chart.window.askedView() }
}
/** Ask on a board never drawn, read what the facade knows, let the library draw, and compare with what it then reports. */
async function asDrawn(b, ask, tol = 0.02) {
  ask(b)
  const said = b.asked()
  await frame()
  near(said, b.ts.getVisibleLogicalRange(), tol)
  expect(b.asked()).toBe(null)
  return said
}

describe('until its first draw, the render window knows the view that was asked', () => {
  it('A1 the asked range until the library has drawn it, in full-history indices; then null', async () => {
    const b = board()
    expect(b.chart.window.windowStart()).toBeGreaterThan(0)          // (the library's own index is another number)
    expect(b.asked()).toBe(null)
    const start = b.ts.getVisibleLogicalRange()
    expect(start.to - start.from).toBeCloseTo(149, 6)                 // (the premise: 150 candles of 6 px over the whole 900 px box)
    b.ts.setVisibleLogicalRange({ from: N - 391.5, to: N + 20.25 })
    near(b.ts.getVisibleLogicalRange(), start)                        // (...and it goes on reporting that until it draws)
    near(b.asked(), { from: N - 391.5, to: N + 20.25 })
    await frame()
    expect(b.asked()).toBe(null)
    near(b.ts.getVisibleLogicalRange(), { from: N - 391.5, to: N + 20.25 }, 0.02)
  })

  it('A2 a range and then a position before the draw: the view the library draws; a position alone: not known', async () => {
    const one = await asDrawn(board(), (b) => { b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 40 }); b.ts.scrollToPosition(7.5, false) })
    expect(one.to - one.from).toBeCloseTo(260, 1)
    expect(one.to).toBeCloseTo(N - 1 + 7.5, 1)
    const two = await asDrawn(board(), (b) => { b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 40 }); b.ts.scrollToPosition(-5, false); b.ts.scrollToPosition(12, false) })
    expect(two.to).toBeCloseTo(N - 1 + 12, 1)
    const alone = board()
    alone.ts.scrollToPosition(-30, false)
    expect(alone.asked()).toBe(null)
  })

  it('A3 under a right cut: the asked range, in full-history indices', async () => {
    const b = board({ tail: 4000 })
    b.ts.setVisibleLogicalRange({ from: 1850, to: 2000 })
    expect(b.chart.window.windowEnd()).not.toBe(null)                  // (non-vacuity: the newest bar is not in the library)
    b.ts.setVisibleLogicalRange({ from: 1600, to: 1750 })
    near(b.asked(), { from: 1600, to: 1750 })
    await frame()
    near(b.ts.getVisibleLogicalRange(), { from: 1600, to: 1750 }, 0.02)
    // (a position after the range, on a cut chart never drawn, is not compared with the draw: the facade widens the cut at the
    // library's start view before that draw, and the library then counts the queued position from the new end; older than this)
    const p = board({ tail: 4000 })
    p.ts.setVisibleLogicalRange({ from: 1600, to: 1750 })
    p.ts.scrollToPosition(-(N - 1 - 1730), false)
    near(p.asked(), { from: 1580, to: 1730 })
  })

  it('A4 a view move whose result is not known here takes it back', async () => {
    for (const [name, move] of [
      ['scrollToRealTime', (ts) => ts.scrollToRealTime()],
      ['fitContent', (ts) => ts.fitContent()],
      ['resetTimeScale', (ts) => ts.resetTimeScale()],
      ['a right offset', (ts) => ts.applyOptions({ rightOffset: 4 })],
      ['setVisibleRange', (ts) => ts.setVisibleRange({ from: T(N - 120), to: T(N - 1) })],
      ['an animated position', (ts) => ts.scrollToPosition(2, true)],
    ]) {
      const b = board()
      b.ts.setVisibleLogicalRange({ from: N - 300, to: N + 3 })
      expect(b.asked(), name).toBeTruthy()
      move(b.ts)
      expect(b.asked(), name).toBe(null)
    }
    // ...and options that do not move the view leave it known
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 300, to: N + 3 })
    b.ts.applyOptions({ timeVisible: true })
    near(b.asked(), { from: N - 300, to: N + 3 })
  })

  it('A5 older rows joined in front: null; a newest bar appended: still the asked view', async () => {
    const b = board({ rows: BARS.slice(-3000) })
    b.ts.setVisibleLogicalRange({ from: 2700, to: 3005 })
    b.candles.update({ ...BARS[N - 1], time: T(N) })
    near(b.asked(), { from: 2700, to: 3005 })
    b.candles.setData(BARS)                                             // (older rows in front: row 2,700 is another bar)
    expect(b.asked()).toBe(null)
  })

  it('A10 a range and then a position: newer bars, older rows in front, or both, before the draw: the view the library draws', async () => {
    const more = (n) => Array.from({ length: n }, (_, k) => ({ ...BARS[N - 1], time: T(N + k) }))
    for (const [name, join] of [
      ['1 newer bar', (b) => b.candles.update(more(1)[0])],
      ['8 newer bars', (b) => more(8).forEach((x) => b.candles.update(x))],
      ['30 newer bars', (b) => more(30).forEach((x) => b.candles.update(x))],
      ['as many rows, 10 of them newer', (b) => b.candles.setData(BARS.concat(more(10)).slice(-3000))],
      ['older rows in front', (b) => b.candles.setData(BARS)],
      ['older rows in front and 6 newer bars', (b) => b.candles.setData(BARS.concat(more(6)))],
    ]) {
      const b = board({ rows: BARS.slice(-3000) })
      b.ts.setVisibleLogicalRange({ from: 2922, to: 3004 }); b.ts.scrollToPosition(5, false)
      near(b.asked(), { from: 2922, to: 3004 })
      join(b)
      const said = b.asked()
      await frame()
      const drawn = b.ts.getVisibleLogicalRange()
      expect(Math.abs(said.from - drawn.from) + Math.abs(said.to - drawn.to), `${name}: said ${JSON.stringify(said)}, drawn ${JSON.stringify(drawn)}`).toBeLessThan(0.05)
    }
  })

  it('A6 a compare series between the candles: a position is counted on the library\'s axis, and so is its view', async () => {
    const b = board({ windowed: false })
    const extra = []
    for (let i = 0; i < N; i++) { extra.push({ time: T(i), value: 50 }); if (i >= N - 500) extra.push({ time: T(i) + 150, value: 50 }) }
    b.chart.addSeries(LineSeries, {}).setData(extra)
    await asDrawn(b, () => { b.ts.setVisibleLogicalRange({ from: N - 150, to: N + 3 }); b.ts.scrollToPosition(3, false) })
  })

  it('A7 a range applied in the call: the library reports it at once', async () => {
    const b = board({ rows: BARS.slice(-400) })
    rawOf(b.chart).timeScale().setVisibleLogicalRangeNow = function (t) { this.setVisibleLogicalRange(t); this._private__timeScale._internal_setLogicalRange(t) }
    b.ts.setVisibleLogicalRange({ from: 320, to: 404 })
    near(b.asked(), { from: 320, to: 404 })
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

  it('A9 after the first draw it is null for good, whatever is asked', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    expect(b.asked()).toBeTruthy()
    await frame()
    for (const ask of [
      () => b.ts.setVisibleLogicalRange({ from: N - 300, to: N - 40 }),
      () => b.ts.scrollToPosition(3, false),
      () => { b.candles.setData(BARS.slice(0, N - 1000)); b.ts.setVisibleLogicalRange({ from: N - 1200, to: N - 990 }) },
    ]) {
      ask()
      expect(b.asked()).toBe(null)
      await frame()
      expect(b.asked()).toBe(null)
    }
  })
})
