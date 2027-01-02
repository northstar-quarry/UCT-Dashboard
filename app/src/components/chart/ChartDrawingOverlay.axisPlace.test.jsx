// @vitest-environment jsdom
// A DRAWING STANDS ON ITS CANDLE WHILE THE OLDER ROWS ARE STILL JOINING (2027-01-02). For up to a second after a switch the page holds the whole
// history and the chart draws only the rows in view. A point that stands on no candle of its own (placed on a five-minute
// chart, shown on a 15-minute one) is found by its row's place, and the page's place was taken for the chart's: the line stood as
// many candles too far right as the page holds more, and jumped back. Read from the other side, a point placed then landed
// on another candle than the one under the pointer.
//   X1 (red first) the line is drawn on the candles that contain its points, whichever side holds more rows
//   X2 (red first) a point placed meanwhile is the candle under the pointer
//   X3 CONTROL: a point on a candle of this chart, and the same rows on both sides, are drawn as ever
// Mutation proofs: `axisPlace` taken out of xOfSlot -> X1 red; `- ahead` taken out of toChart -> X2 red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'
import ChartDrawingOverlay from './ChartDrawingOverlay'
import { pointChartTime } from './drawingTimeBase'
import { __resetCoarsePointerForTest } from './coarsePointer'

const PX = 10
const T0 = Date.UTC(2026, 10, 9, 14, 30) / 1000     // Monday, 09:30 ET
const bars = Array.from({ length: 50 }, (_, i) => ({ t: T0 + i * 900, o: 20, h: 21, l: 19, c: 20, v: 1000 }))

let ops
function recorder() {
  const noop = () => {}
  return new Proxy({
    moveTo: (x, y) => ops.push([x, y]), lineTo: (x, y) => ops.push([x, y]),
    measureText: () => ({ width: 30 }), createLinearGradient: () => ({ addColorStop: noop }), getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    canvas: { width: 600, height: 500 },
  }, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)), set: () => true })
}

/** A chart that draws `held` alone: a time of no candle it draws has no pixel, a place is a place among `held`. */
function rig(held, props = {}) {
  const panes = [400, 100].map((h) => ({ getHeight: () => h, getHTMLElement: () => null }))
  const at = (t) => { const i = held.findIndex((b) => pointChartTime(b.t) === t); return i < 0 ? null : i }
  const timeScale = {
    height: () => 30, timeToIndex: at, timeToCoordinate: (t) => (at(t) == null ? null : at(t) * PX),
    logicalToCoordinate: (i) => i * PX, coordinateToLogical: (x) => x / PX, getVisibleLogicalRange: () => ({ from: 0, to: 40 }),
    subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
  }
  const chart = {
    panes: () => panes, timeScale: () => timeScale, options: () => ({ layout: { background: { color: '#0f0f0f' } } }), applyOptions: () => {},
    priceScale: () => ({ width: () => 56 }),
  }
  const series = {
    priceScale: () => ({ width: () => 56, options: () => ({ scaleMargins: { top: 0.1, bottom: 0.22 } }) }),
    priceToCoordinate: (p) => 400 - p * 10, coordinateToPrice: (y) => (400 - y) / 10, getPane: () => panes[0],
  }
  const chartRef = createRef(); chartRef.current = chart
  const seriesRef = createRef(); seriesRef.current = series
  const addDrawing = vi.fn(() => 'new')
  const view = render(<div><ChartDrawingOverlay chartRef={chartRef} seriesRef={seriesRef} bars={bars} activeTool={null} setActiveTool={() => {}}
    color="#c9a84c" lineWidth={1} drawings={[]} addDrawing={addDrawing} updateDrawing={() => {}} removeDrawing={() => {}}
    selectedId={null} setSelectedId={() => {}} snapshotHistory={() => {}} tf="15" {...props} /></div>)
  return { addDrawing, canvas: view.container.querySelector('canvas') }
}
/** A line from five minutes into candle 20 to ten minutes into candle 30, at prices 20 and 25; what the painter asked for at those heights. */
const LINE = [{ id: 'l', type: 'trendline', tb: 'unix', color: '#ff00ff', width: 2, points: [{ time: bars[20].t + 300, price: 20 }, { time: bars[30].t + 600, price: 25 }] }]
const ends = () => [200, 150].map((y) => [...new Set(ops.filter((o) => Math.abs(o[1] - y) < 0.5).map((o) => Math.round(o[0])))])

beforeEach(() => {
  ops = []
  __resetCoarsePointerForTest()
  window.matchMedia = vi.fn((q) => ({ media: q, matches: q.includes('pointer: coarse'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recorder())
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 600, height: 500, top: 0, left: 0, right: 600, bottom: 500 })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); __resetCoarsePointerForTest() })

describe('a drawing while the chart draws fewer rows than the page holds', () => {
  it('X1 stands on the candles that contain its points', () => {
    rig(bars.slice(15), { drawings: LINE })
    expect(ends()).toEqual([[50], [150]])                 // candles 20 and 30 are the 5th and the 15th the chart draws
  })
  it('X2 a point placed then is the candle under the pointer', () => {
    const { addDrawing, canvas } = rig(bars.slice(15), { activeTool: 'trendline' })
    const tap = (x, y, id) => { for (const type of ['pointerdown', 'pointerup']) act(() => { canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, isPrimary: true, clientX: x, clientY: y, button: 0 })) }) }
    tap(50, 200, 1); tap(150, 150, 2)
    expect(addDrawing).toHaveBeenCalledTimes(1)
    expect(addDrawing.mock.calls[0][0].points.map((p) => (p.time - T0) / 900)).toEqual([20, 30])
  })
  it('X3 CONTROL the same rows on both sides, and points on candles of their own', () => {
    rig(bars, { drawings: LINE })
    expect(ends()).toEqual([[200], [300]])
    cleanup(); ops = []
    rig(bars.slice(15), { drawings: [{ ...LINE[0], points: [{ time: bars[20].t, price: 20 }, { time: bars[30].t, price: 25 }] }] })
    expect(ends()).toEqual([[50], [150]])
  })
})
