// @vitest-environment jsdom
// ⚡ (2026-12-12, eight linked charts) THE BAR SPACING IS ESTIMATED ONLY IN A FRAME THAT MEASURES.
// Every frame of the drawing overlay estimated the bar spacing (`drawingMeasure.inferBarSeconds`: up to 400 bar times
// read), whether or not a drawing measured anything: 1.0 ms of each next-row press on a board of eight charts, traced,
// with no drawing on any chart. It is asked now at the frame's first measurement and kept for the rest of that frame.
//   B1 (red first) a frame with no measuring drawing estimates no spacing; a frame with two measuring drawings estimates
//      it once, from the chart's bars (the same estimate either way: it is the one function of the same bars)
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'

const spacing = vi.hoisted(() => ({ calls: [] }))
vi.mock('./drawingMeasure', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, inferBarSeconds: (bars) => { const v = real.inferBarSeconds(bars); spacing.calls.push({ bars, v }); return v } }
})
const { default: ChartDrawingOverlay } = await import('./ChartDrawingOverlay')

const observers = []
beforeEach(() => {
  spacing.calls.length = 0
  observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb; observers.push(this) } observe(el) { this.el = el } disconnect() {} })
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const bars = Array.from({ length: 400 }, (_, i) => {
  const d = new Date(Date.UTC(2024, 0, 2) + i * 86400000).toISOString().slice(0, 10)
  return { t: d, o: 10, h: 12, l: 9, c: 11, v: 100 }
})
function props(drawings) {
  const pane = { getHeight: () => 400, getHTMLElement: () => null }
  const chart = {
    panes: () => [pane],
    timeScale: () => ({
      height: () => 30, coordinateToLogical: () => 1, logicalToCoordinate: (i) => 10 + i, timeToCoordinate: () => 100,
      getVisibleLogicalRange: () => ({ from: 0, to: 399 }),
      subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
    }),
    options: () => ({ layout: { background: { color: '#0f0f0f' } } }),
    priceScale: () => ({ width: () => 56 }),
  }
  const series = {
    priceScale: () => ({ width: () => 56, options: () => ({ scaleMargins: { top: 0.1, bottom: 0.22 } }) }),
    priceToCoordinate: (p) => 400 - p * 10, coordinateToPrice: (y) => (400 - y) / 10, getPane: () => pane,
  }
  const chartRef = createRef(); chartRef.current = chart
  const seriesRef = createRef(); seriesRef.current = series
  const NOOP = () => {}
  return { chartRef, seriesRef, bars, activeTool: null, setActiveTool: NOOP, color: '#c9a84c', lineWidth: 1, drawings,
    addDrawing: () => 'id', updateDrawing: NOOP, removeDrawing: NOOP, selectedId: null, setSelectedId: NOOP,
    undo: NOOP, redo: NOOP, snapshotHistory: NOOP, savedColors: [], repeatMode: false }
}
const MEASURES = [
  { id: 'm1', type: 'measure', points: [{ time: bars[10].t, price: 10 }, { time: bars[20].t, price: 11 }] },
  { id: 'm2', type: 'dateRange', points: [{ time: bars[30].t, price: 10 }, { time: bars[60].t, price: 10 }] },
]

describe('the drawing overlay estimates the bar spacing only in a frame that measures', () => {
  it('B1 (red first) no measuring drawing: no estimate; two measuring drawings: one estimate a frame, of the bars', () => {
    const view = render(<div><ChartDrawingOverlay {...props([])} /></div>)
    act(() => { observers.at(-1).cb([{ contentRect: { width: 640, height: 360 } }]) })   // a size: the frames paint
    act(() => { observers.at(-1).cb([{ contentRect: { width: 641, height: 360 } }]) })
    expect(spacing.calls.length, 'a frame with nothing to measure estimated the bar spacing').toBe(0)
    // the same overlay with two measuring drawings: every frame it paints estimates it ONCE, from these bars
    view.rerender(<div><ChartDrawingOverlay {...props(MEASURES)} /></div>)
    const before = spacing.calls.length
    act(() => { observers.at(-1).cb([{ contentRect: { width: 642, height: 360 } }]) })
    const frame = spacing.calls.slice(before)
    expect(frame.length, 'NON-VACUITY: a measuring frame asks for the spacing').toBe(1)
    expect(frame[0].bars).toBe(bars)
    expect(frame[0].v).toBe(86400)
  })
})
