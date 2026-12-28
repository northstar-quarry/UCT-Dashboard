// @vitest-environment node
// ⭐⭐ (2026-12-26) INPUT FIRST (client.js INPUT_FIRST_KEY): the cloud rig's #2 cause of a late switch was an input event
// waiting behind this client's worker replies (386 cases on the slow device), and typed-ahead answers landing just before
// Enter (547 of the 1,190 late switches were typed).
//   IF1 a queued input runs before the remaining replies: with an input pending, the worker's message is NOT handed to its
//       asker in that task; the input (the next task) runs first; then it is handed over      (fails on master)
//   IF1b its copy is in the synchronous cache in the message's own task (the input's peek finds it), no asker told
//   IF1c a board's `replies` batch is one unit: never split, every member handed over in ONE task
//   IF1d order: a message that arrives behind a deferred one waits behind it (a pack generation's drop never overtakes an
//        answer sent before it: the answer is not left in the cache after the drop)
//   IF1e bounded: an input that stays pending defers a message at most REPLY_DEFERS_MAX times, then it is handled
//   IF1f (negative) no input pending (or no isInputPending: Firefox, Safari): handled in its own task, as before
//   IF1g (negative) the key '0' (inputFirst false): handled at once even with an input pending
//   IF1h a worker error with a message deferred answers its asker null; IF1i a timed-out read's late answer is not cached
//   IF2 a typed-through answer is not decoded while the member is still typing: past its idle callback its asker is still
//       not told (no rows built), and the copy is cached                                         (fails on master)
//   IF2b the session ends (Enter on another name): not handed over in that key's task; at the next idle moment, its copy
//   IF2c a needed reply is never dropped: asked for in earnest (Enter's urgent read of it) it is handed over at once; typed
//        back to, at once; held too long (HELD_TYPING_MAX_MS) it is handed over at idle; never null
//   IF2d (negative) the key '0': handed over at the first idle callback, as before
//   IF2e (negative) only the typed lane's reads are held past the first idle: a plain read of a seen name (a board panel's
//        refreshDevice) is handed over at its first idle callback
// Round 2 (review of 15c0c6edbb): IF1k a message behind a deferred one is cached in its own task; IF1l a throw in one
// message's handling does not strand the rest; IF1m an answer with no rows is never cached; IF1n dispose: a restarted
// client never handles the old worker's leftover messages
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createDeviceClient, REPLY_DEFERS_MAX, HELD_TYPING_MAX_MS } from './client'
import { noteTypedNames, _resetReadSchedule } from './readSchedule'

const COLS = (c = 1) => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([c, c, c]), h: new Float64Array([c, c, c]),
  l: new Float64Array([c, c, c]), c: new Float64Array([c, c, c]), v: new Float64Array([9, 9, 9]), build: 'b' })

function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.allReads = () => w.posted.flatMap((m) => (m.op === 'readBatch' ? m.reads : m.op === 'read' ? [m] : []))
  w.find = (sym, tf) => w.allReads().find((x) => x.sym === sym && x.tf === tf)
  w.reply = (sym, tf, res) => ({ id: w.find(sym, tf).id, ok: true, res })
  w.answer = (sym, tf = 'D', res = COLS()) => w.onmessage({ data: w.reply(sym, tf, res) })
  return w
}
const hops = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve() }
async function stateOf(p) {
  let s = 'pending'
  p.then((v) => { s = { v } }, () => { s = 'rejected' })
  await hops()
  return s
}

/** A page: a manual task queue (`tasks`), an input flag the client's isInputPending reads, a manual idle queue. */
function boot(opts = {}) {
  const w = manualWorker()
  const tasks = []
  const idles = []
  const input = { pending: false }
  let clock = 1000
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, now: () => clock,
    quiet: (fn) => idles.push(fn),
    inputPending: () => input.pending,
    replyYield: (fn) => tasks.push(fn),
    ...opts,
  })
  return {
    w, c, tasks, idles, input,
    advance: (ms) => { clock += ms },
    /** the next task: the input's handler when one is pending (the browser's input priority), else the client's */
    runTask: (onInput = () => {}) => { if (input.pending) { input.pending = false; onInput(); return 'input' } const f = tasks.shift(); if (f) f(); return f ? 'reply' : null },
    runIdle: () => { for (const f of idles.splice(0)) f() },
  }
}

beforeEach(() => { _resetReadSchedule() })

describe('IF1 a queued input runs before the remaining replies', () => {
  it('IF1 with an input pending the answer waits for a later task; the input runs first', async () => {
    const { w, c, input, runTask } = boot()
    const order = []
    const p = c.getBars('NVDA', 'D', { urgent: true }).then((v) => { order.push('answer'); return v })
    input.pending = true
    w.answer('NVDA', 'D', COLS(4))
    await hops()
    expect(order, 'not handed over in the message task').toEqual([])
    expect(runTask(() => order.push('input'))).toBe('input')
    await hops()
    expect(order).toEqual(['input'])
    expect(runTask()).toBe('reply')
    const v = await p
    expect(order).toEqual(['input', 'answer'])
    expect(v.c[0]).toBe(4)
    expect(c.readScheduleStats()).toMatchObject({ yields: 1, precached: 1, inbox: 0 })
  })

  it('IF1b the copy is in the synchronous cache in the message task: the input\'s own peek finds it', async () => {
    const { w, c, input } = boot()
    const p = c.getBars('AMD', '5', { urgent: true })
    input.pending = true
    w.answer('AMD', '5', COLS(9))
    expect(c.peekBars('AMD', '5')?.c[0]).toBe(9)
    expect(await stateOf(p)).toBe('pending')
  })

  it('IF1c a board\'s replies batch is one unit: every member handed over in ONE task', async () => {
    const { w, c, input, runTask } = boot()
    const tfs = ['1', '5', '15', 'D']
    const got = []
    for (const tf of tfs) c.getBars('TSLA', tf, { urgent: true }).then(() => got.push(tf))
    input.pending = true
    w.onmessage({ data: { type: 'replies', replies: tfs.map((tf) => w.reply('TSLA', tf, COLS())) } })
    await hops()
    expect(got).toEqual([])
    runTask()          // the input
    await hops()
    expect(got).toEqual([])
    runTask()          // the batch, whole
    await hops()
    expect(got.sort()).toEqual([...tfs].sort())
  })

  it('IF1d a pack generation behind a deferred answer waits behind it: the drop is not overtaken', async () => {
    const { w, c, input, runTask } = boot()
    const p = c.getBars('MSFT', '5', { urgent: true })
    input.pending = true
    w.answer('MSFT', '5', COLS(2))
    w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5' } } })
    expect(c.peekBars('MSFT', '5'), 'not dropped before the answer it came after').not.toBe(null)
    runTask()          // the input
    runTask()          // the answer (its askers' continuations run in this task's microtasks)
    await stateOf(p)
    expect(c.peekBars('MSFT', '5'), 'the answer is in: the generation has not been handled yet').not.toBe(null)
    expect(runTask(), 'the generation, in a task of its own').toBe('reply')
    expect(c.peekBars('MSFT', '5'), 'the generation came last: the old copy is gone').toBe(null)
  })

  it('IF1e an input that stays pending defers a message at most REPLY_DEFERS_MAX times', async () => {
    const { w, c, input, tasks } = boot()
    const p = c.getBars('QQQ', 'D', { urgent: true })
    input.pending = true
    w.answer('QQQ', 'D')
    for (let i = 0; i < REPLY_DEFERS_MAX - 1; i++) tasks.shift()()   // the input never clears
    expect(await stateOf(p)).toBe('pending')
    tasks.shift()()
    expect(typeof (await stateOf(p))).toBe('object')
    expect(tasks.length).toBe(0)
  })

  it('IF1f (negative) no input pending: handed over in its own task, as before; and with no isInputPending at all', async () => {
    const { w, c, tasks } = boot()
    const p = c.getBars('SPY', 'D', { urgent: true })
    w.answer('SPY', 'D')
    expect(typeof (await stateOf(p))).toBe('object')
    expect(tasks.length).toBe(0)
    const b = boot({ inputPending: undefined })      // the default: navigator.scheduling absent in node
    const q = b.c.getBars('SPY', 'D', { urgent: true })
    b.w.answer('SPY', 'D')
    expect(typeof (await stateOf(q))).toBe('object')
  })

  it('IF1g (negative) the key off: handed over at once even with an input pending', async () => {
    const { w, c, input, tasks } = boot({ inputFirst: () => false })
    const p = c.getBars('IWM', 'D', { urgent: true })
    input.pending = true
    w.answer('IWM', 'D')
    expect(typeof (await stateOf(p))).toBe('object')
    expect(tasks.length).toBe(0)
  })

  it('IF1h a worker error with a message deferred answers its asker null (never a hang)', async () => {
    const { w, c, input, runTask } = boot()
    const p = c.getBars('DIA', 'D', { urgent: true })
    input.pending = true
    w.answer('DIA', 'D')
    w.onerror()
    expect((await stateOf(p)).v).toBe(null)
    runTask(); runTask()
    expect(c.readScheduleStats().inbox).toBe(0)
  })
  it('IF1j (negative) a deferred answer that failed (ok false) is not cached: its asker gets null, as when handled', async () => {
    const { w, c, input, runTask } = boot()
    const p = c.getBars('XLE', 'D', { urgent: true })
    input.pending = true
    w.onmessage({ data: { ...w.reply('XLE', 'D', COLS()), ok: false } })
    expect(c.peekBars('XLE', 'D')).toBe(null)
    runTask(); runTask()
    expect((await stateOf(p)).v).toBe(null)
  })

  it('IF1i (negative) a deferred answer whose read already gave up (timed out) is not cached, as an undeferred one is not', async () => {
    const timers = []
    const { w, c, input } = boot({ setTimer: (fn) => { timers.push(fn); return timers.length }, clearTimer: () => {} })
    const p = c.getBars('XLF', 'D', { urgent: true })
    for (const f of timers.splice(0)) f()            // the read's timeout
    expect((await stateOf(p)).v).toBe(null)
    input.pending = true
    w.answer('XLF', 'D')
    expect(c.peekBars('XLF', 'D')).toBe(null)
  })
  it('IF1k a message arriving behind a deferred one is cached in its own task (the input\'s peek finds it)', async () => {
    const { w, c, input } = boot()
    const a = c.getBars('AAA', 'D', { urgent: true })
    const b = c.getBars('BBB', 'D', { urgent: true })
    input.pending = true
    w.answer('AAA', 'D', COLS(1))
    w.answer('BBB', 'D', COLS(2))
    expect(c.peekBars('BBB', 'D')?.c[0]).toBe(2)
    expect(await stateOf(a)).toBe('pending')
    expect(await stateOf(b)).toBe('pending')
  })

  it('IF1l a throw in one message\'s handling does not strand the messages behind it', async () => {
    const { w, c, input, tasks } = boot({ stamp: () => 1 })
    const b = c.getBars('BBB', 'D', { urgent: true })
    input.pending = true
    w.onmessage({ data: { type: 'status', get info() { throw new Error('boom') } } })
    w.answer('BBB', 'D', COLS(2))
    input.pending = false
    expect(() => tasks.shift()()).toThrow('boom')
    expect(tasks.length, 'the next message is still scheduled').toBe(1)
    tasks.shift()()
    expect((await stateOf(b)).v?.c[0]).toBe(2)
  })

  it('IF1m (negative) a deferred answer with no rows is never cached', async () => {
    const { w, c, input } = boot()
    c.getBars('EMPTY', 'D', { urgent: true })
    input.pending = true
    w.answer('EMPTY', 'D', { ...COLS(), t: new Float64Array([]) })
    expect(c.peekBars('EMPTY', 'D')).toBe(null)
    expect(c.readScheduleStats().precached).toBe(0)
  })

  it('IF1n dispose: the inbox is cleared, and a restarted client never handles the old worker\'s leftover messages', async () => {
    const workers = []
    const { c, input, tasks } = boot({ makeWorker: () => { const x = manualWorker(); workers.push(x); return x } })
    c.getBars('OLD', '5', { urgent: true })
    const w0 = workers[0]
    input.pending = true
    w0.answer('OLD', '5')
    w0.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5' } } })   // the old worker's generation, deferred
    c.dispose()
    expect(c.readScheduleStats().inbox).toBe(0)
    input.pending = false
    const p = c.getBars('NEW', '5', { urgent: true })                          // a new worker
    const w1 = workers[1]
    expect(w1).toBeTruthy()
    w0.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5' } } })   // a straggler from the old one
    while (tasks.length) tasks.shift()()
    w1.answer('NEW', '5', COLS(6))
    expect((await stateOf(p)).v?.c[0]).toBe(6)
    while (tasks.length) tasks.shift()()
    expect(c.peekBars('NEW', '5')?.c[0], 'no old generation dropped the new copy').toBe(6)
  })
})

describe('IF2 a typed-through answer is not decoded while the member is typing', () => {
  it('IF2 past its idle callback, still typing past it: its asker is not told; the copy is cached', async () => {
    const { w, c, runIdle } = boot()
    noteTypedNames({ top: 'AAP', ahead: 'AAPL' })
    const p = c.getBars('AAP', '5', { urgent: true })
    noteTypedNames({ top: 'AAPL' })                  // typed through
    w.answer('AAP', '5', COLS(7))
    await hops()                                     // (its chain reaches the hold)
    runIdle()
    expect(await stateOf(p), 'no rows built for a name nobody paints').toBe('pending')
    runIdle()
    expect(await stateOf(p)).toBe('pending')
    expect(c.peekBars('AAP', '5')?.c[0]).toBe(7)
    expect(c.readScheduleStats().rehold).toBe(2)
  })

  it('IF2b the session ends (Enter): not in that key\'s task; at the next idle moment, its copy', async () => {
    const { w, c, runIdle } = boot()
    noteTypedNames({ top: 'NV' })
    const p = c.getBars('NV', 'D', { urgent: true })
    noteTypedNames({ top: 'NVDA' })
    w.answer('NV', 'D', COLS(3))
    await hops()                                     // (its chain reaches the hold)
    noteTypedNames(null)                             // Enter on NVDA: the search closed
    expect(await stateOf(p), 'not inside the Enter task').toBe('pending')
    runIdle()
    expect((await stateOf(p)).v?.c[0]).toBe(3)
  })

  it('IF2c a needed reply is never dropped: asked in earnest, at once', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'MSF' })
    const p = c.getBars('MSF', 'D', { urgent: true })
    noteTypedNames({ top: 'MSFT' })
    w.answer('MSF', 'D', { ...COLS(5), through: 5 })
    expect(await stateOf(p)).toBe('pending')
    c.getBars('MSF', 'D', { urgent: true, newerThan: 10 })   // Enter's own read of it (the cache copy refused)
    expect((await stateOf(p)).v?.c[0]).toBe(5)
  })

  it('IF2c ...typed back to: at once', async () => {
    const { w, c } = boot()
    noteTypedNames({ top: 'GOOG', others: ['GOOGL'] })
    const p = c.getBars('GOOGL', 'D')
    w.answer('GOOGL', 'D')
    expect(await stateOf(p)).toBe('pending')
    noteTypedNames({ top: 'GOOGL' })
    expect(typeof (await stateOf(p))).toBe('object')
  })

  it('IF2c ...held HELD_TYPING_MAX_MS: handed over at idle even mid-typing, its copy (never null)', async () => {
    const { w, c, runIdle, advance } = boot()
    noteTypedNames({ top: 'AM' })
    const p = c.getBars('AM', '5', { urgent: true })
    noteTypedNames({ top: 'AMD' })
    w.answer('AM', '5', COLS(8))
    await hops()                                     // (its chain reaches the hold)
    runIdle()
    expect(await stateOf(p)).toBe('pending')
    advance(HELD_TYPING_MAX_MS)
    noteTypedNames({ top: 'AMDL' })                  // (still typing: the session stays live)
    runIdle()
    expect((await stateOf(p)).v?.c[0]).toBe(8)
  })

  it('IF2e (negative) a plain read of a seen name (a board panel\'s refresh) goes at its first idle callback; the typed lane\'s is held', async () => {
    const { w, c, runIdle } = boot()
    noteTypedNames({ top: 'AAP' })
    const typed = c.getBars('AAP', '5', { urgent: true })    // the typed lane's read of the top
    noteTypedNames({ top: 'AAPL' })
    const plain = c.getBars('AAP', 'D')                       // a board panel's plain refreshDevice of a seen name
    w.answer('AAP', '5'); w.answer('AAP', 'D')
    await hops()
    runIdle()
    expect(typeof (await stateOf(plain)), 'not held past its first idle').toBe('object')
    expect(await stateOf(typed), 'the typed lane\'s still is').toBe('pending')
  })

  it('IF2d (negative) the key off: handed over at the first idle callback, as before', async () => {
    const { w, c, runIdle } = boot({ inputFirst: () => false })
    noteTypedNames({ top: 'AAP' })
    const p = c.getBars('AAP', '5', { urgent: true })
    noteTypedNames({ top: 'AAPL' })
    w.answer('AAP', '5')
    await hops()                                     // (its chain reaches the hold)
    runIdle()
    expect(typeof (await stateOf(p))).toBe('object')
  })
})
