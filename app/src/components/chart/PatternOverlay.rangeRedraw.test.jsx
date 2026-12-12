// ⚡ (2026-12-02, the pan) A RANGE CHANGE REDRAWS ONLY AN OVERLAY THAT DRAWS, ON A BOARD THAT IS SHOWN.
//
// BEFORE: the overlay subscribed `setRedrawTick` to both of the time scale's range events, on every chart, whatever it
// drew. A pan frame therefore re-rendered the overlay of every chart on the board (most draw nothing: their render
// returned null), and of every hidden layer's charts as the view was mirrored to them.
// NOW: a range change redraws the overlay only when its last render drew, and only while its board is shown; a hidden
// board's range change is noted, and the show redraws once.
//   R1 (red first) an overlay that draws nothing does not re-render on a range change
//   R2 an overlay that draws re-reads its coordinates on a range change (the control: the redraw still happens)
//   R3 (red first) on a hidden board a range change re-renders nothing
//   R4 the show redraws a drawing overlay once, with the coordinates of the range it missed
//   R5 a show after no range change re-renders nothing
//   R7 an overlay that draws nothing costs nothing at the show
//   R6 (review of #3752, red first) the show's redraw commits in the show's task, before any frame or timer: a flip that is
//      not an input event (a timer or frame flip) never paints the drawing a frame behind the canvas
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { Profiler } from 'react'
import PatternOverlay from './PatternOverlay'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import htfDetection from './patternShapes/__fixtures__/htf_detection.json'

let subs, shift
const chart = {
  timeScale: () => ({
    timeToCoordinate: (t) => t / 100000 + shift,
    subscribeVisibleTimeRangeChange: (fn) => { subs.push(fn) },
    subscribeVisibleLogicalRangeChange: (fn) => { subs.push(fn) },
    unsubscribeVisibleTimeRangeChange: () => {},
    unsubscribeVisibleLogicalRangeChange: () => {},
    options: () => ({ barSpacing: 8 }),
  }),
}
const series = { priceToCoordinate: (p) => 1000 - p * 10 }
const containerRef = { current: { clientWidth: 800, clientHeight: 400 } }

beforeEach(() => {
  subs = []
  shift = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// both range events, as the library fires them for one pan step
const rangeChange = () => act(() => { for (const fn of subs) fn({ from: 0, to: 1 }) })

function mount({ detections, vis = null }) {
  let commits = 0
  const view = render(
    <BoardVisibilityContext.Provider value={vis}>
      <Profiler id="po" onRender={() => { commits++ }}>
        <PatternOverlay chart={chart} series={series} containerRef={containerRef} detections={detections} enabled />
      </Profiler>
    </BoardVisibilityContext.Provider>,
  )
  return { view, commits: () => commits }
}
// every x the drawing holds, as one string: it changes when the coordinates were read again
const drawnXs = (host) => [...host.querySelectorAll('svg [x1], svg [x], svg [cx]')]
  .map((n) => n.getAttribute('x1') ?? n.getAttribute('x') ?? n.getAttribute('cx')).join(',')

describe('PatternOverlay: who redraws on a range change', () => {
  it('R1 (red first) an overlay that draws nothing does not re-render on a range change', async () => {
    const m = mount({ detections: [] })
    expect(m.view.container.querySelector('svg')).toBeNull()
    expect(subs.length, 'the overlay subscribed to the range events').toBe(2)
    const before = m.commits()
    for (let i = 0; i < 5; i++) await rangeChange()
    expect(m.commits() - before, 'renders of an overlay that draws nothing, over 5 range changes').toBe(0)
  })

  it('R2 an overlay that draws re-reads its coordinates on a range change', async () => {
    const m = mount({ detections: [htfDetection] })
    const first = drawnXs(m.view.container)
    expect(first, 'the fixture draws something with an x').not.toBe('')
    shift = 40
    await rangeChange()
    expect(drawnXs(m.view.container)).not.toBe(first)
  })

  it('R3 (red first) on a hidden board a range change re-renders nothing', async () => {
    const vis = createBoardVisibility({ layer: true })
    const m = mount({ detections: [htfDetection], vis })
    act(() => { vis.set('hidden') })
    const first = drawnXs(m.view.container)
    const before = m.commits()
    shift = 40
    for (let i = 0; i < 5; i++) await rangeChange()
    expect(m.commits() - before, 'renders of a hidden board\'s drawing overlay, over 5 range changes').toBe(0)
    expect(drawnXs(m.view.container)).toBe(first)
  })

  it('R4 the show redraws a drawing overlay once, with the coordinates of the range it missed', async () => {
    const vis = createBoardVisibility({ layer: true })
    const m = mount({ detections: [htfDetection], vis })
    act(() => { vis.set('hidden') })
    const first = drawnXs(m.view.container)
    shift = 40
    for (let i = 0; i < 5; i++) await rangeChange()
    const before = m.commits()
    await act(async () => { vis.set('visible') })   // the catch-up runs in a microtask of the show's task (R6)
    expect(m.commits() - before, 'renders at the show').toBe(1)
    expect(drawnXs(m.view.container)).not.toBe(first)
  })

  it('R5 a show after no range change re-renders nothing', async () => {
    const vis = createBoardVisibility({ layer: true })
    const m = mount({ detections: [htfDetection], vis })
    act(() => { vis.set('hidden') })
    const before = m.commits()
    act(() => { vis.set('visible') })
    expect(m.commits() - before).toBe(0)
  })

  it("R6 (red first) the show redraws in its own task: before any frame or timer, the drawing is the missed range's", async () => {
    const vis = createBoardVisibility({ layer: true })
    const m = mount({ detections: [htfDetection], vis })
    act(() => { vis.set('hidden') })
    const first = drawnXs(m.view.container)
    shift = 40
    await rangeChange()
    // a show from no React event and no act: what a timer or frame flip is
    const prev = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      vis.flip('visible')
      for (let i = 0; i < 4; i++) await Promise.resolve()   // the show's task ends: microtasks only, no timer, no frame
      const atShow = drawnXs(m.view.container)
      await new Promise((r) => setTimeout(r, 40))
      const settled = drawnXs(m.view.container)
      expect(settled, 'NON-VACUITY: the missed range change moves the drawing').not.toBe(first)
      expect(atShow, "the drawing at the end of the show's task").toBe(settled)
    } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = prev }
  })

  it('R7 an overlay that draws nothing is not re-rendered by the show, a missed range change or not', async () => {
    const vis = createBoardVisibility({ layer: true })
    const m = mount({ detections: [], vis })
    act(() => { vis.set('hidden') })
    await rangeChange()
    const before = m.commits()
    await act(async () => { vis.set('visible') })
    expect(m.commits() - before).toBe(0)
  })

  it('R8 (2026-12-12) a price scale that moved alone redraws an overlay that draws, and not one that draws nothing', async () => {
    let top = 1000
    const primitives = []
    const scaled = { priceToCoordinate: (p) => top - p * 10, coordinateToPrice: (y) => (top - y) / 10, attachPrimitive: (p) => primitives.push(p), detachPrimitive: () => {} }
    const at = (detections) => render(<PatternOverlay chart={chart} series={scaled} containerRef={containerRef} detections={detections} enabled />).container
    const drawn = at([htfDetection]); const empty = at([])
    const ys = () => [...drawn.querySelectorAll('svg [y1], svg [y]')].map((n) => n.getAttribute('y1') ?? n.getAttribute('y')).join(',')
    const before = ys(); expect(before).not.toBe('')
    top = 900
    await act(async () => { for (const p of primitives) for (const v of p.paneViews()) v.renderer().draw() })
    expect(ys()).not.toBe(before); expect(empty.querySelector('svg')).toBeNull()
  })
})
