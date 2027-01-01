// @vitest-environment jsdom
// ⛔ (review of #3517, F1) THE OVERLAY STAYS MOUNTED ACROSS A FLIP, SO ITS GESTURE STATE MUST NOT. A trendline begun on A
// and finished on B saved B's drawing with A's anchor; a drag in progress at the flip went on writing to B's store; a
// click in the bars=null gap was resolved against A's held bars and written to B. The overlay takes the chart's
// symbol+timeframe (`gestureKey`) and resets every gesture when it changes, and answers nothing while `inert` (the gap).
//   G1 (red first) point 1 on A, flip to B, one click on B: no drawing (non-vacuity: two clicks on A make one)
//   G2 a drag in progress at the flip is cancelled: the next move writes nothing (non-vacuity: without the flip it writes)
//   G3 inert (the gap): clicks add no point and no drawing, and the canvas takes no pointer
//   G4 the selection is cleared at a SYMBOL flip
//   G6 (re-review N1) a render that never commits (a suspended transition) does not take the overlay out of the gap
//   G5 a TIMEFRAME press (same symbol) keeps the selection, but drops a placement in progress
//   G7 (2027-01-01) a drag, a drawing's right-click menu and a note opened to be typed in all SELECT their drawing: the selection is what
//      StockChart counts as in the member's hand, and a date jump then shows no other layer (useDoubleBuffer, widgetChoices `holds`)
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, fireEvent, act } from '@testing-library/react'
import { createRef, Suspense, startTransition } from 'react'

const { default: ChartDrawingOverlay } = await import('./ChartDrawingOverlay')

const observers = []
beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb; observers.push(this) } observe(el) { this.el = el } disconnect() {} })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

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


const down = (c, x, y) => fireEvent.pointerDown(c, { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse' })
const move = (c, x, y) => fireEvent.pointerMove(c, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse' })

describe('the mounted overlay resets its gestures at a flip', () => {
  it('G1 (red first) a trendline begun on A is not completed on B', () => {
    const add = vi.fn(() => 'd1')
    const p = { ...props(), activeTool: 'trendline', repeatMode: true, addDrawing: add }
    const view = render(<div><ChartDrawingOverlay {...p} gestureKey="A|D" /></div>)
    const c = view.container.querySelector('canvas')
    down(c, 100, 200); down(c, 100, 150)
    expect(add, 'NON-VACUITY: two clicks on one symbol make a trendline').toHaveBeenCalledTimes(1)
    add.mockClear()
    down(c, 100, 200)
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="B|D" /></div>)
    down(c, 100, 150)
    expect(add, "B's first click completed A's trendline").not.toHaveBeenCalled()
    down(c, 100, 120)
    expect(add, 'two clicks on B make a trendline of its own').toHaveBeenCalledTimes(1)
  })
  it('G2 a drag in progress at the flip is cancelled', () => {
    const run = (flip) => {
      const upd = vi.fn()
      const sel = vi.fn()
      const drawings = [{ id: 'h1', type: 'horizontal', points: [{ time: bars[1].t, price: 20 }], color: '#fff', lineWidth: 1 }]
      const p = { ...props(), activeTool: 'cursor', drawings, updateDrawing: upd, setSelectedId: sel, selectedId: 'h1' }
      const view = render(<div><ChartDrawingOverlay {...p} gestureKey="A|D" selectionKey="A" /></div>)
      const c = view.container.querySelector('canvas')
      down(c, 100, 200)
      if (flip) view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="B|D" selectionKey="B" /></div>)
      move(c, 100, 150)
      cleanup()
      return { upd, sel }
    }
    expect(run(false).upd, 'NON-VACUITY: a drag on one symbol moves the drawing').toHaveBeenCalled()
    const { upd, sel } = run(true)
    expect(upd, 'a drag begun on A wrote to B after the flip').not.toHaveBeenCalled()
    expect(sel, 'G4 the selection is cleared at the flip').toHaveBeenLastCalledWith(null)
  })
  it('G3 inert: a click in the gap adds no point and no drawing, and the canvas takes no pointer', () => {
    const add = vi.fn(() => 'd1')
    const p = { ...props(), activeTool: 'trendline', repeatMode: true, addDrawing: add }
    const view = render(<div><ChartDrawingOverlay {...p} gestureKey="A|D" /></div>)
    const c = view.container.querySelector('canvas')
    expect(c.style.pointerEvents).toBe('auto')
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="B|D" inert /></div>)
    expect(c.style.pointerEvents, 'the gap left the canvas taking the pointer').toBe('none')
    down(c, 100, 200); down(c, 100, 150)
    expect(add, 'a click in the gap was resolved against the held bars').not.toHaveBeenCalled()
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="B|D" /></div>)
    down(c, 100, 150)
    expect(add, "a gap click left a pending point that B's first click completed").not.toHaveBeenCalled()
  })
  it('G5 a timeframe press keeps the selection and drops a placement in progress', () => {
    const add = vi.fn(() => 'd1')
    const sel = vi.fn()
    const p = { ...props(), activeTool: 'trendline', repeatMode: true, addDrawing: add, setSelectedId: sel, selectedId: 'h1' }
    const view = render(<div><ChartDrawingOverlay {...p} gestureKey="A|D" selectionKey="A" /></div>)
    const c = view.container.querySelector('canvas')
    down(c, 100, 200)
    sel.mockClear()
    // the timeframe press: the gap (inert), then the new timeframe's bars
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="A|5" selectionKey="A" inert /></div>)
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="A|5" selectionKey="A" /></div>)
    expect(sel, 'a timeframe press cleared the selection of the same drawing').not.toHaveBeenCalled()
    down(c, 100, 150)
    expect(add, "the new timeframe's first click completed a placement begun on the old one").not.toHaveBeenCalled()
    // NON-VACUITY: the symbol moving does clear it
    view.rerender(<div><ChartDrawingOverlay {...p} gestureKey="B|5" selectionKey="B" /></div>)
    expect(sel).toHaveBeenLastCalledWith(null)
  })
  it('G6 (re-review N1) a transition render that never commits leaves the overlay inert', async () => {
    const add = vi.fn(() => 'd1')
    const p = { ...props(), activeTool: 'horizontal', repeatMode: true, addDrawing: add }
    const never = new Promise(() => {})
    function Hold({ on }) { if (on) throw never; return null }
    const tree = (inert, hold) => (
      <div><Suspense fallback={<i />}><ChartDrawingOverlay {...p} gestureKey="B|D" inert={inert} /><Hold on={hold} /></Suspense></div>
    )
    const view = render(tree(true, false))
    const c = view.container.querySelector('canvas')
    // the bars arrive in a transition whose render suspends: it renders the overlay with inert=false and never commits
    await act(async () => { startTransition(() => { view.rerender(tree(false, true)) }) })
    expect(view.container.querySelector('canvas'), 'NON-VACUITY: the committed overlay is still the gap one').toBe(c)
    expect(c.style.pointerEvents).toBe('none')
    down(c, 100, 200)
    expect(add, "a render that never committed took the overlay out of the gap: A's bars wrote to B").not.toHaveBeenCalled()
    // and once it commits, the overlay answers
    view.rerender(tree(false, false))
    down(c, 100, 200)
    expect(add).toHaveBeenCalledTimes(1)
  })
  it('G7 a drag, a right-click menu and a note being typed in select their drawing', () => {
    // (jsdom lays nothing out, and a hit outside the plot's box is none)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 600, bottom: 430, width: 600, height: 430, x: 0, y: 0 })
    const line = { id: 'h1', type: 'horizontal', points: [{ time: bars[1].t, price: 20 }], color: '#fff', lineWidth: 1 }
    const note = { id: 't1', type: 'text', text: 'made-up note', points: [{ time: bars[1].t, price: 20 }], color: '#fff', fontSize: 13 }
    for (const [what, drawing, act1] of [
      ['a drag', line, (c) => down(c, 100, 200)],
      ['the right-click menu', line, (c) => fireEvent.contextMenu(c, { clientX: 100, clientY: 200 })],
      ['a note opened', note, (c) => fireEvent.doubleClick(c, { clientX: 102, clientY: 205 })],
    ]) {
      const sel = vi.fn()
      const view = render(<div><ChartDrawingOverlay {...{ ...props(), activeTool: 'cursor', drawings: [drawing], setSelectedId: sel }} gestureKey="A|D" selectionKey="A" /></div>)
      act1(view.container.querySelector('canvas'))
      expect(sel, what).toHaveBeenLastCalledWith(drawing.id)
      if (drawing === note) expect(view.container.ownerDocument.querySelector('textarea, [contenteditable]'), 'NON-VACUITY: the editor is open').not.toBe(null)
      cleanup()
    }
  })
})
