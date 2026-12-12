// ⭐⭐ (2026-12-12, lane V) The JavaScript lane's background worker: every bar the chart loads, the last picture kept while a
// run computes, the clock tried twice, the work limit named. The worker here is the real run behind a fake thread.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { installScriptSandbox, resetScriptColumns } from './scriptColumns'
import { isHostLanePending } from './hostLaneAsync.js'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'
import { limitsFor, SCRIPT_MAX_BARS } from './jsLane/scriptLimits.js'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

let Q
const threads = []
function thread(reply = (m) => answerJob(Q, structuredClone(m))) {
  const w = { posted: [], terminated: false, terminate() { w.terminated = true },
    postMessage(m) { w.posted.push(m); queueMicrotask(() => { if (w.terminated) return; const a = reply(m, w); if (a) w.onmessage?.({ data: a }) }) } }
  threads.push(w)
  return w
}
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const DAY = 86400000
const bars = (n, shift = 0) => Array.from({ length: n }, (_, i) => {
  const c = 100 + ((n - 1 - i) % 37)
  return { t: new Date(Date.UTC(2026, 11, 4) - (n - 1 - i - shift) * DAY).toISOString().slice(0, 10), o: c, h: c, l: c, c, v: 1 }
})
const COUNT = 'indicator({ outputs: { n: {} }, compute(bar) { bar.state.n = (bar.state.n || 0) + 1; return { n: bar.state.n } } })'
const docOf = (source, extra = {}) => ({ id: 'u_w', name: 'js', version: 1, compute: { kind: 'script', fn: 'script:u_w', rev: 1, source, ...extra },
  plots: [{ key: 'n', style: 'line' }] })
const ask = (b, d = docOf(COUNT), ctx = {}) => computeFor(d, b, {}, { tf: 'D', sym: 'AAPL', hostPane: 'p', newestBarIsForming: false, ...ctx })
const use = (reply) => installScriptSandbox({ client: createJsWorkerClient({ factory: () => thread(reply) }), pack: packBars, load: async () => { throw new Error('page') } })

beforeAll(async () => { Q = await loadSandbox() })
beforeEach(() => { resetScriptColumns(); threads.length = 0 })

describe('a JavaScript indicator in the background worker', () => {
  it('reads every bar the chart loads, and says nothing about a start', async () => {
    use()
    const b = bars(11588)
    expect(Object.keys(ask(b))).toEqual([])
    await settle()
    const cols = ask(b)
    expect([cols.n[0], cols.n[11587]]).toEqual([1, 11588])
    expect(externalReadNotices(docOf(COUNT), cols)).toEqual([])
  })
  it('keeps the last picture on its own candles while the next run computes', async () => {
    use()
    const b = bars(50)
    ask(b); await settle(); ask(b)
    const next = [...b, { ...b[49], t: '2026-12-05' }]
    const held = ask(next)
    expect(isHostLanePending(held)).toBe(true)
    expect([held.n[49], held.n[50]]).toEqual([50, NaN])
    expect(ask(next, docOf(COUNT), { sym: 'MSFT' })).toEqual({})            // never another symbol's picture
    await settle()
    expect(ask(next).n[50]).toBe(51)
  })
  it('a live chart never piles up runs: only the newest waiting one of a pane is kept', async () => {
    use()
    for (let i = 0; i < 6; i++) ask(bars(60 + i))
    await settle()
    expect(threads[0].posted).toHaveLength(2)                               // the first, and the newest
    expect(ask(bars(65)).n[64]).toBe(65)
  })
  it('a neighbour prepared under the same instance never takes the visible chart\'s place', async () => {
    use()
    ask(bars(30), docOf(COUNT), { hostPane: 'other' })                       // the worker is busy
    const b = bars(40)
    ask(b)
    ask(bars(41), docOf(COUNT), { sym: 'MSFT' })
    await settle()
    expect(threads[0].posted).toHaveLength(3)
    expect(ask(b).n[39]).toBe(40)
  })
  it('a declared read is computed on the page and the run asked again', async () => {
    use()
    const src = "indicator({ timeframes: ['W'], outputs: { n: {} }, compute(bar) { return { n: bar.tf('W', 'close') } } })"
    const d = docOf(src, { timeframes: ['W'] })
    const b = bars(40)
    ask(b, d); await settle()
    const cols = ask(b, d)
    expect(columnErrors(cols)).toEqual({})
    expect(Number.isFinite(cols.n[39])).toBe(true)
    expect(threads[0].posted.length).toBe(2)
  })
})

describe('what stops a run', () => {
  const run = (client, n = 10) => client.run({ pane: 'a', n, source: COUNT, bars: packBars(bars(n)), inputs: {}, data: {}, reads: null, read: null })
  it('the clock is tried once more, then said as the clock', async () => {
    let calls = 0
    const slow = createJsWorkerClient({ factory: () => thread((m) => { calls += 1; return { id: m.id, error: { code: 'script:deadline', message: '' } } }) })
    const a = await run(slow)
    expect(calls).toBe(2)
    expect(a.error.code).toBe('script:deadline')
    expect(a.error.message).toMatch(/without finishing on this computer/)
    const once = createJsWorkerClient({ factory: () => thread((m) => (++calls === 3 ? { id: m.id, error: { code: 'script:deadline' } } : answerJob(Q, m))) })
    expect((await run(once)).columns.n[9]).toBe(10)
  })
  it('a worker that never answers is terminated, and the next run is not blocked', async () => {
    vi.useFakeTimers()
    try {
      let dead = 0
      const c = createJsWorkerClient({ factory: () => thread((m) => (++dead <= 2 ? null : answerJob(Q, m))) })
      const first = run(c)
      await vi.advanceTimersByTimeAsync(2 * (limitsFor(10).deadlineMs + 5001))
      expect((await first).error.code).toBe('script:deadline')
      expect(threads.slice(0, 2).map((w) => w.terminated)).toEqual([true, true])
      expect((await run(c)).columns.n[9]).toBe(10)
    } finally { vi.useRealTimers() }
  })
  it('its work is said as its work, the same at any clock, and is not tried again', async () => {
    const loop = 'indicator({ outputs: { n: {} }, compute() { for (;;) {} } })'
    expect(() => runScript(Q, loop, { bars: bars(5) }, { deadlineMs: 600000, ticks: 50 }))
      .toThrow(expect.objectContaining({ code: 'script:work-limit', message: expect.stringMatching(/far more work/) }))
    let calls = 0
    const c = createJsWorkerClient({ factory: () => thread((m) => { calls += 1; return { id: m.id, error: { code: 'script:work-limit', message: 'w' } } }) })
    expect((await run(c)).error.code).toBe('script:work-limit')
    expect(calls).toBe(1)
  })
  it('the limits grow with the bars, and a worker that cannot start says so', async () => {
    expect(limitsFor(SCRIPT_MAX_BARS).ticks).toBe(5 * SCRIPT_MAX_BARS)
    expect(limitsFor(11588).memoryBytes).toBeGreaterThan(110 * 1048576)
    const c = createJsWorkerClient({ factory: () => { throw new Error('no worker') } })
    expect(await run(c)).toHaveProperty('unavailable')
    await run(c)
    expect(c.usable()).toBe(false)
  })
})
