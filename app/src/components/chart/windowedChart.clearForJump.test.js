// A date jump's clear (chart/windowedChart.js clearForJump) on the REAL renderer (lightweight-charts in jsdom):
// every series the library holds is emptied, the caller's pass re-sets what it re-sets, and every series it did NOT
// re-set is handed its own rows (and its live tail) back in a microtask, so no frame can find it empty. Refused when the
// library holds a series the facade did not make, and with the window switched off.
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

const T = (i) => 1_700_000_000 + i * 900
const rows = (from, n) => {
  const c = []
  const v = []
  const l = []
  for (let i = from; i < from + n; i++) {
    c.push({ time: T(i), open: 50 + (i % 7), high: 53 + (i % 7), low: 48 + (i % 7), close: 51 + (i % 5) })
    v.push({ time: T(i), value: 1000 + (i % 97) })
    l.push(i - from < 9 ? { time: T(i) } : { time: T(i), value: 51 + (i % 3) })
  }
  return { c, v, l }
}

/** A facade over a library chart whose series log every setData they are handed (rows per call), the way the app's
 *  recording library does: the wrapper is on the library series before the facade captures its method. */
function board() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const raw = createChart(el, { width: 900, height: 500 })
  const add = raw.addSeries.bind(raw)
  raw.addSeries = (def, o, pane) => {
    const s = add(def, o, pane)
    const set = s.setData.bind(s)
    s.log = []
    s.setData = (d) => { s.log.push(Array.isArray(d) ? d.length : -1); return set(d) }
    return s
  }
  const chart = createWindowedChart(raw)
  const candles = chart.addSeries(CandlestickSeries, {})
  const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol' })
  const ma = chart.addSeries(LineSeries, {})
  const spare = chart.addSeries(LineSeries, {})   // holds nothing
  chart.window.setPrimary(candles)
  chart.window.setWindow(renderWindowRows(300, 0), { span: 300 })
  const A = rows(5000, 3000)
  candles.setData(A.c); vol.setData(A.v); ma.setData(A.l)
  // a live tail planted by update() since the last setData
  candles.update({ time: T(8000), open: 9, high: 10, low: 8, close: 9.5 })
  for (const w of [candles, vol, ma, spare]) rawOf(w).log.length = 0
  return { chart, candles, vol, ma, spare, A }
}
const sets = (w) => rawOf(w).log

describe('a date jump empties every series first, and hands back what its pass did not re-set', () => {
  it('empties every series holding rows; a series re-set in the same task keeps its new rows; one not re-set is handed its own rows and live tail back in a microtask', async () => {
    const b = board()
    const before = { vol: rawOf(b.vol).data(), ma: rawOf(b.ma).data(), candles: rawOf(b.candles).data() }
    expect(before.candles.at(-1).time).toBe(T(8000))
    expect(b.chart.window.clearForJump()).toBe(true)
    // all emptied, now
    expect(rawOf(b.candles).data().length).toBe(0)
    expect(rawOf(b.vol).data().length).toBe(0)
    expect(rawOf(b.ma).data().length).toBe(0)
    // the series holding nothing was not handed anything
    expect(sets(b.spare)).toEqual([])
    // the pass re-sets the candles and the volume only (a new window, clear of the old one)
    const B = rows(100, 2500)
    b.chart.window.setWindow(renderWindowRows(300, 0), { span: 300 })
    b.candles.setData(B.c)
    b.vol.setData(B.v)
    expect(rawOf(b.ma).data().length).toBe(0)
    await null   // the microtask queued by the clear has run: before any frame
    // handed back: its own rows, cut by the window as it stands now (as the facade cuts any series it re-hands)
    const back = rawOf(b.ma).data()
    expect(back.length).toBeGreaterThanOrEqual(before.ma.length)
    expect(back.at(-1)).toEqual(before.ma.at(-1))
    expect(back.slice(-before.ma.length)).toEqual(before.ma)
    expect(rawOf(b.candles).data().at(-1).time).toBe(B.c.at(-1).time)   // re-set rows kept, not the old ones
    expect(rawOf(b.vol).data().at(-1).time).toBe(B.v.at(-1).time)
    // each re-set series was handed exactly two calls (empty, then its rows); the one handed back, empty then its rows
    expect(sets(b.candles)).toEqual([0, rawOf(b.candles).data().length])
    expect(sets(b.vol)).toEqual([0, rawOf(b.vol).data().length])
    expect(sets(b.ma).length).toBe(2)
    expect(sets(b.ma)[0]).toBe(0)
    expect(sets(b.ma)[1]).toBeGreaterThan(before.ma.length)
    expect(sets(b.spare)).toEqual([])
    b.chart.remove()
  })

  it('hands a series back with its live tail (what update() planted since its last setData)', async () => {
    const b = board()
    const tail = rawOf(b.candles).data().at(-1)
    expect(b.chart.window.clearForJump()).toBe(true)
    await null
    expect(rawOf(b.candles).data().at(-1)).toEqual(tail)
    b.chart.remove()
  })

  it('leaves alone a series it could not hand back or that holds nothing; empties and hands back one holding only live points', async () => {
    const b = board()
    const onlyUpdated = b.chart.addSeries(LineSeries, {})   // never set: its rows are not kept here
    onlyUpdated.update({ time: T(7990), value: 5 })
    const emptied = b.chart.addSeries(LineSeries, {})       // set to nothing
    emptied.setData([])
    const live = b.chart.addSeries(LineSeries, {})          // set to nothing, then a live point
    live.setData([])
    live.update({ time: T(7995), value: 6 })
    for (const w of [onlyUpdated, emptied, live]) rawOf(w).log.length = 0
    expect(b.chart.window.clearForJump()).toBe(true)
    expect(sets(onlyUpdated)).toEqual([])
    expect(rawOf(onlyUpdated).data().length).toBe(1)
    expect(sets(emptied)).toEqual([])
    expect(sets(live)).toEqual([0])
    expect(rawOf(live).data().length).toBe(0)
    await null
    expect(rawOf(live).data()).toEqual([{ time: T(7995), value: 6 }])
    b.chart.remove()
  })

  it('refuses, emptying nothing, when the library holds a series the facade did not make', () => {
    const b = board()
    const foreign = rawOf(b.chart).addSeries(LineSeries, {})
    foreign.setData(b.A.l.slice(0, 50))
    const n = rawOf(b.candles).data().length
    expect(b.chart.window.clearForJump()).toBe(false)
    expect(rawOf(b.candles).data().length).toBe(n)
    b.chart.remove()
  })

  it('refuses with the window switched off (the library chart itself, an inert control)', () => {
    localStorage.setItem(RENDER_WINDOW_OFF_KEY, '1')
    const b = board()
    const n = rawOf(b.candles).data().length
    expect(b.chart.window.clearForJump()).toBe(false)
    expect(rawOf(b.candles).data().length).toBe(n)
    b.chart.remove()
  })
})
