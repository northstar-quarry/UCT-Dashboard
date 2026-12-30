// ⚡ (2026-12-04) A RANGE PREPARED BEFORE ITS PRESS (StockChart prepareRange -> window.ensureFrom): on the REAL renderer
//   R1 ensureFrom widens the window to the range and the view on screen does not move
//   R2 the range press that follows hands the library NOTHING (no series re-set): it only moves the view, and lands
//      exactly where asked
//   R3 control: without the preparation the same press re-sets every series (the cost the preparation moves)
//   R4 (2026-12-26) ORIGIN IS PREPARED THE SAME WAY: StockChart prepareOriginRange's extension (ensureFrom(-W/2, W), the view's
//      width W) makes Origin's press (centerFirstBar: the first bar at the centre, setVisibleLogicalRange(-W/2, W/2)) hand
//      the library nothing, and it lands where asked. R5 control: the same Origin press unprepared re-sets every series.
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

const N = 20000
const T = (i) => 1_500_000_000 + i * 300
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + i % 7, high: 103 + i % 7, low: 98 + i % 7, close: 101 + i % 5 }))
const VOL = BARS.map((b) => ({ time: b.time, value: 1000 + (b.time % 97) }))
const MA = BARS.map((b, i) => (i < 20 ? { time: b.time } : { time: b.time, value: 101 + (i % 3) }))
const frame = () => new Promise((r) => setTimeout(r, 60))

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500, timeScale: { rightOffset: 8 } }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  const ma = chart.addSeries(LineSeries, {})
  chart.window.setPrimary(candles)
  chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
  candles.setData(BARS); vol.setData(VOL); ma.setData(MA)
  // what the LIBRARY holds (a re-set of the series for a wider window changes it)
  const held = () => [candles, vol, ma].map((x) => rawOf(x).data().length)
  return { chart, candles, vol, ma, ts: chart.timeScale(), held }
}
// the range a 1Y press frames on this board: the last RANGE bars
// (within the library's default 0.5 px bar floor on a 900 px pane)
const RANGE = 1500
const FROM = N - 1 - RANGE

describe('a range prepared before its press', () => {
  it('R1 ensureFrom widens the window to the range; the view on screen does not move', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const before = b.ts.getVisibleLogicalRange()
    const t0 = rawOf(b.chart).timeScale().getVisibleRange()
    const h0 = b.held()
    expect(b.chart.window.windowStart()).toBeGreaterThan(FROM)
    b.chart.window.ensureFrom(FROM, RANGE)
    await frame()
    expect(b.chart.window.windowStart()).toBeLessThanOrEqual(FROM)
    expect(b.held()[0]).toBeGreaterThan(h0[0])                       // the preparation is where the series are re-set
    const after = b.ts.getVisibleLogicalRange()
    expect(Math.round(after.from)).toBe(Math.round(before.from))
    expect(Math.round(after.to)).toBe(Math.round(before.to))
    const t1 = rawOf(b.chart).timeScale().getVisibleRange()
    expect(t1.from).toBe(t0.from)
    expect(t1.to).toBe(t0.to)
  })

  it('R2 the press after it hands the library nothing and lands exactly where asked', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    b.chart.window.ensureFrom(FROM, RANGE)
    await frame()
    const h1 = b.held()
    b.ts.setVisibleLogicalRange({ from: FROM, to: N + 20 })
    await frame()
    expect(b.held()).toEqual(h1)
    const r = b.ts.getVisibleLogicalRange()
    expect(Math.round(r.from)).toBe(FROM)
    expect(Math.round(r.to)).toBe(N + 20)
  })

  it('R3 control: the same press with no preparation re-sets every series', async () => {
    const b = board()
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const h1 = b.held()
    b.ts.setVisibleLogicalRange({ from: FROM, to: N + 20 })
    await frame()
    const h2 = b.held()
    for (let i = 0; i < 3; i++) expect(h2[i]).toBeGreaterThan(h1[i])
  })

  // Origin on a view W bars wide at the present: what prepareOriginRange widens to, and what centerFirstBar then frames
  const originView = async (b) => {
    b.ts.setVisibleLogicalRange({ from: N - 150, to: N })
    await frame()
    const cur = b.ts.getVisibleLogicalRange()
    return cur.to - cur.from
  }
  // (2026-12-28: with `uct.chart.originPlace` = '0'. On, the pointer hands nothing and the press moves the window: jump.test J7)
  it('R4 Origin prepared on the pointer: its press hands the library nothing and frames the first bar at the centre', async () => {
    const b = board()
    const W = await originView(b)
    b.chart.window.ensureFrom(-W / 2, W)   // prepareOriginRange
    await frame()
    expect(b.chart.window.windowStart()).toBe(0)
    const h1 = b.held()
    b.ts.setVisibleLogicalRange({ from: -W / 2, to: W / 2 })   // centerFirstBar, in the click
    await frame()
    expect(b.held()).toEqual(h1)
    const r = b.ts.getVisibleLogicalRange()
    expect(Math.round(r.from)).toBe(Math.round(-W / 2))
    expect(Math.round(r.to)).toBe(Math.round(W / 2))
  })

  it('R5 control: the same Origin press unprepared re-sets every series in the click', async () => {
    const b = board()
    const W = await originView(b)
    const h1 = b.held()
    b.ts.setVisibleLogicalRange({ from: -W / 2, to: W / 2 })
    await frame()
    const h2 = b.held()
    for (let i = 0; i < 3; i++) expect(h2[i]).toBeGreaterThan(h1[i])
  })
})
