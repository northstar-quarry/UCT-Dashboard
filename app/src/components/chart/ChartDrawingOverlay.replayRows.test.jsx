// @vitest-environment jsdom
// A POINT PLACED IN DATE REPLAY IS THE CANDLE UNDER THE POINTER (2027-01-02, the second reader of #7212). There the page holds more rows than the chart
// draws (StockChart `drawingBars` is never cut; replayStepper `replayPrefetchLoad` holds one session more), and the chart has empty slots of its own after
// its newest candle (futureWhitespace: 24 plain hours on a one-hour chart). Slot 24 after Tuesday's last candle has the time of Wednesday's last, the
// page's newest row, which is only 16 rows on with extended hours (the default) and 7 with regular hours: taken for that row's place, a line drawn then
// stood 8 and 17 candles too far left.
//   R1 (red first) one hour, a fake scale: a point placed on a candle is that candle
//   R2 CONTROL     the same with no row the chart does not draw
//   R3 (red first) a coin's daily chart: its rows have weekends, the empty slots do not
//   R4 (red first) one hour, the REAL library: where `axisPlace` puts the page's newest row
//   R5 (red first) one hour, the overlay on the REAL library: pressed on the pixel where the library draws the candle
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'
import { createChart, CandlestickSeries, LineSeries } from 'lightweight-charts'
import ChartDrawingOverlay from './ChartDrawingOverlay'
import { axisPlace, pointChartTime } from './drawingTimeBase'
import { buildFutureWhitespace } from './futureWhitespace'
import { createWindowedChart, renderWindowRows } from './windowedChart'
import { __resetCoarsePointerForTest } from './coarsePointer'

const PX = 5
const DAYS = [7, 8, 9, 10, 11, 14, 15, 16]     // December 2026: Monday the 7th to Wednesday the 16th
const hours = (n, h0, min) => DAYS.flatMap((d) => Array.from({ length: n }, (_, h) => ({ t: Date.UTC(2026, 11, d, h0 + h, min) / 1000, o: 20, h: 21, l: 19, c: 20, v: 1000 })))
// [the view, its rows, how many of them the chart draws (the replay stands on Tuesday the 15th), two candles to press on]
const VIEWS = [['extended hours, the default (04:00 to 19:00)', hours(16, 9, 0), 7 * 16, [100, 105]], ['regular hours (09:30 to 15:30)', hours(7, 14, 30), 7 * 7, [40, 45]]]
const said = (t) => (typeof t === 'string' ? t : new Date(t * 1000).toISOString().slice(5, 16))
/** What the library counts on: the candles drawn, then the empty slots StockChart writes after them (FUTURE_MIN: 24 on 60 minutes, 40 on D). */
const axisOf = (rows, n, tf, slots) => { const held = rows.slice(0, n).map((b) => pointChartTime(b.t)); return [...held, ...buildFutureWhitespace(held[n - 1], tf, slots).map((s) => s.time)] }

function recorder() {
  const noop = () => {}
  return new Proxy({
    measureText: () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }), createLinearGradient: () => ({ addColorStop: noop }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }), canvas: { width: 600, height: 500 },
  }, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)), set: () => true })
}
function fakeChart(axis, drawn) {
  const panes = [400, 100].map((h) => ({ getHeight: () => h, getHTMLElement: () => null }))
  const at = (t) => { const i = axis.indexOf(t); return i < 0 ? null : i }
  const timeScale = {
    height: () => 30, timeToIndex: at, timeToCoordinate: (t) => (at(t) == null ? null : at(t) * PX),
    logicalToCoordinate: (i) => i * PX, coordinateToLogical: (x) => x / PX, getVisibleLogicalRange: () => ({ from: 0, to: 108 }),
    subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
  }
  const chart = {
    panes: () => panes, timeScale: () => timeScale, options: () => ({ layout: { background: { color: '#0f0f0f' } } }), applyOptions: () => {},
    priceScale: () => ({ width: () => 56 }),
  }
  const series = {
    priceScale: () => ({ width: () => 56, options: () => ({ scaleMargins: { top: 0.1, bottom: 0.22 } }) }),
    dataByIndex: (i) => (i >= 0 && i < drawn ? {} : null), priceToCoordinate: (p) => 400 - p * 10, coordinateToPrice: (y) => (400 - y) / 10, getPane: () => panes[0],
  }
  return { chart, series }
}
function overlay({ chart, series }, bars, tf) {
  const chartRef = createRef(); chartRef.current = chart
  const seriesRef = createRef(); seriesRef.current = series
  const addDrawing = vi.fn(() => 'new')
  const view = render(<div><ChartDrawingOverlay chartRef={chartRef} seriesRef={seriesRef} bars={bars} activeTool="trendline" setActiveTool={() => {}}
    color="#c9a84c" lineWidth={1} drawings={[]} addDrawing={addDrawing} updateDrawing={() => {}} removeDrawing={() => {}}
    selectedId={null} setSelectedId={() => {}} snapshotHistory={() => {}} tf={tf} /></div>)
  const canvas = view.container.querySelector('canvas')
  const tap = (x, y, id) => { for (const type of ['pointerdown', 'pointerup']) act(() => { canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, isPrimary: true, clientX: x, clientY: y, button: 0 })) }) }
  return { tap, placed: () => { expect(addDrawing).toHaveBeenCalledTimes(1); return addDrawing.mock.calls[0][0].points.map((p) => said(p.time)) } }
}

beforeEach(() => {
  __resetCoarsePointerForTest()
  window.matchMedia = vi.fn((q) => ({ media: q, matches: q.includes('pointer: coarse'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recorder())
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 600, height: 500, top: 0, left: 0, right: 600, bottom: 500 })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); __resetCoarsePointerForTest() })

/** A real chart as StockChart makes it: the windowed facade, the candles up to the replay's day, the hidden line with the empty slots. */
function realChart(rows, cut) {
  const el = document.body.appendChild(document.createElement('div'))
  const chart = createWindowedChart(createChart(el, { width: 600, height: 500 }))
  const series = chart.addSeries(CandlestickSeries, {})
  const slots = chart.addSeries(LineSeries, { priceScaleId: '', lastValueVisible: false, priceLineVisible: false })
  chart.window.setPrimary(series)
  chart.window.setWindow(renderWindowRows(150, 0), { span: 150 })
  series.setData(rows.slice(0, cut).map((b) => ({ time: pointChartTime(b.t), open: b.o, high: b.h, low: b.l, close: b.c })))
  slots.setData(buildFutureWhitespace(pointChartTime(rows[cut - 1].t), '60', 24))
  return { chart, series }
}

describe('a point placed in date replay', () => {
  it.each(VIEWS)('R1 (red first) one hour, %s: it is the candle under the pointer', (_, rows, cut, [a, b]) => {
    const o = overlay(fakeChart(axisOf(rows, cut, '60', 24), cut), rows, '60')
    o.tap(a * PX, 200, 1); o.tap(b * PX, 150, 2)
    expect(o.placed()).toEqual([said(rows[a].t), said(rows[b].t)])
  })

  it.each(VIEWS)('R2 CONTROL one hour, %s: the page holds no row the chart does not draw', (_, rows, cut, [a, b]) => {
    const o = overlay(fakeChart(axisOf(rows, cut, '60', 24), cut), rows.slice(0, cut), '60')
    o.tap(a * PX, 200, 1); o.tap(b * PX, 150, 2)
    expect(o.placed()).toEqual([said(rows[a].t), said(rows[b].t)])
  })

  it("R3 (red first) a coin's daily chart: it is the candle under the pointer", () => {
    const days = Array.from({ length: 60 }, (_, i) => ({ t: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), o: 20, h: 21, l: 19, c: 20, v: 1000 }))
    const o = overlay(fakeChart(axisOf(days, 30, 'D', 40), 30), days, 'D')
    o.tap(20 * PX, 200, 1); o.tap(25 * PX, 150, 2)
    expect(o.placed()).toEqual([days[20].t, days[25].t])
  })

  it.each(VIEWS)('R4 (red first) one hour, %s, the real library: the page\'s newest row stands at its own place', (_, rows, cut) => {
    const { chart, series } = realChart(rows, cut), ts = chart.timeScale(), last = rows.length - 1
    expect([40, cut - 1].map((i) => ts.timeToIndex(pointChartTime(rows[i].t))), 'NON-VACUITY: the candles it draws').toEqual([40, cut - 1])
    expect(ts.timeToIndex(pointChartTime(rows[cut].t) + 1), 'NON-VACUITY: a time of no slot').toBeNull()
    expect(axisPlace(ts, rows, last, series)).toBe(last)
  })

  it.each(VIEWS)('R5 (red first) one hour, %s, the overlay on the real library: pressed where the library draws two candles', async (_, rows, cut, two) => {
    const real = realChart(rows, cut), ts = real.chart.timeScale()
    await new Promise((r) => setTimeout(r, 60))
    const x = two.map((i) => ts.timeToCoordinate(pointChartTime(rows[i].t)))
    expect(x.every((v) => v > 0 && v < 560), `NON-VACUITY: on screen ${x}`).toBe(true)
    expect(x.map((v) => Math.round(ts.coordinateToLogical(v)))).toEqual(two)
    const o = overlay(real, rows, '60')
    o.tap(x[0], 200, 1); o.tap(x[1], 150, 2)
    expect(o.placed()).toEqual(two.map((i) => said(rows[i].t)))
  })
})
