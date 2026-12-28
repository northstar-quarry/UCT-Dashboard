// ⚡⚡ (2026-12-28, the press profile, design A, part 3: the show's owed header fit, a forced style and layout pass of the
// whole board inside the click, was in 2 of 37 click swaps at normal speed and in 9 of 9 at 3x, median 34 of a 52 ms handler)
// A ROW-AIMED HIDDEN PANE FITS IN THE TASK ITS CHART DREW THE ROW IN, NOT AT THE SHOW (useRowLadder `earlyNow`). A click's
// layer is named by the resting mouse or the press ~100-190 ms before the click; its fit, owed from the commit that shows the
// new symbol's header, waited for input quiet and a frame per step, so the click paid for it. Now it is read, and stepped,
// in a microtask of the task that owed it.
//   E1 (red first) hidden and row-aimed: nothing is read IN the commit; the microtask of that task reads and steps the fit
//      to the end; the show then reads nothing and pays for nothing (`onShow` 0, `early` 1)
//   E2 CONTROL not row-aimed: nothing is read in that task; the show pays, as before
//   E3 shown before the microtask ran: the early fit stands down and the show's own microtask fits the pane (never both)
//   E4 the aim lapsed before the microtask: no early read; the quiet batch fits it, as before
//   E5 an early fit leaves the batch nothing to read
//   E6 a pane unmounted in that task reads nothing; a pane whose mode is off reads nothing
//   E7 one microtask a task, however many commits owe in it
//   E8 a pane already fitted early that owes again in a later task (a name landing) fits early again
//   E9 (2026-12-29, the review of #6671, C8) `early` counts the early fits that READ LAYOUT; a run whose answer is already
//      known for the row (`clipKnown`) is counted apart (`earlyKnown`)
//   E10 (C7) what the early fits cost is counted (`earlyMs` in all, `earlyMaxMs` the dearest): their time is in no press
//       budget, so the count is where it shows
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { __resetOwedFitsForTests, OWED_FIT_QUIET_MS, owedFitStats, owedFitsPending } from './useRowLadder'

let need = 0, reads = 0, frames = [], hidden = false, shownCbs = new Set(), early = true, earlyAsked = 0
function useHarness(props) {
  const [level, setLevel] = useState(0)
  useRowLadder({
    on: true, max: 9, level, setLevel, deferMeasure: true, isClipped: () => { reads++; return level < need },
    hiddenNow: () => hidden, subscribeVisibility: (cb) => { shownCbs.add(cb); return () => shownCbs.delete(cb) },
    earlyNow: () => { earlyAsked++; return early }, ...props,
  })
  return level
}
const runFrame = () => { const q = frames; frames = []; for (const f of q) f.cb(0) }
const runIdle = () => { for (let i = 0; i < 30; i++) act(() => { vi.advanceTimersByTime(OWED_FIT_QUIET_MS); runFrame(); vi.advanceTimersByTime(1) }) }
const show = () => { hidden = false; for (const cb of [...shownCbs]) cb({}) }
/** the microtasks of the task now running */
const endOfTask = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
let saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  need = 0; reads = 0; frames = []; hidden = false; shownCbs = new Set(); early = true; earlyAsked = 0
  __resetOwedFitsForTests()
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
})
afterEach(() => {
  vi.useRealTimers()
  ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved
})
const mount = (n = 2, props = {}) => {
  need = n
  const h = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL', ...props } })
  expect(h.result.current, 'NON-VACUITY: the visible pane fitted').toBe(n)
  return h
}
/** the hidden layer is re-targeted: its header shows another symbol, which needs `n` */
const retarget = (h, n, content = 'GOOGL', props = {}) => { hidden = true; reads = 0; need = n; h.rerender({ width: 800, content, ...props }) }

describe('useRowLadder: a row-aimed hidden pane fits in the task that owed it', () => {
  it('E1 (red first) nothing read in the commit; the microtask reads and steps to the end; the show pays nothing', async () => {
    const h = mount(2)
    retarget(h, 5)
    expect(reads, 'a hidden pane read layout in its commit').toBe(0)
    expect(h.result.current).toBe(2)
    expect(owedFitsPending(), 'NON-VACUITY: a fit is owed').toBe(1)
    const asked = frames.length
    await endOfTask()
    expect(h.result.current, 'the fit was not taken in the task that owed it').toBe(5)
    expect(reads, 'a read for each level tried: 2, 3, 4 clip, 5 fits').toBe(4)
    expect(owedFitStats().early).toBe(1)
    expect(frames.length, 'the early fit asked for a frame of its own').toBe(asked)
    // the show: nothing owed, nothing read, nothing counted against it
    reads = 0
    await act(async () => { show(); await Promise.resolve() })
    expect(reads, 'the show read layout for a pane fitted before it').toBe(0)
    expect(owedFitStats().onShow).toBe(0)
    expect(h.result.current).toBe(5)
  })

  it('E2 CONTROL not row-aimed: nothing read in that task; the show pays, as before', async () => {
    early = false
    const h = mount(2)
    retarget(h, 5)
    await endOfTask()
    expect(reads, 'a pane no row aimed read layout in its own task').toBe(0)
    expect(h.result.current).toBe(2)
    expect(owedFitStats().early).toBe(0)
    frames = []
    await act(async () => { show(); await Promise.resolve() })
    expect(h.result.current).toBe(5)
    expect(owedFitStats().onShow).toBe(1)
  })

  it('E3 shown before the microtask ran: the show fits it, the early fit stands down', async () => {
    const h = mount(2)
    retarget(h, 5)
    await act(async () => { show(); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(h.result.current).toBe(5)
    expect(owedFitStats().early, 'a pane on screen was fitted as a hidden one').toBe(0)
    expect(owedFitStats().onShow).toBe(1)
  })

  it('E4 the aim lapsed before the microtask: no early read; the quiet batch fits it', async () => {
    const h = mount(2)
    retarget(h, 4)
    early = false
    await endOfTask()
    expect(reads, 'a pane no longer aimed was fitted early').toBe(0)
    expect(owedFitStats().early).toBe(0)
    runIdle()
    expect(h.result.current).toBe(4)
  })

  it('E5 an early fit leaves the batch nothing to read', async () => {
    const h = mount(2)
    retarget(h, 4)
    await endOfTask()
    expect(h.result.current).toBe(4)
    expect(owedFitsPending(), 'the fitted pane is still in the batch').toBe(0)
    const after = reads
    const batches = owedFitStats().batches
    // one round of the batch the owing commit armed (well inside the rested re-fit's REFIT_REST_MS, which is another read)
    act(() => { vi.advanceTimersByTime(OWED_FIT_QUIET_MS); runFrame(); vi.advanceTimersByTime(1) })
    expect(owedFitStats().batches, 'NON-VACUITY: the batch ran').toBe(batches + 1)
    expect(reads, 'the batch read a pane fitted early').toBe(after)
  })

  it('E6 a pane unmounted in that task, or with its mode off, reads nothing', async () => {
    const h = mount(2)
    retarget(h, 5)
    h.unmount()
    await endOfTask()
    expect(reads, 'an unmounted pane read layout').toBe(0)
    expect(owedFitStats().early).toBe(0)
    hidden = false
    const g = mount(2)
    retarget(g, 5)
    g.rerender({ width: 800, content: 'GOOGL', on: false })
    await endOfTask()
    expect(reads, 'a pane with the one-row mode off read layout').toBe(0)
    g.unmount()
  })

  it('E7 one microtask a task, however many commits owe in it', async () => {
    const h = mount(2)
    retarget(h, 3)
    h.rerender({ width: 800, content: 'GOOGL', extra: 1 })
    h.rerender({ width: 800, content: 'GOOGL', extra: 2 })
    await endOfTask()
    expect(owedFitStats().early, 'the pane was fitted more than once in one task').toBe(1)
    expect(h.result.current).toBe(3)
    // the aim was asked by the first owing commit and by its one microtask: the two later commits queued nothing
    expect(earlyAsked, 'each owing commit queued a microtask of its own').toBe(2)
  })

  it('E8 a pane fitted early that owes again in a later task fits early again', async () => {
    const h = mount(2)
    retarget(h, 3)
    await endOfTask()
    expect(h.result.current).toBe(3)
    need = 5
    h.rerender({ width: 800, content: 'GOOGL Alphabet Inc' })   // the name landed: the row is longer
    await endOfTask()
    expect(h.result.current).toBe(5)
    expect(owedFitStats().early).toBe(2)
    reads = 0
    await act(async () => { show(); await Promise.resolve() })
    expect(reads).toBe(0)
    expect(owedFitStats().onShow).toBe(0)
  })

  // ── (2026-12-29, the review of #6671, C7 and C8) what an early fit is counted as ──
  it('E9 an early run whose answer is already known for the row is counted apart from the fits that read layout', async () => {
    let known = true
    const h = mount(2)
    // a row this chart has met before (the pane's memory answers: no layout is read for it)
    retarget(h, 2, 'GOOGL', { clipKnown: () => known })
    await endOfTask()
    expect([owedFitStats().early, owedFitStats().earlyKnown], 'a run answered from memory was counted as a fit that read layout').toEqual([0, 1])
    // a row it has not: the fit reads layout
    known = false
    retarget(h, 4, 'NVDA', { clipKnown: () => known })
    await endOfTask()
    expect(h.result.current, 'NON-VACUITY: the fit stepped').toBe(4)
    expect([owedFitStats().early, owedFitStats().earlyKnown]).toEqual([1, 1])
    expect(owedFitStats().onShow).toBe(0)
  })

  it('E10 what the early fits cost is counted: in all, and the dearest', async () => {
    let t = 1000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (t += 3))
    try {
      const h = mount(2)
      expect([owedFitStats().earlyMs, owedFitStats().earlyMaxMs], 'NON-VACUITY: nothing counted before an early fit').toEqual([0, 0])
      retarget(h, 5)
      await endOfTask()
      const one = owedFitStats().earlyMs
      expect(owedFitStats().early).toBe(1)
      expect(one, 'the early fit cost nothing by its own count').toBeGreaterThan(0)
      expect(owedFitStats().earlyMaxMs).toBe(one)
      // a second, cheaper one (no step): the total grows, the dearest stays
      retarget(h, 5, 'NVDA')
      await endOfTask()
      expect(owedFitStats().early).toBe(2)
      expect(owedFitStats().earlyMs).toBeGreaterThan(one)
      expect(owedFitStats().earlyMaxMs).toBeGreaterThanOrEqual(owedFitStats().earlyMs - one)
      // a fit the SHOW pays for is not an early fit's cost
      const total = owedFitStats().earlyMs
      early = false
      retarget(h, 7, 'AMD')
      await endOfTask()
      await act(async () => { show(); await Promise.resolve() })
      expect(owedFitStats().onShow).toBe(1)
      expect(owedFitStats().earlyMs, 'the show fit was counted as an early fit cost').toBe(total)
    } finally { clock.mockRestore() }
  })
})
