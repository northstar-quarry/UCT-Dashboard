// @vitest-environment node
/**
 * ONE WORKER LANE, WITH EVERY RULE THE PAGE'S WORKERS LEARNED (2026-12-01, A1a).
 *   L1 inline until the worker says it is ready; then posted
 *   L2 a worker that cannot start is dead for the page: every job inline, never started again
 *   L3 a worker that errors: every posted AND queued job re-runs inline, each settled once (urgent at once, background
 *      one per task, an urgent one first); every later job inline; a late answer is dropped
 *   L4 the 2,000 ms deadline kills a silent worker (its jobs inline); a timer that fires far late (a frozen tab) re-arms once
 *   L5 supersede: a queued job of the same key is dropped (never posted); a posted one is cancelled in the worker and its
 *      late answer dropped
 *   L6 abort while queued: dropped, never posted, rejects the abort; while posted: cancelled in the worker
 *   L7 urgent before background (at most `inFlight` posted at once)
 *   L8 idle terminate after `idleMs` with nothing in flight; the next job starts a new worker (not dead)
 *   L9 the switch: disabled, the worker is never started
 *   L10 a worker's cancelled / failed answer rejects
 */
import { describe, it, expect } from 'vitest'
import { createWorkerLane, SupersededError, WORKER_JOB_DEADLINE_MS, IDLE_TERMINATE_MS } from './workerLane'

function clock() {
  let t = 0
  let timers = []
  let nextId = 1
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ id, at: t + ms, fn }); return id },
    clearTimer: (id) => { timers = timers.filter((x) => x.id !== id) },
    advance(ms) {
      const end = t + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const x = timers[0]
        if (!x || x.at > end) break
        timers.shift(); t = Math.max(t, x.at); x.fn()
      }
      t = end
    },
    jump(ms) { t += ms },   // the clock moves, no timer runs (a frozen tab)
    pending: () => timers.length,
  }
}
class FakeWorker {
  constructor() { this.posted = []; this.terminated = false; FakeWorker.all.push(this) }
  postMessage(m) { this.posted.push(m) }
  terminate() { this.terminated = true }
  ready() { this.onmessage({ data: { ready: true } }) }
  answer(id, value) { this.onmessage({ data: { id, ok: true, value } }) }
  jobs() { return this.posted.filter((m) => m.op !== 'cancel') }
}
FakeWorker.all = []
const flush = () => new Promise((r) => setTimeout(r, 0))

function make(o = {}) {
  FakeWorker.all = []
  const c = clock()
  const tasks = []
  const ran = []
  const lane = createWorkerLane({
    makeWorker: () => new FakeWorker(),
    runInline: (job) => { ran.push(job); return `inline:${job}` },
    toMessage: (job) => ({ payload: { job } }),
    cancelMessage: (id) => ({ op: 'cancel', id }),
    setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now,
    yieldTask: (fn) => tasks.push(fn),
    ...o,
  })
  const w = () => FakeWorker.all.at(-1)
  return { lane, c, tasks, ran, w }
}
async function readyLane(o) {
  const t = make(o)
  await t.lane.run('boot')   // inline: starts the worker
  t.w().ready()
  t.ran.length = 0
  return t
}

describe('L1 inline until ready', () => {
  it('a job before the worker is ready runs inline; after it, posted', async () => {
    const { lane, ran, w } = make()
    expect(await lane.run('a')).toBe('inline:a')
    expect(ran).toEqual(['a'])
    expect(w().posted).toEqual([])
    w().ready()
    const p = lane.run('b')
    expect(w().posted).toEqual([{ job: 'b', id: 1 }])
    w().answer(1, 'B')
    expect(await p).toBe('B')
    expect(ran).toEqual(['a'])
  })
})

describe('L2 a worker that cannot start', () => {
  it('is dead for the page: inline, never started again', async () => {
    let made = 0
    const { lane } = make({ makeWorker: () => { made++; throw new Error('csp') } })
    expect(await lane.run('a')).toBe('inline:a')
    expect(await lane.run('b')).toBe('inline:b')
    expect(made).toBe(1)
    expect(lane.isDead()).toBe(true)
  })
})

describe('L3 a worker that errors', () => {
  it('re-runs every posted and queued job inline, once each, urgent first; later jobs inline', async () => {
    const { lane, ran, w, tasks } = await readyLane({ inFlight: 1 })
    const out = []
    const p1 = lane.run('bg1').then((v) => out.push(v))
    const p2 = lane.run('bg2').then((v) => out.push(v))
    const p3 = lane.run('urg', { urgent: true }).then((v) => out.push(v))
    expect(w().jobs().map((m) => m.job)).toEqual(['bg1'])
    const dead = w()
    dead.onerror({ preventDefault() {} })
    expect(dead.terminated).toBe(true)
    expect(ran).toEqual(['urg'])            // the urgent one at once
    while (tasks.length) tasks.shift()()    // background ones, one per task
    await Promise.all([p1, p2, p3])
    expect(ran.sort()).toEqual(['bg1', 'bg2', 'urg'])
    dead.answer(1, 'late')                  // a late answer settles nothing twice
    await flush()
    expect(out.sort()).toEqual(['inline:bg1', 'inline:bg2', 'inline:urg'])
    expect(await lane.run('c')).toBe('inline:c')
    expect(FakeWorker.all.length).toBe(1)
  })
})

describe('L4 the deadline', () => {
  it('a job unanswered for 2,000 ms kills the worker and is answered inline', async () => {
    const { lane, c, w, tasks } = await readyLane()
    const p = lane.run('a')
    c.advance(WORKER_JOB_DEADLINE_MS - 1)
    expect(lane.isDead()).toBe(false)
    c.advance(1)
    expect(lane.isDead()).toBe(true)
    expect(w().terminated).toBe(true)
    while (tasks.length) tasks.shift()()   // a background job re-runs in a task of its own
    expect(await p).toBe('inline:a')
  })
  it('a timer that fires far late (a frozen tab) re-arms once instead', async () => {
    const { lane, c } = await readyLane()
    lane.run('a')
    c.jump(10_000)              // frozen: the clock moved, the timer did not run
    c.advance(0)                // it runs now, 10 s late
    expect(lane.isDead()).toBe(false)
    expect(lane.stats().graced).toBe(1)
    c.advance(WORKER_JOB_DEADLINE_MS)
    expect(lane.isDead()).toBe(true)
  })
})

describe('L5 supersede', () => {
  it('a queued job of the same key is dropped, never posted', async () => {
    const { lane, w } = await readyLane({ inFlight: 1 })
    lane.run('x')
    const old = lane.run('k1', { supersede: 'chart' })
    const nu = lane.run('k2', { supersede: 'chart' })
    await expect(old).rejects.toBeInstanceOf(SupersededError)
    w().answer(1, 'X')
    await flush()
    expect(w().jobs().map((m) => m.job)).toEqual(['x', 'k2'])
    w().answer(2, 'K2')
    expect(await nu).toBe('K2')
  })
  it('a posted job of the same key is cancelled in the worker; its late answer dropped', async () => {
    const { lane, w } = await readyLane()
    const old = lane.run('k1', { supersede: 'chart' })
    const nu = lane.run('k2', { supersede: 'chart' })
    await expect(old).rejects.toBeInstanceOf(SupersededError)
    expect(w().posted).toContainEqual({ op: 'cancel', id: 1 })
    w().answer(1, 'stale')
    w().answer(2, 'K2')
    expect(await nu).toBe('K2')
  })
})

describe('L6 abort', () => {
  it('while queued: dropped, never posted, rejects the abort', async () => {
    const { lane, w } = await readyLane({ inFlight: 1 })
    lane.run('x')
    const ac = new AbortController()
    const p = lane.run('y', { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    w().answer(1, 'X')
    await flush()
    expect(w().jobs().map((m) => m.job)).toEqual(['x'])
  })
  it('while posted: cancelled in the worker', async () => {
    const { lane, w } = await readyLane()
    const ac = new AbortController()
    const p = lane.run('y', { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(w().posted).toContainEqual({ op: 'cancel', id: 1 })
  })
  it('an already-aborted signal never runs', async () => {
    const { lane, ran } = await readyLane()
    const ac = new AbortController(); ac.abort()
    await expect(lane.run('y', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(ran).toEqual([])
  })
})

describe('L7 urgent before background', () => {
  it('an urgent job (or one that became urgent) is posted ahead of queued background jobs', async () => {
    const { lane, w } = await readyLane({ inFlight: 1 })
    lane.run('bg0')
    lane.run('bg1')
    let late = false
    lane.run('bg2', { isUrgent: () => late })
    lane.run('urg', { urgent: true })
    w().answer(1, '')
    await flush()
    expect(w().jobs().map((m) => m.job)).toEqual(['bg0', 'urg'])
    late = true
    w().answer(2, '')
    await flush()
    expect(w().jobs().map((m) => m.job)).toEqual(['bg0', 'urg', 'bg2'])
  })
})

describe('L8 idle terminate', () => {
  it('terminates after idleMs with nothing in flight; the next job starts a new worker', async () => {
    const { lane, c, w } = await readyLane()
    const p = lane.run('a')
    w().answer(1, 'A')
    await p
    const first = w()
    c.advance(IDLE_TERMINATE_MS - 1)
    expect(first.terminated).toBe(false)
    c.advance(1)
    expect(first.terminated).toBe(true)
    expect(lane.isDead()).toBe(false)
    expect(await lane.run('b')).toBe('inline:b')   // a new worker, not ready yet: inline
    expect(FakeWorker.all.length).toBe(2)
  })
  it('never while a job is in flight', async () => {
    const { lane, c, w } = await readyLane({ deadlineMs: IDLE_TERMINATE_MS * 2 })
    const p1 = lane.run('a'); const p2 = lane.run('b')
    w().answer(1, 'A'); await p1
    c.advance(IDLE_TERMINATE_MS + 10)          // b is still posted
    expect(lane.stats().idleTerminated).toBe(0)
    expect(w().terminated).toBe(false)
    w().answer(2, 'B')
    expect(await p2).toBe('B')
  })
})

describe('L9 the switch', () => {
  it('disabled: the worker is never started', async () => {
    const { lane } = make({ disabled: () => true })
    expect(await lane.run('a')).toBe('inline:a')
    expect(FakeWorker.all.length).toBe(0)
  })
})

describe('L10 cancelled and failed answers', () => {
  it('reject', async () => {
    const { lane, w } = await readyLane()
    const a = lane.run('a'); const b = lane.run('b')
    w().onmessage({ data: { id: 1, ok: false, cancelled: true } })
    w().onmessage({ data: { id: 2, ok: false, message: 'boom' } })
    await expect(a).rejects.toBeInstanceOf(SupersededError)
    await expect(b).rejects.toThrow('boom')
  })
})
