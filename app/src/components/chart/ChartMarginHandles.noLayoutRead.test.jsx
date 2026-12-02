// @vitest-environment jsdom
// THE MARGIN HANDLES READ NO LAYOUT IN A FRAME AND DO NO WORK FOR A CHART NOBODY POINTS AT (2026-12-02).
//
// Cloud scoreboard 46816861929 (owner board, 4x): `getBoundingClientRect <- tick` was 12.2 s of self time inside 80
// arrow presses, and 27 s of forced style / layout. Every range change, size change and pointer move of every chart,
// the hidden double-buffer layers included, scheduled a frame that read two rects: a symbol flip retargets the hidden
// chart, its range changes, and the read forced the flip's whole style and layout inside the frame.
//
//   A  with no pointer over the chart, a mount / range change / size change / saved-value change reads nothing and
//      asks for no frame
//   B  a chart in a hidden layer schedules nothing, even if the pointer was over it when it was hidden
//   C  the handles are placed where they always were: when the pointer arrives, after a resize, after a price-axis
//      drag, and through each handle drag (one measurement at the drag's start, none per move)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { useRef } from 'react'
import { _sharedPending } from './adaptiveFrameLoop'
import { BOARD_LAYER_CLASS } from './boardLayer'
import ChartMarginHandles from './ChartMarginHandles'

const styles = new Proxy({}, { get: (_, k) => String(k) })

// ── the page: a wrapper at (100, 50), the chart container 30 px below its top, 426 px tall ──
let rects, reads, frames, observers, chartState, subs, applied, commits
const rectOf = (el) => {
  const r = el.dataset.rect ? rects[el.dataset.rect] : { left: 0, top: 0, width: 0, height: 0 }
  return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top }
}
const flushFrame = () => act(() => { const due = frames.splice(0); for (const f of due) f(performance.now()) })
const fireResize = () => act(() => { for (const o of observers) o.cb([], o) })

function fakeChart() {
  const ts = {
    width: () => chartState.plotW,
    height: () => chartState.timeH,
    options: () => ({ barSpacing: chartState.barSpacing }),
    scrollPosition: () => chartState.scroll,
    scrollToPosition: (v) => { chartState.scroll = v },
    subscribeVisibleLogicalRangeChange: (fn) => subs.range.add(fn),
    unsubscribeVisibleLogicalRangeChange: (fn) => subs.range.delete(fn),
    subscribeSizeChange: (fn) => subs.size.add(fn),
    unsubscribeSizeChange: (fn) => subs.size.delete(fn),
  }
  return { timeScale: () => ts, priceScale: () => ({ width: () => chartState.axisW }), panes: () => [] }
}

function Harness({ hidden = false, topPct = null, bottomPct = null, gapBars = null }) {
  const chartRef = useRef(null)
  if (chartRef.current == null) chartRef.current = fakeChart()
  const containerRef = useRef(null)
  const seriesRef = useRef({ getPane: () => ({ getHeight: () => chartState.paneH, paneIndex: () => 0 }) })
  const mainPriceScale = () => ({
    options: () => ({ scaleMargins: chartState.sm }),
    applyOptions: (o) => { applied.push(o); chartState.sm = o.scaleMargins },
  })
  return (
    <div data-testid="layer" className={hidden ? BOARD_LAYER_CLASS : 'shown'}>
      <div data-testid="wrapper" data-rect="wrapper">
        <div ref={containerRef} data-rect="container" />
        <ChartMarginHandles styles={styles} chartRef={chartRef} containerRef={containerRef} candleSeriesRef={seriesRef}
          mainPriceScale={mainPriceScale} ready topPct={topPct} bottomPct={bottomPct} gapBars={gapBars}
          onVerticalStart={() => {}} onCommit={(f, v) => commits.push([f, v])} />
      </div>
    </div>
  )
}

const q = (c, which) => c.querySelector(`[data-which="${which}"]`)
const tf = (c, which) => q(c, which).style.transform
const pointer = (el, type, init = {}) => act(() => {
  const e = new MouseEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, button: 0, ...init })
  Object.defineProperty(e, 'pointerId', { value: 1 })
  el.dispatchEvent(e)
})
const rangeChange = () => act(() => { for (const fn of [...subs.range]) fn() })
const sizeChange = () => act(() => { for (const fn of [...subs.size]) fn() })

beforeEach(() => {
  rects = { wrapper: { left: 100, top: 50, width: 860, height: 470 }, container: { left: 100, top: 80, width: 860, height: 426 } }
  reads = { rect: 0, offset: 0 }
  frames = []
  observers = []
  subs = { range: new Set(), size: new Set() }
  applied = []
  commits = []
  chartState = { plotW: 800, axisW: 60, timeH: 26, paneH: 400, barSpacing: 10, scroll: 5, sm: { top: 0.1, bottom: 0.1 } }
  vi.stubGlobal('requestAnimationFrame', (fn) => { frames.push(fn); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0 })
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb) { this.cb = cb; this.els = []; observers.push(this) }
    observe(el) { this.els.push(el) }
    disconnect() { const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1) }
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () { reads.rect++; return rectOf(this) })
  for (const k of ['offsetTop', 'offsetLeft', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
    vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(() => { reads.offset++; return 0 })
  }
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('A: no pointer over the chart', () => {
  it('A1 a mount reads nothing and asks for no frame', async () => {
    render(<Harness />)
    await flushFrame()
    expect(reads).toEqual({ rect: 0, offset: 0 })
    expect(_sharedPending()).toBe(0)
  })

  it('A2 a range change (what a symbol flip does to a chart) and a size change read nothing and ask for no frame', async () => {
    render(<Harness />)
    await flushFrame()
    expect(subs.range.size).toBe(1)   // the fixture can fail: the component really is subscribed
    expect(subs.size.size).toBe(1)
    for (let i = 0; i < 5; i++) {
      chartState.scroll = 5 + i
      await rangeChange()
      await sizeChange()
      expect(_sharedPending()).toBe(0)
      await flushFrame()
    }
    expect(reads).toEqual({ rect: 0, offset: 0 })
  })

  it('A3 a saved value changing reads nothing and asks for no frame', async () => {
    const { rerender } = render(<Harness />)
    await flushFrame()
    rerender(<Harness topPct={20} />)
    expect(_sharedPending()).toBe(0)
    await flushFrame()
    expect(reads).toEqual({ rect: 0, offset: 0 })
  })

  it('A4 after the pointer leaves, range changes cost nothing again', async () => {
    const { getByTestId } = render(<Harness />)
    const w = getByTestId('wrapper')
    await pointer(w, 'pointerenter')
    await flushFrame()
    await pointer(w, 'pointerleave')
    const before = { ...reads }
    await rangeChange()
    expect(_sharedPending()).toBe(0)
    await flushFrame()
    expect(reads).toEqual(before)
  })
})

describe('B: a chart in a hidden layer', () => {
  it('B1 schedules nothing, even with the pointer recorded over it; shown again, the next move places it', async () => {
    const { getByTestId, container, rerender } = render(<Harness />)
    const w = getByTestId('wrapper')
    await pointer(w, 'pointerenter')
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(745px, 430px)')
    // the flip hides this chart under a resting pointer: no pointerleave has arrived
    rerender(<Harness hidden />)
    const before = { ...reads }
    chartState.scroll = 9
    await rangeChange()
    await sizeChange()
    await pointer(w, 'pointermove')
    expect(_sharedPending()).toBe(0)
    await flushFrame()
    expect(reads).toEqual(before)
    expect(tf(container, 'gap')).toBe('translate(745px, 430px)')
    // shown again
    rerender(<Harness />)
    await pointer(w, 'pointermove')
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(705px, 430px)')
    expect(reads).toEqual(before)
  })
})

describe('C: the handles are where they always were', () => {
  it('C1 the pointer arriving places all three (one measurement, in that frame, then none)', async () => {
    const { getByTestId, container } = render(<Harness topPct={10} />)
    const layer = getByTestId('chart-margin-handles')
    expect(layer.hasAttribute('data-off')).toBe(true)
    await pointer(getByTestId('wrapper'), 'pointerenter')
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(layer.hasAttribute('data-off')).toBe(false)
    // x = ox + plotW; top y = oy + top * paneH; bottom y = oy + (1 - bottom) * paneH
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
    expect(tf(container, 'bottom')).toBe('translate(800px, 390px)')
    // gap x = plotW - scroll * barSpacing - barSpacing / 2; y = oy + chartH - timeH
    expect(tf(container, 'gap')).toBe('translate(745px, 430px)')
    expect(q(container, 'top').hasAttribute('data-set')).toBe(true)
    expect(q(container, 'bottom').hasAttribute('data-set')).toBe(false)
    expect(q(container, 'gap').textContent).toBe('5')
    expect(reads).toEqual({ rect: 2, offset: 0 })
    // a pan under the pointer follows, with no further read
    chartState.scroll = 12
    await rangeChange()
    await flushFrame()
    expect(tf(container, 'gap')).toBe('translate(675px, 430px)')
    expect(reads).toEqual({ rect: 2, offset: 0 })
  })

  it('C2 a resize re-measures (in the observer, never in a frame) and the handles move with the chart', async () => {
    const { getByTestId, container } = render(<Harness />)
    const w = getByTestId('wrapper')
    expect(observers.length).toBe(1)
    expect(observers[0].els.length).toBe(2)   // the wrapper and the chart container
    await pointer(w, 'pointerenter')
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(800px, 70px)')
    // a toolbar row appears above the chart: the container sits 20 px lower and is 20 px shorter
    rects.container = { left: 110, top: 100, width: 850, height: 406 }
    chartState.plotW = 790; chartState.paneH = 380
    await fireResize()
    const afterObserver = { ...reads }
    await flushFrame()
    expect(reads).toEqual(afterObserver)   // the frame itself read nothing
    expect(tf(container, 'top')).toBe('translate(800px, 88px)')      // 10 + 790, 50 + 0.1 * 380
    expect(tf(container, 'bottom')).toBe('translate(800px, 392px)')  // 50 + 0.9 * 380
    expect(tf(container, 'gap')).toBe('translate(745px, 430px)')     // 10 + 735, 50 + 406 - 26
  })

  it('C2b a resize with no pointer over the chart asks for no frame; the pointer arriving later uses the new box', async () => {
    const { getByTestId, container } = render(<Harness />)
    rects.container = { left: 110, top: 100, width: 850, height: 406 }
    chartState.plotW = 790; chartState.paneH = 380
    await fireResize()
    expect(_sharedPending()).toBe(0)
    const before = { ...reads }
    await pointer(getByTestId('wrapper'), 'pointerenter')
    await flushFrame()
    expect(reads).toEqual(before)
    expect(tf(container, 'top')).toBe('translate(800px, 88px)')
  })

  it('C3 a price-axis drag (the margins change with no chart event) is followed on the pointer move; a still chart is not rewritten', async () => {
    const { getByTestId, container } = render(<Harness />)
    const w = getByTestId('wrapper')
    await pointer(w, 'pointerenter')
    await flushFrame()
    const before = { ...reads }
    // nothing changed: the move writes nothing (a sentinel written by hand survives)
    q(container, 'top').style.transform = 'translate(1px, 1px)'
    await pointer(w, 'pointermove')
    expect(_sharedPending()).toBe(1)
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(1px, 1px)')
    // the axis drag moved the margins
    chartState.sm = { top: 0.25, bottom: 0.05 }
    await pointer(w, 'pointermove')
    await pointer(w, 'pointermove')
    expect(_sharedPending()).toBe(1)   // at most one frame however many moves
    await flushFrame()
    expect(tf(container, 'top')).toBe('translate(800px, 130px)')     // 30 + 0.25 * 400
    expect(tf(container, 'bottom')).toBe('translate(800px, 410px)')  // 30 + 0.95 * 400
    expect(reads).toEqual(before)
  })

  it('C4 a top-handle drag: measured once at its start, every move placed with no read, released into the saved margin', async () => {
    const { getByTestId, container } = render(<Harness />)
    const w = getByTestId('wrapper')
    await pointer(w, 'pointerenter')
    await flushFrame()
    // the page scrolled the wrapper since the last measurement: the drag must start from where the chart IS
    rects.wrapper = { ...rects.wrapper, top: 60 }
    rects.container = { ...rects.container, top: 90 }
    const top = q(container, 'top')
    const before = reads.rect
    await pointer(top, 'pointerdown', { clientX: 905, clientY: 130 })
    expect(reads.rect).toBe(before + 2)
    expect(getByTestId('chart-margin-handles').getAttribute('data-dragging')).toBe('top')
    for (const [y, frac] of [[150, 0.15], [190, 0.25], [170, 0.2]]) {
      await pointer(top, 'pointermove', { clientX: 905, clientY: y })   // pane top on the page = 60 + 30
      expect(applied[applied.length - 1]).toEqual({ autoScale: true, scaleMargins: { top: frac, bottom: 0.1 } })
      expect(tf(container, 'top')).toBe(`translate(800px, ${30 + frac * 400}px)`)
    }
    expect(reads.rect).toBe(before + 2)
    await pointer(top, 'pointerup', { clientX: 905, clientY: 170 })
    expect(commits).toEqual([['topMargin', 20]])
    expect(getByTestId('chart-margin-handles').hasAttribute('data-dragging')).toBe(false)
    expect(reads.offset).toBe(0)
  })

  it('C5 a right-gap drag scrolls the chart to the bar under the pointer and saves it', async () => {
    const { getByTestId, container } = render(<Harness />)
    await pointer(getByTestId('wrapper'), 'pointerenter')
    await flushFrame()
    const gap = q(container, 'gap')
    const before = reads.rect
    await pointer(gap, 'pointerdown', { clientX: 845, clientY: 485 })
    await pointer(gap, 'pointermove', { clientX: 795, clientY: 485 })   // x in the plot = 795 - 100 = 695: (800 - 695) / 10 - 0.5 = 10
    expect(chartState.scroll).toBe(10)
    expect(tf(container, 'gap')).toBe('translate(695px, 430px)')
    await pointer(gap, 'pointerup', { clientX: 795, clientY: 485 })
    expect(commits).toEqual([['rightMargin', 10]])
    expect(reads.rect).toBe(before + 2)
  })

  it('C6 an unmount unsubscribes and disconnects', async () => {
    const { unmount } = render(<Harness />)
    unmount()
    expect(subs.range.size).toBe(0)
    expect(subs.size.size).toBe(0)
    expect(observers.length).toBe(0)
  })
})
