// A NEW SYMBOL'S HEADER FIT IS READ IN THE FRAME, NOT IN THE COMMIT (2026-11-29, cloud profile 46219051597: the one-row
// ladder's forced layout, 5-16 ms, inside the 50-110 ms React commit after a flip). With `deferMeasure`, a content change
// takes its layout read in the next animation frame, before that frame paints:
//   F1  the commit reads NO layout; the frame reads once; a row that fits renders nothing more;
//   F2  a row that clips is stepped up INSIDE that one frame callback (flushSync): it never reaches a paint clipped;
//   F3  several content changes before the frame: one read, of the latest content;
//   F4  the first measure still reads at once; (2026-12-23, R2a) a width change and the rested re-fit read in the frame too;
//   F5  CONTROL: without the option every read is in the commit, as before.
//   F8  (2026-12-02) a TIMEFRAME press (`measureKey` moves, `deferKey` does not) reads in the frame, keeps its level and
//       does not restart it; a row the new strip clips is stepped inside that frame; F9 control: the same change with the
//       measure key unchanged reads in the commit.
// jsdom lays nothing out: `isClipped` is a fake (the row clips below `need`); requestAnimationFrame is a manual queue.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { REFIT_REST_MS } from './useRowLadder'

let need = 0, renders = 0, reads = 0, frames = []
function useHarness(props) {
  renders++
  const [level, setLevel] = useState(0)
  useRowLadder({ on: true, max: 9, level, setLevel, deferMeasure: true, isClipped: () => { reads++; return level < need }, ...props })
  return level
}
const runFrame = () => { const q = frames; frames = []; for (const f of q) f.cb(0) }
let origRaf, origCaf
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  need = 0; renders = 0; reads = 0; frames = []
  origRaf = globalThis.requestAnimationFrame; origCaf = globalThis.cancelAnimationFrame
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
})
afterEach(() => { vi.useRealTimers(); globalThis.requestAnimationFrame = origRaf; globalThis.cancelAnimationFrame = origCaf })

const mount = (n = 2) => {
  need = n
  const h = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
  expect(h.result.current).toBe(n)                // the first measure: at once, in the commit
  return h
}

describe('useRowLadder deferMeasure', () => {
  it('F1 a switch reads no layout in its commit; the frame reads once; a fit renders nothing more', () => {
    const { result, rerender } = mount(2)
    reads = 0; renders = 0
    rerender({ width: 800, content: 'MSFT' })
    expect([reads, renders]).toEqual([0, 1])
    expect(frames.length).toBe(1)
    act(() => runFrame())
    expect([reads, renders, result.current]).toEqual([1, 1, 2])
  })

  it('F2 a LONGER header is stepped up inside the one frame callback (never painted clipped)', () => {
    const { result, rerender } = mount(2)
    need = 5
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(2)
    runFrame()                                     // (no act: what the callback itself committed, as a browser frame)
    expect(result.current).toBe(5)                // all steps committed inside that callback (flushSync), before paint
    expect(frames.length).toBe(0)                 // nothing left for a later frame
  })

  it('F3 several switches before the frame: one read, on the latest content', () => {
    const { result, rerender } = mount(1)
    reads = 0
    for (const c of ['B', 'C', 'D']) rerender({ width: 800, content: c })
    expect(frames.length).toBe(1)
    need = 3
    act(() => runFrame())
    expect(result.current).toBe(3)
    expect(reads).toBe(3)                          // clipped at 1, 2; fits at 3
  })

  it('F4 (2026-12-23, R2a) a WIDER pane and the rested re-fit read in the frame, and land where they did', () => {
    const { result, rerender } = mount(3)
    need = 1
    reads = 0
    rerender({ width: 900, content: 'AAPL' })
    expect(reads, 'the width change read layout in its commit').toBe(0)
    expect(frames.length).toBe(1)
    act(() => runFrame())
    expect(result.current).toBe(1)
    expect(frames.length).toBe(0)
    rerender({ width: 900, content: 'MSFT' })
    act(() => runFrame())
    need = 0
    reads = 0
    act(() => { vi.advanceTimersByTime(REFIT_REST_MS + 10) })
    expect(reads, 'the rested re-fit read layout in its timer\'s commit').toBe(0)
    for (let i = 0; i < 5 && frames.length; i++) act(() => runFrame())
    expect(result.current).toBe(0)
    expect(frames.length).toBe(0)
  })

  it('F5 CONTROL: without the option a switch reads in its commit, as before', () => {
    need = 2
    const { result, rerender } = renderHook((p) => useHarness({ ...p, deferMeasure: false }), { initialProps: { width: 800, content: 'AAPL' } })
    reads = 0; need = 4
    rerender({ width: 800, content: 'GOOGL' })
    expect(result.current).toBe(4)
    expect(reads).toBeGreaterThan(0)
    expect(frames.length).toBe(0)
  })

  it('F6 (review of #3175) a NON-switch change (a live field) whose answer is KNOWN (no layout to read) steps in that very commit', () => {
    need = 2
    const p0 = { width: 800, content: 'AAPL|99.99', deferKey: 'AAPL', clipKnown: () => true }
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: p0 })
    expect(result.current).toBe(2)
    need = 3                                         // 100.01 is one character longer: the row clips at level 2
    reads = 0
    rerender({ ...p0, content: 'AAPL|100.01' })
    expect(result.current, 'stepped in that very commit').toBe(3)
    expect(frames.length, 'nothing left for a later frame').toBe(0)
    expect(reads).toBeGreaterThan(0)
    // (an unknown answer inside a frame: the ResizeObserver net, useRowLadder.taskReads.test.js N1)
  })

  it('F8 a timeframe press (measureKey moves, deferKey does not) reads in the frame, from the level it has', () => {
    need = 3
    const starts = []
    const p0 = { width: 800, content: 'AAPL', deferKey: 'AAPL', measureKey: 'AAPL|D', startOnKeyChange: true, startLevelFor: (w) => { starts.push(w); return 0 } }
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: p0 })
    expect(result.current).toBe(3)
    reads = 0; renders = 0; starts.length = 0
    rerender({ ...p0, measureKey: 'AAPL|5' })
    expect([reads, frames.length], 'no read in the press commit; one frame pending').toEqual([0, 1])
    expect(starts, 'the timeframe does not restart the level').toEqual([])
    expect(result.current).toBe(3)
    need = 5                                         // the intraday strip is wider: the row clips at 3
    act(() => runFrame())
    expect(result.current, 'stepped inside the frame, before its paint').toBe(5)
    expect(frames.length).toBe(0)
  })

  it('F9 CONTROL: the same re-render with the measure key unchanged and its answer KNOWN reads in its commit', () => {
    need = 3
    const p0 = { width: 800, content: 'AAPL', deferKey: 'AAPL', measureKey: 'AAPL|D', clipKnown: () => true }
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: p0 })
    reads = 0
    need = 4
    rerender({ ...p0 })
    expect(reads).toBeGreaterThan(0)
    expect([result.current, frames.length]).toEqual([4, 0])
  })

  it('F7 a switch (the key changes) with live fields is still deferred to the frame', () => {
    need = 2
    const { result, rerender } = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL|99.99', deferKey: 'AAPL' } })
    reads = 0
    rerender({ width: 800, content: 'MSFT|410.00', deferKey: 'MSFT' })
    expect([reads, frames.length]).toEqual([0, 1])
    need = 4
    act(() => runFrame())
    expect(result.current).toBe(4)
  })
})

