// @vitest-environment jsdom
/* 45° snap (Lane Y5 / X9): with the drawing bar's toggle on, a trendline's second tap lands on the nearest
 * 0/45/90° ray from its first point; off, it lands where the finger was. Same deterministic fake chart as
 * ChartDrawingOverlay.touchRouting.test.jsx (price -> 400 - p*10, bar i -> 100 + i*100). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createRef } from 'react'
import ChartDrawingOverlay from './ChartDrawingOverlay'
import { __resetCoarsePointerForTest } from './coarsePointer'

// ── a coarse primary pointer, the way coarsePointer.test installs one ───────
function installMatchMedia({ coarse }) {
  window.matchMedia = vi.fn((q) => ({
    media: q,
    matches: q.includes('pointer: coarse') ? coarse : false,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }))
}

// ── a chart/series pair with a DETERMINISTIC mapping ────────────────────────
const bars = [
  { t: '2026-01-02', o: 10, h: 12, l: 9, c: 11, v: 100 },
  { t: '2026-01-05', o: 11, h: 14, l: 10, c: 13, v: 120 },
  { t: '2026-01-06', o: 13, h: 15, l: 12, c: 14, v: 90 },
]
const X_OF_IDX = (i) => 100 + i * 100
const Y_OF_PRICE = (p) => 400 - p * 10
const PRICE_OF_Y = (y) => (400 - y) / 10
const SCROLL = { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true }
const SCALE = {
  axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true },
  mouseWheel: true, pinch: true,
}
const ALL_OFF = (o) => Object.values(o).every(v => (typeof v === 'object' ? ALL_OFF(v) : v === false))

/** lightweight-charts' own semantics, which the shipped defect depended on:
 *  `options()` hands back the LIVE internal object, and `applyOptions` expands a
 *  boolean `handleScroll`/`handleScale` into the object form and then merges it
 *  INTO that live object in place (`merge(dst, src)` in the library). A fake that
 *  returned fresh objects let a restore-from-a-mutated-reference pass green. */
function lwcMerge(dst, src) {
  for (const k of Object.keys(src)) {
    if (src[k] === undefined) continue
    if (typeof src[k] !== 'object' || src[k] === null || dst[k] === undefined) dst[k] = src[k]
    else lwcMerge(dst[k], src[k])
  }
}
function expandBooleans(o) {
  const n = { ...o }
  if (typeof n.handleScroll === 'boolean') {
    const b = n.handleScroll
    n.handleScroll = { mouseWheel: b, pressedMouseMove: b, horzTouchDrag: b, vertTouchDrag: b }
  }
  if (typeof n.handleScale === 'boolean') {
    const b = n.handleScale
    n.handleScale = { axisPressedMouseMove: { time: b, price: b }, axisDoubleClickReset: { time: b, price: b }, mouseWheel: b, pinch: b }
  }
  return n
}

function fakeChart() {
  const panes = [400, 100].map(h => ({ getHeight: () => h, getHTMLElement: () => null }))
  const timeScale = {
    height: () => 30,
    coordinateToLogical: (x) => (x - 100) / 100,
    logicalToCoordinate: (i) => X_OF_IDX(i),
    timeToCoordinate: (t) => { const i = bars.findIndex(b => b.t === t); return i < 0 ? null : X_OF_IDX(i) },
    getVisibleLogicalRange: () => ({ from: 0, to: 2 }),
    subscribeVisibleLogicalRangeChange: () => {},
    unsubscribeVisibleLogicalRangeChange: () => {},
  }
  const live = { layout: { background: { color: '#0f0f0f' } }, handleScroll: structuredClone(SCROLL), handleScale: structuredClone(SCALE) }
  const chart = {
    panes: () => panes,
    timeScale: () => timeScale,
    options: () => live,                                   // LIVE, as the library does
    applyOptions: vi.fn((o) => { lwcMerge(live, expandBooleans(o)) }),
    priceScale: () => ({ width: () => 56 }),
  }
  const series = {
    priceScale: () => ({ width: () => 56, options: () => ({ scaleMargins: { top: 0.1, bottom: 0.22 } }) }),
    priceToCoordinate: Y_OF_PRICE,
    coordinateToPrice: PRICE_OF_Y,
    getPane: () => panes[0],
  }
  return { chart, series }
}


function mount({ angleSnap }) {
  const { chart, series } = fakeChart()
  const chartRef = createRef(); chartRef.current = chart
  const seriesRef = createRef(); seriesRef.current = series
  const addDrawing = vi.fn(() => 'new')
  const utils = render(
    <div>
      <ChartDrawingOverlay
        chartRef={chartRef} seriesRef={seriesRef} bars={bars}
        activeTool="trendline" setActiveTool={() => {}}
        color="#c9a84c" lineWidth={1} angleSnap={angleSnap}
        drawings={[]} addDrawing={addDrawing} updateDrawing={() => {}} removeDrawing={() => {}}
        selectedId={null} setSelectedId={() => {}} snapshotHistory={() => {}}
      />
    </div>,
  )
  return { ...utils, addDrawing, canvas: utils.container.querySelector('canvas') }
}
function tap(el, x, y, id) {
  for (const type of ['pointerdown', 'pointerup']) {
    act(() => { el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, isPrimary: true, clientX: x, clientY: y, button: 0 })) })
  }
}
const origRect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  __resetCoarsePointerForTest()
  installMatchMedia({ coarse: true })
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: 600, bottom: 500, width: 600, height: 500, x: 0, y: 0 }
  }
})
afterEach(() => { cleanup(); HTMLElement.prototype.getBoundingClientRect = origRect; __resetCoarsePointerForTest() })

describe('45° snap on a trendline', () => {
  it('ON: a nearly flat second tap becomes an exactly horizontal line', () => {
    const rig = mount({ angleSnap: true })
    tap(rig.canvas, 100, Y_OF_PRICE(10), 1)
    tap(rig.canvas, 300, Y_OF_PRICE(10.6), 2)
    expect(rig.addDrawing).toHaveBeenCalledTimes(1)
    const [a, b] = rig.addDrawing.mock.calls[0][0].points
    expect(b.price).toBe(a.price)
    expect(b.time).toBe('2026-01-06')
  })
  it('ON: a rough diagonal becomes 45° on screen (100 px across, 100 px up)', () => {
    const rig = mount({ angleSnap: true })
    tap(rig.canvas, 100, Y_OF_PRICE(10), 1)
    tap(rig.canvas, 200, Y_OF_PRICE(10) - 80, 2)
    const [, b] = rig.addDrawing.mock.calls[0][0].points
    expect(b.time).toBe('2026-01-05')
    expect(Y_OF_PRICE(b.price)).toBeCloseTo(Y_OF_PRICE(10) - 100, 6)
  })
  it('OFF: the second point is where the finger was', () => {
    const rig = mount({ angleSnap: false })
    tap(rig.canvas, 100, Y_OF_PRICE(10), 1)
    tap(rig.canvas, 300, Y_OF_PRICE(10.6), 2)
    const [, b] = rig.addDrawing.mock.calls[0][0].points
    expect(b.price).toBeCloseTo(10.6, 6)
  })
})
