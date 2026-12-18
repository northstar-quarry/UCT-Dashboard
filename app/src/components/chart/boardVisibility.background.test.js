// A HIDDEN LAYER'S PASS RUNS AS A BACKGROUND TASK (boardVisibility whenInputQuiet, 2026-12-18). The slow-PC traces: the
// device worker's replies to a chart on screen waited p50 175 ms in the page's queue, behind the hidden passes' timer tasks.
// With scheduler.postTask the pass's look is a BACKGROUND-priority task (the page's other tasks go first), and a plain timer
// still runs it at HIDDEN_GATE_MAX_MS if the page is never idle enough. Fake timers, a fake scheduler whose tasks run only
// when the test says (the page's idle moments):
//   BG1 one background task is posted; the pass runs in it, once, and the deadline timer is gone after
//   BG2 a background task that never runs: the pass runs at HIDDEN_GATE_MAX_MS, and the task is aborted
//   BG3 a press still fresh: the next look is a background task delayed by what is left of HIDDEN_QUIET_MS
//   BG4 the cancel aborts the task and clears the timer: nothing runs
//   BG5 no `scheduler` global (jsdom, older browsers): a plain timer, as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { whenInputQuiet, noteBoardInput, HIDDEN_QUIET_MS, HIDDEN_GATE_MAX_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'

function fakeScheduler() {
  const posted = []
  // (a controller's signal names its controller: the test reads a posted task's priority back through it)
  class TaskController {
    constructor(o) { this.priority = o?.priority; this.signal = { aborted: false, owner: this } }
    abort() { this.signal.aborted = true }
  }
  const postTask = vi.fn((cb, opts = {}) => {
    const t = { opts, priority: opts.signal?.owner?.priority, ran: false }
    posted.push(t)
    return new Promise((resolve, reject) => {
      t.run = () => { if (opts.signal?.aborted) { reject(new Error('AbortError')); return } t.ran = true; resolve(cb()) }
    })
  })
  return { scheduler: { postTask }, TaskController, posted, runPosted: () => { for (const t of posted.splice(0)) t.run() } }
}

let fake
beforeEach(() => {
  vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests();
  fake = fakeScheduler()
  vi.stubGlobal('scheduler', fake.scheduler)
  vi.stubGlobal('TaskController', fake.TaskController)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const quietPast = () => noteBoardInput(Date.now() - HIDDEN_QUIET_MS - 50)

describe('whenInputQuiet with scheduler.postTask', () => {
  it('BG1 the pass runs in one background task, once', async () => {
    quietPast()
    const fn = vi.fn()
    whenInputQuiet(fn)
    expect(fake.scheduler.postTask).toHaveBeenCalledTimes(1)
    expect(fake.posted[0].priority).toBe('background')
    expect(fake.posted[0].opts.delay).toBe(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_GATE_MAX_MS - 100)
    expect(fn, 'not on a plain timer before the bound').toHaveBeenCalledTimes(0)
    fake.runPosted()
    expect(fn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HIDDEN_GATE_MAX_MS * 2)
    expect(fn, 'the deadline timer is gone').toHaveBeenCalledTimes(1)
  })

  it('BG2 a background task that never runs: the pass runs at HIDDEN_GATE_MAX_MS', async () => {
    quietPast()
    const fn = vi.fn()
    whenInputQuiet(fn)
    const task = fake.posted[0]
    await vi.advanceTimersByTimeAsync(HIDDEN_GATE_MAX_MS - 1)
    expect(fn).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(task.opts.signal.aborted, 'the background task is aborted').toBe(true)
    fake.runPosted(); await Promise.resolve()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('BG3 a fresh press: the next look is a background task delayed by what is left of the quiet wait', async () => {
    noteBoardInput(Date.now())
    const fn = vi.fn()
    whenInputQuiet(fn)
    fake.runPosted()                                   // the first look: the press is fresh, so it looks again later
    expect(fn).toHaveBeenCalledTimes(0)
    expect(fake.posted).toHaveLength(1)
    expect(fake.posted[0].priority).toBe('background')
    expect(fake.posted[0].opts.delay).toBe(HIDDEN_QUIET_MS)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS)
    expect(fn, 'only in the background task').toHaveBeenCalledTimes(0)
    fake.runPosted()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('BG4 the cancel aborts the task and clears the timer', async () => {
    quietPast()
    const fn = vi.fn()
    const cancel = whenInputQuiet(fn)
    const task = fake.posted[0]
    cancel()
    expect(task.opts.signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(HIDDEN_GATE_MAX_MS * 2)
    fake.runPosted(); await Promise.resolve()
    expect(fn).toHaveBeenCalledTimes(0)
  })
})

describe('whenInputQuiet without a scheduler', () => {
  it('BG5 no `scheduler` global: a plain timer, as before', async () => {
    vi.stubGlobal('scheduler', undefined)
    quietPast()
    const fn = vi.fn()
    whenInputQuiet(fn)
    expect(fake.scheduler.postTask).not.toHaveBeenCalled()
    expect(fn).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
