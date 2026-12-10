// A CHART'S REQUEST THAT NEVER ANSWERS IS GIVEN UP AND ASKED AGAIN (2026-12-10; utils/lineGuard.js). OFF by default.
//   G  the guard itself        L  the shared lane: two hung background requests held every later one for good
//   H  the history lake: a hung index was shared by every later read of the symbol
//   N  a chart: the reconnect's catch-up and the Retry button joined the hung request
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { guardedFetch, lineGuardOn, __resetLineGuardForTests, LINE_GUARD_KEY, LINE_GUARD_DEFAULT_ON, HEADERS_DEADLINE_MS, BODY_DEADLINE_MS, STALE_ASK_MS } from './lineGuard'
import { createHistorySource } from '../data/historyLake/source'
import { createRegistry } from '../data/barStore/registry'
import { createNetwork } from '../data/barStore/network'
import { keyOf } from '../data/barStore/types'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const set = (v) => { if (v == null) localStorage.removeItem(LINE_GUARD_KEY); else localStorage.setItem(LINE_GUARD_KEY, v); __resetLineGuardForTests() }
const never = () => new Promise(() => {})
/** a request that ends only by its signal, as a browser's does */
const untilAborted = (signal) => new Promise((_, reject) => {
  const off = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) }
  if (signal?.aborted) off(); else signal?.addEventListener?.('abort', off)
})
const state = (p) => { const s = { v: 'PENDING' }; p.then((x) => { s.v = x }, (e) => { s.v = e.name }); return s }
const run = (ms) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers(); set(null) })

describe('the guard', () => {
  it('G1 no headers by the deadline: given up, its request aborted, and it is not an abort', async () => {
    set('1')
    let sig = null
    const s = state(guardedFetch((signal) => { sig = signal; return untilAborted(signal) }, (r) => r))
    await run(HEADERS_DEADLINE_MS - 1)
    expect([s.v, sig.aborted]).toEqual(['PENDING', false])
    await run(1)
    expect([s.v, sig.aborted]).toEqual(['LineTimeoutError', true])
  })
  it('G2 headers, then nothing: given up at the body deadline, counted from the headers', async () => {
    set('1')
    const s = state(guardedFetch(() => new Promise((r) => { setTimeout(() => r('res'), 10_000) }), never))
    await run(10_000 + BODY_DEADLINE_MS - 1)
    expect(s.v).toBe('PENDING')
    await run(1)
    expect(s.v).toBe('LineTimeoutError')
  })
  it('G3 CONTROL a slow line that is moving is never given up', async () => {
    set('1')
    const s = state(guardedFetch(() => new Promise((r) => { setTimeout(() => r('res'), HEADERS_DEADLINE_MS - 1) }),
      () => new Promise((r) => { setTimeout(() => r('rows'), BODY_DEADLINE_MS - 1) })))
    await run(HEADERS_DEADLINE_MS + BODY_DEADLINE_MS)
    expect(s.v).toBe('rows')
    expect(vi.getTimerCount(), 'no timer outlives it').toBe(0)
  })
  it("G4 the caller's own abort is an abort, and leaves no timer", async () => {
    set('1')
    const ctl = new AbortController()
    const s = state(guardedFetch(untilAborted, (r) => r, ctl.signal))
    ctl.abort()
    await run(0)
    expect([s.v, vi.getTimerCount()]).toEqual(['AbortError', 0])
  })
  it('G5 off, the default: the same signal, no timer, no end', async () => {
    expect(LINE_GUARD_DEFAULT_ON).toBe(false)
    for (const [v, on] of [[null, false], ['0', false], ['yes', false], ['1', true]]) { set(v); expect(lineGuardOn(), String(v)).toBe(on) }
    set(null)
    const ctl = new AbortController()
    let sig = null
    const timers = vi.getTimerCount()
    const s = state(guardedFetch((signal) => { sig = signal; return never() }, (r) => r, ctl.signal))
    expect([sig === ctl.signal, vi.getTimerCount() - timers]).toEqual([true, 0])
    await run(600_000)
    expect(s.v).toBe('PENDING')
  })
})

describe('the shared lane', () => {
  const world = async () => {
    vi.resetModules()
    localStorage.setItem('barspack.version', 'test')
    const sent = []
    globalThis.fetch = vi.fn((url, o) => { sent.push(String(url)); return untilAborted(o?.signal) })
    const lane = await import('./prefetchBars')
    return { lane, sent }
  }
  afterEach(() => localStorage.removeItem('barspack.version'))
  for (const on of [true, false]) {
    it(on ? 'L1 two hung background requests are given up, and the next ones go' : 'L2 CONTROL off: they hold both slots', async () => {
      set(on ? '1' : null)
      const { lane, sent } = await world()
      const ends = ['/x/a', '/x/b', '/x/c'].map((u) => state(lane.barsLaneRequest(u, { priority: 'urgent' })))
      await run(HEADERS_DEADLINE_MS - 1)
      expect(sent).toEqual(['/x/a', '/x/b'])
      await run(1 + 5_000)
      expect(sent).toEqual(on ? ['/x/a', '/x/b', '/x/c'] : ['/x/a', '/x/b'])
      expect(ends.map((e) => e.v)).toEqual(on ? ['LineTimeoutError', 'LineTimeoutError', 'PENDING'] : ['PENDING', 'PENDING', 'PENDING'])
    })
  }
})

describe('the history lake', () => {
  for (const on of [true, false]) {
    it(on ? 'H1 a hung index is given up, and the next read asks again' : 'H2 CONTROL off: every later read waits on the hung one', async () => {
      set(on ? '1' : null)
      let asks = 0
      const src = createHistorySource({ decoder: { decode: () => null, warm: () => {} }, fetch: async (url, o) => {
        asks++
        if (asks === 1) return untilAborted(o?.signal)
        return { status: 404, ok: false, headers: { get: () => null } }
      } })
      const first = state(src.loadIndex('AAA'))
      await run(HEADERS_DEADLINE_MS)
      const second = state(src.loadIndex('AAA'))
      await run(1000)
      expect([first.v, second.v, asks]).toEqual(on ? ['LineTimeoutError', null, 2] : ['PENDING', 'PENDING', 1])
    })
  }
  it('H3 a hung piece is given up', async () => {
    set('1')
    const index = { symbol: 'AAA', series: { 5: { '2026Q4': { first: 1, last: 2, bars: 2, crc: 1, off: 0, bytes: 9 } } }, splits: [] }
    const src = createHistorySource({ decoder: { decode: () => null, warm: () => {} }, fetch: async (url, o) => (
      String(url).includes('/index/') ? { status: 200, ok: true, headers: { get: () => null }, json: async () => index } : untilAborted(o?.signal)) })
    const s = state(src.loadBars('AAA', '5'))
    await run(HEADERS_DEADLINE_MS)
    expect(s.v).toBe('LineTimeoutError')
  })
})

describe('a chart', () => {
  const K = keyOf({ sym: 'SIM', tf: '5' })
  const chart = async (on) => {
    set(on ? '1' : null)
    const sent = []
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
      request: (url, o) => { const q = { at: Date.now() - T0, signal: o?.signal }; sent.push(q); return untilAborted(o?.signal) } })
    registry.acquire?.(K)
    net.start(K)
    await run(0)
    return { net, sent, firstAborted: () => sent[0].signal.aborted }
  }
  it('N1 the catch-up after a reconnect (or the Retry button) asks again, when the request out is old', async () => {
    const w = await chart(true)
    await run(STALE_ASK_MS)
    const before = w.sent.length                                    // (its own, and the hedge beside it)
    w.net.kick(K)
    await run(0)
    expect(w.firstAborted()).toBe(true)
    expect(w.sent.length).toBe(before + 1)
  })
  it('N2 CONTROL a young request is joined, as ever; and off, an old one is', async () => {
    const young = await chart(true)
    await run(STALE_ASK_MS - 1)
    const n = young.sent.length
    young.net.kick(K)
    await run(0)
    expect([young.firstAborted(), young.sent.length]).toEqual([false, n])
    const off = await chart(false)
    await run(STALE_ASK_MS * 4)
    const m = off.sent.length
    off.net.kick(K)
    await run(0)
    expect([off.firstAborted(), off.sent.length]).toEqual([false, m])
  })
})
