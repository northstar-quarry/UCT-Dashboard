// @vitest-environment node
// THE FEED'S YIELD AND THE NAMES LAST READ (workerCore.js header; 2026-12-21).
//   W1 `taskYield` resolves in a NEW TASK without a timer: whatever was queued before it runs first, in order; every
//      TIMER_EVERY-th yield is a 0 ms timer; with no MessageChannel it is the timer, as before
//   W2 the feed's consumer is handed the names this worker was last asked to read, the member's own asks ahead of the
//      background warms, newest first, each once: the day snapshot's first shards (lib/minuteFrames/consumer.js)
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createWorkerCore, taskYield, TIMER_EVERY, RECENT_NAMES } from './workerCore'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

describe('the yield is a task, not a timer', () => {
  it('W1 a message, not a timer; every TIMER_EVERY-th a timer; no channel: the timer', async () => {
    const posted = []
    const timers = []
    const port1 = { onmessage: null }
    const port2 = { postMessage: (x) => posted.push(x) }
    const y = taskYield({ channel: () => ({ port1, port2 }), timer: (fn) => timers.push(fn) })
    const done = []
    for (let i = 1; i < TIMER_EVERY; i++) y().then(() => done.push(i))
    await null
    expect(posted).toHaveLength(TIMER_EVERY - 1)
    expect(timers).toHaveLength(0)
    expect(done).toEqual([])                                    // nothing resolves before its message is delivered
    port1.onmessage()
    port1.onmessage()
    await null
    expect(done).toEqual([1, 2])                                // in the order asked
    y().then(() => done.push('timer'))                          // the TIMER_EVERY-th
    expect(timers).toHaveLength(1)
    expect(posted).toHaveLength(TIMER_EVERY - 1)
    timers[0]()
    await null
    expect(done).toEqual([1, 2, 'timer'])
    // no MessageChannel here: the timer, as before
    const t2 = []
    const plain = taskYield({ channel: null, timer: (fn) => t2.push(fn) })
    plain(); plain()
    expect(t2).toHaveLength(2)
    // a channel that cannot be made or posted to: the timer for that yield
    const t3 = []
    const broken = taskYield({ channel: () => { throw new Error('no') }, timer: (fn) => t3.push(fn) })
    broken()
    expect(t3).toHaveLength(1)
  })

  it('W1 the platform\'s own channel: a task queued BEFORE the yield runs before it resumes', async () => {
    const y = taskYield()
    const order = []
    const ch = new MessageChannel()
    ch.port1.onmessage = () => order.push('read')               // a page's request, already posted
    ch.port2.postMessage(0)
    await y()
    order.push('resumed')
    ch.port1.close()
    expect(order).toEqual(['read', 'resumed'])
    for (let i = 0; i < 40; i++) await y()                      // (and it keeps resolving, the timer turns included)
  })
})

describe('the names last read', () => {
  const B1 = '20261128T0131Z', BASE = 'https://x.test/seed/', MANIFEST = `${BASE}latest.json`
  const rows = synthBars(300, { step: 900, seed: 3, t0: Date.UTC(2026, 10, 27, 21, 0) / 1000 - 900 - 299 * 900 })
  const pack = seedPackOf({ AAA: rows, BBB: rows, CCC: rows }, { tf: '15', build: B1, asof: '2026-11-27' })
  const manifest = { v: 1, kind: 'ffseed', build: B1, tfs: { '15': { url: `${B1}/15.ffs`, bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex') } } }
  const fetchFn = async (url) => (String(url) === MANIFEST ? new Response(JSON.stringify(manifest)) : String(url).endsWith('.ffs') ? new Response(pack) : new Response('', { status: 404 }))

  it('W2 the member\'s own asks first, then the warms, newest first, each once', async () => {
    const made = []
    const load = () => ({ createMinuteFrameConsumer: (opts) => { const c = { opts, start() {}, stop() {}, syncNow: async () => {}, status: () => ({}) }; made.push(c); return c } })
    const posted = []
    const t = Date.UTC(2026, 10, 28, 2, 0)
    const core = createWorkerCore({ tabId: 'A', makeIO: async () => memoryIO(), fetchFn, post: (m) => posted.push(m), now: () => t, engineOpts: { now: () => t }, liveOpts: { load }, jitterMs: 0 })
    let n = 0
    const ask = async (msg) => { const id = `A${++n}`; await core.onMessage({ ...msg, id }); return posted.find((m) => m.id === id)?.res }
    await ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })
    await core.ingesting()
    await settle()
    // the page's charts read before the feed starts: its own asks (urgent), a list's neighbours (a warm, a readMany)
    await ask({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await ask({ op: 'readMany', syms: ['CCC', 'ZZZ'], tf: '15' })
    await ask({ op: 'read', sym: 'BBB', tf: '15', urgent: true })
    await ask({ op: 'read', sym: 'QQQ', tf: '15' })
    await ask({ op: 'read', sym: 'AAA', tf: '15', urgent: true })
    await ask({ op: 'live', visible: true, atOpen: true })
    await settle()
    expect(made.length, 'NON-VACUITY: the feed runs').toBe(1)
    const priority = made[0].opts.priority
    expect(typeof priority).toBe('function')
    expect(priority()).toEqual(['AAA', 'BBB', 'QQQ', 'ZZZ', 'CCC'])
    // it is asked each time: a read made later is in the next answer; a name of both kinds is the member's
    await ask({ op: 'read', sym: 'CCC', tf: '15', urgent: true })
    expect(priority()).toEqual(['CCC', 'AAA', 'BBB', 'QQQ', 'ZZZ'])
    // (2026-12-30, aheadMemory) a typed text's completions, read a letter early, are no names of the member's
    expect(await ask({ op: 'readMany', syms: ['BBB', 'TTT'], tf: '15', ahead: true }), 'NON-VACUITY: answered').toEqual([expect.objectContaining({ build: B1 }), null])
    expect(priority()).toEqual(['CCC', 'AAA', 'BBB', 'QQQ', 'ZZZ'])
    // bounded
    for (let i = 0; i < RECENT_NAMES + 20; i++) await ask({ op: 'read', sym: `S${i}`, tf: '15', urgent: true })
    expect(priority().filter((s) => /^S\d+$/.test(s))).toHaveLength(RECENT_NAMES)
    expect(priority()[0]).toBe(`S${RECENT_NAMES + 19}`)
    // the feed's yield is the worker's (a task), handed to the consumer with it
    expect(typeof made[0].opts.yieldTo).toBe('function')
    core.close()
  })
})
