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
//   E10 (C7) what the early fits cost is counted (`earlyMs` in all, `earlyMaxMs` the longest slice): their time is in no
//       press budget, so the count is where it shows
//   (2026-12-29, the referee's reading of part 3 alone: `earlyMaxMs` 40.6 and 49.9 ms at normal speed) THE SLICES, on a
//   clock the test holds (each layout read costs `readCost` ms on it):
//   E11 THE RAIL: no slice runs past EARLY_FIT_SLICE_MS by more than one read; a fit that needs more is cut after a
//       step and goes on a task at a time; the same reads, one a level, in the same order; counted as ONE early fit
//   E12 a show between two slices takes the fit as it takes any owed fit (its own read and steps); the slice after it
//       finds nothing owed
//   E13 a press waiting to be handled goes first: the slice is put off to the next frame and reads nothing meanwhile
//   E14 the panes of one task share ONE slice: a pane whose turn comes after it is spent has not started
//   E15 (the clipped header at a swap's first frame) a row that changed after its early fit with no commit of the pane
//       (`rowMoved`: a leaf that renders by itself) is fitted again by the show, before the paint; an unchanged row
//       costs the show nothing. IN THE REAL ORDER (the review of 3630752fe8): the leaf's hooks are muted while hidden
//       and its change commits AT the show, after the show's listeners have run, so the row is asked in the show's
//       microtask; asked in the listener, it is still the row the early fit read
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'
import useRowLadder, { __resetOwedFitsForTests, __notePressForTests, OWED_FIT_QUIET_MS, EARLY_FIT_SLICE_MS, owedFitStats, owedFitsPending } from './useRowLadder'

let need = 0, reads = 0, frames = [], hidden = false, shownCbs = new Set(), early = true, earlyAsked = 0
// (the slices) a clock the test holds: null = the real one; else `performance.now()` answers it and each layout read
// costs `readCost` ms on it
let clockNow = null, readCost = 0, clockSpy = null
const holdClock = (cost) => { clockNow = 1000; readCost = cost; clockSpy = vi.spyOn(performance, 'now').mockImplementation(() => clockNow) }
function useHarness(props) {
  const [level, setLevel] = useState(0)
  useRowLadder({
    on: true, max: 9, level, setLevel, deferMeasure: true, isClipped: () => { reads++; if (clockNow != null) clockNow += readCost; return level < need },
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
/** the next frame, then the task right after it (where a slice goes on), and that task's microtasks */
const nextSlice = () => act(async () => { runFrame(); vi.advanceTimersByTime(1); for (let i = 0; i < 5; i++) await Promise.resolve() })
let saved
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  need = 0; reads = 0; frames = []; hidden = false; shownCbs = new Set(); early = true; earlyAsked = 0
  clockNow = null; readCost = 0
  __resetOwedFitsForTests()
  saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  let id = 0
  globalThis.requestAnimationFrame = (cb) => { frames.push({ id: ++id, cb }); return id }
  globalThis.cancelAnimationFrame = (x) => { frames = frames.filter((f) => f.id !== x) }
})
afterEach(() => {
  if (clockSpy) { clockSpy.mockRestore(); clockSpy = null }
  clockNow = null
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

  it('E10 what the early fits cost is counted: in all, and the longest slice; a fit the show pays for is not one', async () => {
    holdClock(1)
    const h = mount(2)
    expect([owedFitStats().earlyMs, owedFitStats().earlyMaxMs], 'NON-VACUITY: nothing counted before an early fit').toEqual([0, 0])
    retarget(h, 5)                 // four reads of 1 ms: one slice
    await endOfTask()
    expect(h.result.current).toBe(5)
    expect([owedFitStats().early, owedFitStats().earlyMs, owedFitStats().earlyMaxMs, owedFitStats().earlyCut]).toEqual([1, 4, 4, 0])
    retarget(h, 5, 'NVDA')         // a second, cheaper one (one read, no step): the total grows, the longest stays
    await endOfTask()
    expect([owedFitStats().early, owedFitStats().earlyMs, owedFitStats().earlyMaxMs]).toEqual([2, 5, 4])
    // a fit the SHOW pays for is not an early fit's cost
    early = false
    retarget(h, 7, 'AMD')
    await endOfTask()
    await act(async () => { show(); await Promise.resolve() })
    expect(h.result.current).toBe(7)
    expect(owedFitStats().onShow).toBe(1)
    expect(owedFitStats().earlyMs, 'the show fit was counted as an early fit cost').toBe(5)
  })

  // ── (2026-12-29) the slices ──
  it('E11 THE RAIL: no slice runs past its budget by more than one read; the rest goes on a task at a time, the same reads in the same order', async () => {
    expect(EARLY_FIT_SLICE_MS, 'NON-VACUITY: the budget').toBe(8)
    holdClock(3)
    const h = mount(2)
    __notePressForTests(Date.now())   // (the press on the row: the quiet batch waits OWED_FIT_QUIET_MS, as on the page)
    retarget(h, 8)                    // 2 -> 8: seven reads of 3 ms, 21 ms in one task before the slices
    await endOfTask()
    // slice 1: reads at 3, 6 and 9 ms; the step after the third finds the slice spent
    expect([reads, h.result.current], 'the whole fit ran in the task that owed it').toEqual([3, 5])
    expect(owedFitsPending(), 'a fit cut at its slice is not owed any more: a show would not take it').toBe(1)
    expect(owedFitStats().earlyCut).toBe(1)
    expect(owedFitStats().earlyMaxMs, 'a slice ran past its budget by more than one read').toBeLessThanOrEqual(EARLY_FIT_SLICE_MS + 3)
    // nothing more in this task, however long it lasts
    await endOfTask()
    expect(reads).toBe(3)
    // slice 2, a frame and a task later: reads at levels 5, 6, 7
    await nextSlice()
    expect([reads, h.result.current]).toEqual([6, 8])
    expect(owedFitStats().earlyCut).toBe(2)
    // slice 3: level 8 fits
    await nextSlice()
    expect([reads, h.result.current], 'the same reads as the unsliced fit, one a level').toEqual([7, 8])
    expect(owedFitsPending()).toBe(0)
    expect(owedFitStats().early, 'one fit, however many slices').toBe(1)
    expect(owedFitStats().earlyMs).toBe(21)
    expect(owedFitStats().earlyMaxMs).toBeLessThanOrEqual(EARLY_FIT_SLICE_MS + 3)
    // the show: nothing owed, nothing read
    reads = 0
    await act(async () => { show(); await Promise.resolve() })
    expect(reads, 'the show read layout for a pane fitted before it').toBe(0)
    expect(owedFitStats().onShow).toBe(0)
  })

  it('E12 a show between two slices takes the fit by itself, as any owed fit; the slice after it finds nothing', async () => {
    holdClock(3)
    const h = mount(2)
    __notePressForTests(Date.now())
    retarget(h, 8)
    await endOfTask()
    expect([reads, h.result.current], 'NON-VACUITY: cut after the first slice').toEqual([3, 5])
    reads = 0
    await act(async () => { show(); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(h.result.current, 'the press waited for the rest of the early fit: the header was shown short of its fit').toBe(8)
    expect(reads, 'the show own read and steps: levels 5, 6, 7 clip, 8 fits').toBe(4)
    expect(owedFitStats().onShow).toBe(1)
    await nextSlice()
    expect(reads, 'the slice after the show read a pane on screen').toBe(4)
    expect(owedFitStats().early).toBe(1)
  })

  it('E13 a press waiting to be handled goes first: the slice is put off and reads nothing meanwhile', async () => {
    holdClock(3)
    let waiting = false
    const had = Object.getOwnPropertyDescriptor(globalThis.navigator, 'scheduling')
    Object.defineProperty(globalThis.navigator, 'scheduling', { configurable: true, value: { isInputPending: () => waiting } })
    try {
      const h = mount(2)
      __notePressForTests(Date.now())
      retarget(h, 8)
      await endOfTask()
      expect(reads).toBe(3)
      waiting = true
      await nextSlice()
      await nextSlice()
      expect([reads, h.result.current], 'a slice ran with a press waiting').toEqual([3, 5])
      expect(owedFitsPending()).toBe(1)
      waiting = false
      await nextSlice()
      expect([reads, h.result.current]).toEqual([6, 8])
    } finally {
      if (had) Object.defineProperty(globalThis.navigator, 'scheduling', had)
      else delete globalThis.navigator.scheduling
    }
  })

  it('E14 the panes of one task share one slice: the pane whose turn comes after it is spent has not started', async () => {
    holdClock(3)
    const a = mount(2)
    const b = renderHook((p) => useHarness(p), { initialProps: { width: 800, content: 'AAPL' } })
    expect(b.result.current).toBe(2)
    __notePressForTests(Date.now())
    hidden = true; reads = 0; need = 4
    a.rerender({ width: 800, content: 'GOOGL' })
    b.rerender({ width: 800, content: 'GOOGL' })
    await endOfTask()
    // pane A: reads at 3, 6, 9 ms (levels 2, 3 clip, 4 fits). Pane B's turn comes with the slice spent
    expect([a.result.current, b.result.current, reads], 'both panes were fitted in the one task').toEqual([4, 2, 3])
    expect(owedFitStats().earlyMaxMs).toBeLessThanOrEqual(EARLY_FIT_SLICE_MS + 3)
    await nextSlice()
    expect([a.result.current, b.result.current, reads]).toEqual([4, 4, 6])
    expect(owedFitStats().early).toBe(2)
    expect(owedFitStats().earlyMaxMs).toBeLessThanOrEqual(EARLY_FIT_SLICE_MS + 3)
  })

  // ── (2026-12-29) the clipped header at a swap's first frame ──
  it('E15 a row that changed after its early fit with no commit of the pane is fitted again by the show; an unchanged row costs it nothing', async () => {
    let moved = false
    const h = mount(2)
    retarget(h, 4, 'GOOGL', { rowMoved: () => moved })
    await endOfTask()
    expect(h.result.current, 'NON-VACUITY: fitted early').toBe(4)
    expect(owedFitsPending()).toBe(0)
    // a leaf of the row renders by itself (a quote that landed while the layer was hidden: its hooks were muted). It
    // commits AT the show, AFTER the show's listeners have run: the row is wider from then, and the pane has not committed
    reads = 0
    await act(async () => {
      show()
      need = 6
      moved = true
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(h.result.current, 'the header was shown as its early fit left it: clipped at the first frame').toBe(6)
    expect(reads, 'the show own read and steps: levels 4, 5 clip, 6 fits').toBe(3)
    expect([owedFitStats().earlyRefit, owedFitStats().onShow]).toEqual([1, 1])
    // CONTROL: the same press on a row that did not change
    hidden = true
    moved = false
    reads = 0
    need = 7
    h.rerender({ width: 800, content: 'NVDA', rowMoved: () => moved })
    await endOfTask()
    expect(h.result.current).toBe(7)
    reads = 0
    await act(async () => { show(); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(reads, 'the show read layout for a row that is as its early fit left it').toBe(0)
    expect([owedFitStats().earlyRefit, owedFitStats().onShow]).toEqual([1, 1])
    // ...and a fit the SHOW took is not checked again at the next show (only an early fit is)
    hidden = true
    await act(async () => { for (const cb of [...shownCbs]) cb({}) })
    moved = true
    reads = 0
    await act(async () => { show(); for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(reads).toBe(0)
  })
})
