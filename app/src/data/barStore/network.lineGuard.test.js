// ⛔ A CHART'S REQUEST THAT NEVER ANSWERS IS ASKED AGAIN, BESIDE IT (network STALE_ASK_MS; off unless uct.lineGuard = '1').
//   LG1 a reconnect with an old request out asks again beside it; the second's answer lands, the first is dropped, polls go on
//   LG2 ⛔ a stream that drops every 10 s never costs a 12 s answer: nothing is dropped before one answers
//   LG3 the first answers after all: the second is dropped
//   LG4 a young request, or a key already asked again, is joined; an ordinary kick always joins
//   LG5 a request out HUNG_ASK_MS is asked again with no kick at all, and a hung second one is replaced
//   LG6 a second that fails leaves the first alone
//   LG7 a reconnect asks at a random moment inside RECONNECT_SPREAD_MS, once
//   LG8 CONTROL off: none of it
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, LINE_GUARD_KEY, STALE_ASK_MS, HUNG_ASK_MS, RECONNECT_SPREAD_MS, SHOWN_HEDGE_MS } from './network'
import { keyOf } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const K = keyOf({ sym: 'SIM', tf: '5' })

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.removeItem(LINE_GUARD_KEY) })

function answer() {
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = Date.UTC(2026, 10, 10, 14, 30) / 1000; t <= now; t = bucketEndUnix(t, 5, {})) bars.push({ t: bucketStartUnix(t, 5, {}), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock', series_rev: Date.now(), history_rev: 1,
    verified_through: now, complete_through: bars[bars.length - 2]?.t ?? null, developing: { ...bars[bars.length - 1], rev: Date.now() }, tail_status: 'verified' }
}
/** A shown chart, answered once; every later request waits for the test's `q.ok()` / `q.fail()`. `fresh`: not answered yet. */
async function chart({ on = true, fresh = false } = {}) {
  if (on) localStorage.setItem(LINE_GUARD_KEY, '1')
  const sent = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
    request: (url, o) => new Promise((res, rej) => {
      const q = { url, at: Date.now(), dropped: false, ok: () => res(answer()), fail: () => rej(new Error('line')) }
      o?.signal?.addEventListener('abort', () => { q.dropped = true; const e = new Error('aborted'); e.name = 'AbortError'; rej(e) })
      sent.push(q)
    }) })
  registry.acquire?.(K)
  net.start(K)
  await run(0)
  if (!fresh) {
    sent[0].ok()
    await run(0)
    expect(registry.getSnapshot(K).restSeen).toBe(true)
    for (let i = 0; i < 600 && sent.length < 2; i++) await run(1000)   // (its next poll: the one that hangs)
    expect(sent.length, 'NON-VACUITY: a poll is out').toBe(2)
    sent.shift()
  }
  return { net, sent, registry, out: () => sent.filter((q) => !q.dropped).length }
}
const run = (ms) => vi.advanceTimersByTimeAsync(ms)
const again = async (w) => { w.net.kick(K, { again: true }); await run(0) }

describe("a chart's request that never answers", () => {
  it('LG1 a reconnect asks again beside it; that answer lands, the first is dropped, and the polls go on', async () => {
    const w = await chart()
    await run(STALE_ASK_MS)
    await again(w)
    expect([w.sent.length, w.sent[0].dropped]).toEqual([2, false])
    w.sent[1].ok()
    await run(0)
    expect([w.sent[0].dropped, w.net.inflight(K)]).toEqual([true, 0])
    for (let i = 0; i < 600 && w.sent.length < 3; i++) await run(1000)
    expect(w.sent.length, 'the next poll').toBe(3)
    w.sent[2].ok()
    await run(0)
    expect(w.net.inflight(K)).toBe(0)
  })

  it('LG2 a stream that drops every 10 s never costs a 12 s answer', async () => {
    const w = await chart({ fresh: true })
    await run(10_000)
    await again(w)
    await run(2_000)
    expect(w.sent.every((q) => !q.dropped), 'dropped before any answered').toBe(true)
    w.sent[0].ok()
    await run(0)
    expect(w.registry.getSnapshot(K).restSeen).toBe(true)
    // and with every answer taking longer still: the first is never dropped, nor does the line fill with asks
    const slow = await chart({ fresh: true })
    for (let i = 0; i < 5; i++) { await run(10_000); await again(slow) }
    expect(slow.sent[0].dropped).toBe(false)
    expect(slow.sent.length, 'the request, its hedge, and one more').toBe(3)
    expect(slow.out()).toBe(3)
  })

  it('LG3 the first answers after all: the second is dropped', async () => {
    const w = await chart()
    await run(STALE_ASK_MS)
    await again(w)
    w.sent[0].ok()
    await run(0)
    expect([w.sent[0].dropped, w.sent[1].dropped, w.net.inflight(K)]).toEqual([false, true, 0])
  })

  it('LG4 a young request is joined; a second kick adds nothing; an ordinary kick always joins', async () => {
    const w = await chart()
    await run(STALE_ASK_MS - 1000 - 1)
    await again(w)
    expect(w.sent.length).toBe(1)
    await run(STALE_ASK_MS)
    w.net.kick(K)
    await run(0)
    expect(w.sent.length).toBe(1)
    await again(w)
    await again(w)
    expect(w.sent.length).toBe(2)
  })

  it('LG5 with no kick at all, HUNG_ASK_MS; and a hung second one is replaced, never added to', async () => {
    const w = await chart()
    await run(HUNG_ASK_MS - 2000)
    expect(w.sent.length).toBe(1)
    await run(3000)
    expect(w.sent.length).toBe(2)
    await run(HUNG_ASK_MS)
    expect([w.sent.length, w.sent[0].dropped, w.sent[1].dropped]).toEqual([3, false, true])
    w.sent[2].ok()
    await run(0)
    expect(w.net.inflight(K)).toBe(0)
  })

  it('LG6 a second that fails leaves the first alone', async () => {
    const w = await chart()
    await run(STALE_ASK_MS)
    await again(w)
    w.sent[1].fail()
    await run(0)
    expect([w.sent[0].dropped, w.net.inflight(K)]).toEqual([false, 1])
    w.sent[0].ok()
    await run(0)
    expect(w.net.inflight(K)).toBe(0)
  })

  it('LG7 a reconnect asks at a random moment inside RECONNECT_SPREAD_MS, once', async () => {
    const w = await chart()
    await run(STALE_ASK_MS)
    for (let i = 0; i < 3; i++) w.net.kick(K, { again: true, spread: true })
    await run(RECONNECT_SPREAD_MS / 2 - 10)
    expect(w.sent.length).toBe(1)
    await run(20)
    expect(w.sent.length).toBe(2)
  })

  it('LG8 CONTROL off: joined, and only the hedge of a first answer goes out, as ever', async () => {
    const w = await chart({ on: false })
    await run(STALE_ASK_MS)
    w.net.kick(K, { again: true, spread: true })
    await run(HUNG_ASK_MS * 3)
    expect([w.sent.length, w.sent[0].dropped]).toEqual([1, false])
    const f = await chart({ on: false, fresh: true })
    await run(SHOWN_HEDGE_MS + HUNG_ASK_MS * 3)
    expect(f.out()).toBe(2)
  })
})
