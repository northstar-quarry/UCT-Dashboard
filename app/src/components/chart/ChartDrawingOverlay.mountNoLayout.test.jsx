// @vitest-environment jsdom
// ⚡ (2026-11-30, the 40 ms scoreboard) The drawing overlay mounts again on every symbol flip (StockChart gates it on
// `bars?.length`), and its mount read `getBoundingClientRect` of its wrapper: a forced layout of the whole board inside
// the flip's commit (62-75 ms summed over a flip sweep, production, source-mapped). A remount on the same chart takes the
// size the chart's overlay last had (kept by the ResizeObserver); only the first mount on a chart reads layout.
//   M1 (red first) a remount on the same chart (the flip) reads no layout, and keeps the size; the first mount reads once
//   M2 the observer's newest size is what the next remount starts at
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'

const { default: ChartDrawingOverlay } = await import('./ChartDrawingOverlay')

const observers = []
let reads = 0
const realRect = Element.prototype.getBoundingClientRect
beforeEach(() => {
  reads = 0
  observers.length = 0
  Element.prototype.getBoundingClientRect = function () { reads += 1; return realRect.call(this) }
  vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb; observers.push(this) } observe(el) { this.el = el } disconnect() {} })
})
afterEach(() => { cleanup(); Element.prototype.getBoundingClientRect = realRect; vi.unstubAllGlobals() })

const bars = [{ t: '2026-01-02', o: 10, h: 12, l: 9, c: 11, v: 100 }, { t: '2026-01-05', o: 11, h: 14, l: 10, c: 13, v: 120 }]
function props() {
  const pane = { getHeight: () => 400, getHTMLElement: () => null }
  const chart = {
    panes: () => [pane],
    timeScale: () => ({
      height: () => 30, coordinateToLogical: () => 1, logicalToCoordinate: () => 100, timeToCoordinate: () => 100,
      getVisibleLogicalRange: () => ({ from: 0, to: 2 }),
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
  return { chartRef, seriesRef, bars, activeTool: null, setActiveTool: NOOP, color: '#c9a84c', lineWidth: 1, drawings: [],
    addDrawing: () => 'id', updateDrawing: NOOP, removeDrawing: NOOP, selectedId: null, setSelectedId: NOOP,
    undo: NOOP, redo: NOOP, snapshotHistory: NOOP, savedColors: [], repeatMode: false }
}

describe('the drawing overlay remounts without a layout read', () => {
  it('M1 (red first) the first mount reads once; a remount on the same chart reads none and keeps the size', () => {
    const p = props()
    const view = render(<div><ChartDrawingOverlay {...p} /></div>)
    expect(reads, 'NON-VACUITY: the first mount on a chart measures').toBe(1)
    act(() => { observers.at(-1).cb([{ contentRect: { width: 640, height: 360 } }]) })
    view.unmount()
    reads = 0
    const { container } = render(<div><ChartDrawingOverlay {...p} /></div>)
    expect(reads, 'a flip remount forced a layout read').toBe(0)
    expect(container.querySelector('canvas').style.width).toBe('640px')
  })
  it('M2 another chart still measures on its first mount', () => {
    render(<div><ChartDrawingOverlay {...props()} /></div>)
    render(<div><ChartDrawingOverlay {...props()} /></div>)
    expect(reads).toBe(2)
  })
})
