// A HIDDEN LAYER'S FULL PASS NEVER STARTS IN FRONT OF A PRESS (2026-11-29, cloud profile 46219051597: after every flip a
// 50-110 ms task, the hidden layer's first pass of the row ahead). boardVisibility.whenInputQuiet holds such a pass until no
// press is waiting (navigator.scheduling.isInputPending) and the last press is HIDDEN_QUIET_MS old:
//   Q1  quiet page: runs in the next task (as the setTimeout 0 it replaces); `sync` runs at once;
//   Q2  a press 50 ms ago: held until HIDDEN_QUIET_MS after it, then runs; a later press pushes it again;
//   Q3  a press waiting (isInputPending): held while it waits, runs once it is handled;
//   Q4  bounded: continuous input holds it at most HIDDEN_GATE_MAX_MS; a cancel runs nothing;
//   Q5  forwardWhileCurrent: a hidden CURRENT layer's prompt re-render (the row's first pass) waits for quiet.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  whenInputQuiet, noteBoardInput, HIDDEN_QUIET_MS, HIDDEN_GATE_MAX_MS, __resetKeptCatchUpForTests,
  createBoardVisibility, forwardWhileCurrent,
} from './boardVisibility'

let pending = false
beforeEach(() => {
  vi.useFakeTimers()
  __resetKeptCatchUpForTests()
  pending = false
  vi.stubGlobal('navigator', { ...globalThis.navigator, scheduling: { isInputPending: () => pending } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('whenInputQuiet', () => {
  it('Q1 a quiet page runs it in the next task; sync runs at once', () => {
    const fn = vi.fn()
    whenInputQuiet(fn)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(fn).toHaveBeenCalledTimes(1)
    const s = vi.fn()
    whenInputQuiet(s, { sync: true })
    expect(s).toHaveBeenCalledTimes(1)
  })

  it('Q2 held until HIDDEN_QUIET_MS after the last press; a later press pushes it again', () => {
    noteBoardInput(Date.now() - 50)
    const fn = vi.fn()
    whenInputQuiet(fn, { sync: true })
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(HIDDEN_QUIET_MS - 60)
    expect(fn).not.toHaveBeenCalled()
    noteBoardInput()                                   // another press
    vi.advanceTimersByTime(HIDDEN_QUIET_MS - 10)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(20)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('Q3 held while a press is waiting to be handled', () => {
    pending = true
    const fn = vi.fn()
    whenInputQuiet(fn)
    vi.advanceTimersByTime(300)
    expect(fn).not.toHaveBeenCalled()
    pending = false
    vi.advanceTimersByTime(10)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('Q4 continuous input holds it at most HIDDEN_GATE_MAX_MS; a cancel runs nothing', () => {
    pending = true
    const fn = vi.fn()
    whenInputQuiet(fn)
    vi.advanceTimersByTime(HIDDEN_GATE_MAX_MS - 50)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
    pending = false
    const c = vi.fn()
    const cancel = whenInputQuiet(c)
    cancel()
    vi.advanceTimersByTime(1000)
    expect(c).not.toHaveBeenCalled()
  })

  it('Q4b (review of #3191) the 2 s cap is monotonic: a wall clock set back an hour mid-hold does not extend it', () => {
    pending = true
    const fn = vi.fn()
    whenInputQuiet(fn)
    vi.advanceTimersByTime(1000)
    vi.setSystemTime(Date.now() - 3_600_000)          // the wall clock jumps back an hour
    vi.advanceTimersByTime(HIDDEN_GATE_MAX_MS - 1000 + 50)
    expect(fn, 'held past the cap by a wall-clock jump').toHaveBeenCalledTimes(1)
  })

  it('Q5 a hidden current layer\'s first pass of its row waits for quiet (forwardWhileCurrent prompt)', () => {
    const vis = createBoardVisibility({ layer: true, current: true })
    vis.set('hidden')
    vis.promptUntil = performance.now() + 5000
    const notify = vi.fn()
    const { cb, stop } = forwardWhileCurrent(vis, notify)
    noteBoardInput()
    cb()
    vi.advanceTimersByTime(HIDDEN_QUIET_MS - 20)
    expect(notify, 'started in front of a press made just before').not.toHaveBeenCalled()
    vi.advanceTimersByTime(40)
    expect(notify).toHaveBeenCalledTimes(1)
    stop()
  })
})
