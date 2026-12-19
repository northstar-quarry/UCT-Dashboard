// (2026-12-19, switch lever 6) AN INTRADAY LOAD'S WINDOW FLOORS (windowedChart RENDER_WINDOW_INTRADAY_*), on the REAL renderer
// (lightweight-charts 5.2.0 in jsdom):
//   W1 a 1,000-bar intraday load with the intraday floors hands the library its view and margin (a few hundred rows); with
//      the default floors, every row (CONTROL: the floors are what changed)
//   W2 WHAT IS ON SCREEN IS THE SAME FOR ANY WINDOW: the visible candles, volume and line values, and the price scale's
//      visible range, with the window off, at the default floors and at the intraday floors
//   W3 a view moved left of the window extends it BEFORE the frame that paints it: the range lands exactly where asked and
//      every bar in it is held by the library (no blank, no second paint)
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createChart, CandlestickSeries, HistogramSeries, LineSeries } from 'lightweight-charts'
import { createWindowedChart, rawOf, renderWindowRows, RENDER_WINDOW_OFF_KEY, RENDER_WINDOW_INTRADAY_MIN_BARS, RENDER_WINDOW_INTRADAY_MIN_SAVED } from './windowedChart'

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

const N = 1000
const VIEW = 78
const T = (i) => 1_797_000_000 + i * 300                       // 5m bars: intraday (numeric) times
const BARS = Array.from({ length: N }, (_, i) => ({ time: T(i), open: 100 + Math.sin(i / 9) * 5, high: 104 + Math.sin(i / 9) * 5 + (i % 3), low: 96 + Math.sin(i / 9) * 5 - (i % 4), close: 101 + Math.sin(i / 7) * 5 }))
const VOL = BARS.map((b, i) => ({ time: b.time, value: 1000 + ((i * 37) % 900) }))
// a 50-bar EMA computed over the FULL rows (as the app computes every study before setData)
const EMA = (() => { const k = 2 / 51; let e = null; return BARS.map((b) => { e = e == null ? b.close : b.close * k + e * (1 - k); return { time: b.time, value: e } }) })()
const frame = () => new Promise((r) => setTimeout(r, 60))

function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const chart = createWindowedChart(createChart(el, { width: 900, height: 500, timeScale: { rightOffset: 0 } }))
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  const ema = chart.addSeries(LineSeries, {})
  chart.window.setPrimary(candles)
  return { chart, candles, vol, ema, ts: chart.timeScale() }
}
// how: 'off' (every row), 'default' (the floors every load had), 'intraday' (RENDER_WINDOW_INTRADAY_*)
async function load(how) {
  const b = board()
  if (how === 'default') b.chart.window.setWindow(renderWindowRows(VIEW, 0), { span: VIEW })
  if (how === 'intraday') b.chart.window.setWindow(renderWindowRows(VIEW, 0, { minBars: RENDER_WINDOW_INTRADAY_MIN_BARS }), { span: VIEW, minSaved: RENDER_WINDOW_INTRADAY_MIN_SAVED })
  b.candles.setData(BARS); b.vol.setData(VOL); b.ema.setData(EMA)
  b.ts.setVisibleLogicalRange({ from: N - VIEW, to: N - 1 })
  await frame()
  return b
}
/** What is on screen, as the LIBRARY draws it: its own visible range, the candle it holds at each visible index, the volume and
 *  EMA it holds at that candle's time, and the price range. (The app's full-history index is the library's plus the start.) */
function onScreen(b) {
  const rr = rawOf(b.chart).timeScale().getVisibleLogicalRange()
  const ws = b.chart.window.windowStart()
  const from = Math.ceil(rr.from) + ws, to = Math.floor(rr.to) + ws
  const rows = []
  for (let j = Math.ceil(rr.from); j <= Math.floor(rr.to); j++) {
    const c = rawOf(b.candles).dataByIndex(j) || null
    const at = (s) => (c ? rawOf(s).data().find((x) => x.time === c.time) || null : null)
    rows.push([j + ws, c, at(b.vol), at(b.ema)])
  }
  let price = null
  try { price = rawOf(b.chart).priceScale('right').getVisibleRange() } catch { price = 'n/a' }
  return { from, to, rows, price, held: rawOf(b.candles).data().length, ws }
}

describe('an intraday load\'s window floors', () => {
  it('W1 the intraday floors hand the view and margin; CONTROL: the default floors hand every row', async () => {
    const i = onScreen(await load('intraday'))
    expect(i.ws, 'windowed').toBeGreaterThan(0)
    expect(i.held).toBeLessThanOrEqual(RENDER_WINDOW_INTRADAY_MIN_BARS + 250)
    const d = onScreen(await load('default'))
    expect(d.held, 'CONTROL: the 600-row / 1,000-saved floors keep the window off on 1,000 bars').toBe(N)
  })

  it('W2 the same visible candles, volume, EMA values and price range for any window', async () => {
    const off = onScreen(await load('off'))
    expect(off.rows.length, 'NON-VACUITY: a view of the newest bars').toBeGreaterThan(60)
    expect(off.rows.every(([, c, v, e]) => c && v && e), 'NON-VACUITY: every visible bar is held').toBe(true)
    for (const how of ['default', 'intraday']) {
      const s = onScreen(await load(how))
      expect([s.from, s.to], how).toEqual([off.from, off.to])
      expect(s.rows, how).toEqual(off.rows)
      expect(s.price, how).toEqual(off.price)
    }
    expect(off.price && off.price !== 'n/a' && off.price.from < off.price.to, 'NON-VACUITY: a price range').toBe(true)
  })

  it('W3 a view moved left of the window extends it before the frame: exactly where asked, every bar held', async () => {
    const b = await load('intraday')
    const ws = b.chart.window.windowStart()
    expect(ws).toBeGreaterThan(VIEW)
    b.ts.setVisibleLogicalRange({ from: ws - 120, to: ws - 120 + VIEW })
    expect(b.chart.window.windowStart(), 'extended in the same call, before any frame').toBeLessThan(ws - 120)
    await frame()
    const r = b.ts.getVisibleLogicalRange()
    expect([Math.round(r.from), Math.round(r.to)]).toEqual([ws - 120, ws - 120 + VIEW])
    const s = onScreen(b)
    expect(s.rows.every(([, c, v, e]) => c && v && e), 'every bar in the view is held').toBe(true)
    expect(s.rows.map(([, c]) => c.close)).toEqual(s.rows.map(([i]) => BARS[i].close))
  })
})
