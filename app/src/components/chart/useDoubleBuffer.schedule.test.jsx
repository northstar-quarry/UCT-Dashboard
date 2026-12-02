// The double buffer's retarget scheduling with the REAL afterPaint (review of #2930), on a visible document and a fake
// animation frame:
//   S1 (LOW-1) a list that republishes its neighbours twice before the frame (two presses, a live re-sort) retargets
//      ONCE: one pending schedule at a time, the newest
//   S2 (LOW-2) at mount the retarget waits for the FRONT chart's first pass, then the frame: nothing is retargeted
//      before the front has drawn, and the first press still finds the shadow
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))

const { useDoubleBuffer } = await import('./useDoubleBuffer')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

let frames
const flushFrame = () => act(() => {
  const fs = frames.splice(0)
  for (const f of fs) if (f) f(performance.now())
  vi.advanceTimersByTime(1)
})
const settings = { look: 1 }
const member = { m: 1 }
let scope
const base = () => ({ eligible: true, sym: 'AAA', settings, replay: false, scope, member, parentVis: null, panes: () => [], layerEls: () => [] })
const reportFront = (h) => act(() => { h.result.current.reporters[h.result.current.front]({ sym: 'AAA', tf: 'D', ext: false, bars: [1] }) })

beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (h) => { frames[h - 1] = null })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  scope = {}
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete document.hidden; nf.__setNeighborFramesForTests(null) })

describe('useDoubleBuffer retarget scheduling (real afterPaint)', () => {
  it('S2 (LOW-2) the mount retarget waits for the front chart\'s first pass, then the frame', () => {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    flushFrame()
    expect(h.result.current.syms).toEqual(['AAA', null])       // the front has not drawn: nothing yet
    expect(db.doubleBufferStats().retargets).toBe(0)
    reportFront(h)
    flushFrame()
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(db.doubleBufferStats().retargets).toBe(1)
  })

  it('S1 (LOW-1) two republishes before the frame retarget ONCE', () => {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    reportFront(h)                                              // the mount's retarget is scheduled (one frame away)
    act(() => {
      nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])     // a press's republish…
      nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])     // …and a re-sort's, before the frame
    })
    flushFrame()
    expect(db.doubleBufferStats().retargets).toBe(1)
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
  })
})

// (2026-11-28, the zoomed-out flips' post-paint tasks) THE RE-TARGET LANE: two widgets of a group re-target one at a time
//   L1 the second widget's re-target waits until the first one's layer REPORTED its row, then starts in a LATER task,
//      after a paint (#flip-press-window F2: the lane's next start goes through afterPaint + whenInputQuiet)
//   L2 a report that is not the re-targeted layer's row (the front's pass, the old row) keeps the lane
//   L3 a re-target whose chart never reports holds the lane at most RETARGET_SETTLE_MAX_MS
//   L4 a widget that unmounts while it holds the lane lets the next one go
//   L5 ⛔⛔ a press while a widget waits in the lane, or while its re-target has not reported, never flips
//   L7 ⛔ (#3753 review, 4) on a HIDDEN document (afterPaint runs at once there) the next widget never starts inside the
//      call that released the lane (a report's retargetSettled, a cleanup's cancelRetarget): in a task of its own
describe('the re-target lane (doubleBuffer requestRetarget)', () => {
  const baseD = () => ({ ...base(), tf: 'D' })
  const two = () => {
    const a = renderHook((p) => useDoubleBuffer(p), { initialProps: baseD() })
    const b = renderHook((p) => useDoubleBuffer(p), { initialProps: baseD() })
    reportFront(a); reportFront(b)
    flushFrame()
    return { a, b }
  }
  const shadowOf = (h) => 1 - h.result.current.front
  const reportShadow = (h, sym, tf = 'D') => act(() => { h.result.current.reporters[shadowOf(h)]({ sym, tf, ext: false, bars: [2] }) })

  it('L1 the second widget re-targets only after the first layer reported its row, in a later task', () => {
    const { a, b } = two()
    expect(a.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(b.result.current.syms, 'both widgets re-targeted in the same task').toEqual(['AAA', null])
    expect(db.retargetLaneState().queued.length).toBe(1)
    reportShadow(a, 'BBB')
    expect(b.result.current.syms, 'the next re-target ran in the commit that reported the last one').toEqual(['AAA', null])
    act(() => { vi.advanceTimersByTime(1) })
    expect(b.result.current.syms, 'the next re-target started before a paint').toEqual(['AAA', null])
    flushFrame()
    expect(b.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(db.doubleBufferStats().retargets).toBe(2)
  })

  it('L2 a pass of the front, of another row, or of the row at another timeframe, does not release the lane', () => {
    const { a, b } = two()
    reportFront(a)
    reportShadow(a, 'ZZZ')
    reportShadow(a, 'BBB', 'W')                                 // the row, at another timeframe
    act(() => { vi.advanceTimersByTime(db.RETARGET_SETTLE_MAX_MS - 5) })
    expect(b.result.current.syms).toEqual(['AAA', null])
    reportShadow(a, 'bbb')
    flushFrame()
    expect(b.result.current.syms).toEqual(['AAA', 'BBB'])
  })

  it('L3 a re-target whose chart never reports holds the lane at most RETARGET_SETTLE_MAX_MS', () => {
    const { b } = two()
    act(() => { vi.advanceTimersByTime(db.RETARGET_SETTLE_MAX_MS - 2) })
    expect(b.result.current.syms).toEqual(['AAA', null])
    act(() => { vi.advanceTimersByTime(3) })
    flushFrame()
    expect(b.result.current.syms).toEqual(['AAA', 'BBB'])
  })

  it('L4 a widget that unmounts while it holds the lane lets the next one go', () => {
    const { a, b } = two()
    a.unmount()
    flushFrame()
    expect(b.result.current.syms).toEqual(['AAA', 'BBB'])
    expect(db.retargetLaneState()).toEqual({ busy: expect.anything(), queued: [] })
  })

  it('L7 a hidden document: the next widget starts in a task of its own, never inside retargetSettled / cancelRetarget', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    for (const release of ['settled', 'cancel']) {
      db.__resetRetargetLaneForTests()
      const started = []
      const A = {}, B = {}
      db.requestRetarget(A, () => { started.push('A'); return true })
      db.requestRetarget(B, () => { started.push('B'); return true })
      expect(started).toEqual(['A'])
      if (release === 'settled') db.retargetSettled(A)
      else db.cancelRetarget(A)
      expect(started, `${release}: B started inside the call that released the lane`).toEqual(['A'])
      act(() => { vi.advanceTimersByTime(0) })
      expect(started, release).toEqual(['A', 'B'])
      db.retargetSettled(B)
    }
  })

  it('L5 a press during the lane never flips: the waiting widget and the unreported one both take the normal path', () => {
    const { a, b } = two()
    b.rerender({ ...baseD(), sym: 'BBB' })
    a.rerender({ ...baseD(), sym: 'BBB' })
    expect(db.doubleBufferStats().flips, 'a press flipped to a layer that had not reported the row').toBe(0)
    expect(db.doubleBufferStats().switches).toBe(2)
    for (const h of [a, b]) expect(h.result.current.syms[h.result.current.front]).toBe('BBB')
    const why = db.doubleBufferStats().why
    expect(why['shadow-unreported'], JSON.stringify(why)).toBe(1)
    expect(why['no-shadow'], JSON.stringify(why)).toBe(1)
  })
})
