// ⛔ (2026-11-30, a deploy's slow pod: rig 46490868788) A CHART NEVER WAITS ON A HUNG PREFETCH. A tf press found only the
// previous press's prefetch in flight for its key and joined it with no deadline (TFSL 60m: a 503 after 14.4 s; FBIN
// 5m: hung 9.7 s, then dropped): the old timeframe stayed under the new label, then blank.
//   PJ1 a hung prefetch: the chart's own (non-warm) request goes out at PRESS_JOIN_DEADLINE_MS and its answer lands
//   PJ2 the chart's own request answered 503: asked again within the error backoff, and that answer lands
//   PJ3 a prefetch that answers inside the deadline: no second request
//   PJ4 a prefetch out longer than PREFETCH_TIMEOUT_MS when the chart joins: given up (aborted), the chart's request
//       takes the key's slot (never two in flight)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, PRESS_JOIN_DEADLINE_MS, PREFETCH_TIMEOUT_MS, ERROR_RETRY_MS } from './network'
import { keyOf } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

/** A contract answer for a 5m/1m key as the server would give it at Date.now(). */
function answer(key, { tailStatus = 'verified', sealLagS = 45, since = null, extra = {} } = {}) {
  const [sym, tfS] = key.split('_')
  const tf = Number(tfS)
  const now = Math.floor(Date.now() / 1000)
  const open = Date.UTC(2026, 10, 10, 14, 30) / 1000
  const bars = []
  for (let t = open; t <= now; t = bucketEndUnix(t, tf, {})) {
    const s = bucketStartUnix(t, tf, {})
    if (since != null && s <= since) continue
    bars.push({ t: s, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  }
  let C = null
  for (const b of bars) { const e = bucketEndUnix(b.t, tf, {}); if (e <= now - sealLagS) C = e }
  const last = bars[bars.length - 1]
  const dev = last && bucketEndUnix(last.t, tf, {}) > now ? { ...last, rev: Date.now() } : null
  return {
    bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:${tfS}:eth-clock`,
    series_rev: Date.now(), history_rev: 1, verified_through: tailStatus === 'verified' ? now : null,
    complete_through: C, developing: dev, tail_status: tailStatus, ...extra,
  }
}

function world({ request, hidden = false } = {}) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  let visibleCb = null
  const state = { hidden }
  const net = createNetwork({
    registry, request, isHidden: () => state.hidden, onVisible: (cb) => { visibleCb = cb; return () => {} },
  })
  return { registry, net, state, show: () => { state.hidden = false; visibleCb?.() } }
}

/** request mock that records calls and concurrency per key. */
function recorder(impl) {
  const calls = []
  let live = 0, maxLive = 0
  const fn = vi.fn(async (url, opts) => {
    calls.push({ url, opts, at: Date.now() })
    live++; maxLive = Math.max(maxLive, live)
    try { return await impl(url, opts) } finally { live-- }
  })
  return { fn, calls, max: () => maxLive }
}
const keyOfUrl = (url) => decodeURIComponent(url.split('/api/bars/')[1].split('?')[0])

// P3-S1 review fix 5 — THE DELAYED SIGNAL. INVARIANT: `tailExhausted(key)` is true exactly while
// the key's fast catch-up budget is spent (the tail stayed unverified / behind through every
// fast retry), a listener hears every flip, it clears the moment a poll finds the tail current,
// and a stopped key reports false.

const K = keyOf({ sym: 'SIM', tf: '5' })
const hang = () => new Promise(() => {})
const answered = (w) => !!w.registry.getSnapshot(K)?.restSeen

describe('a chart never waits on a hung prefetch', () => {
  it('PJ1 a hung prefetch: the chart sends its own request at the deadline, and it lands', async () => {
    let n = 0
    const rec = recorder(async () => { n++; if (n === 1) return hang(); return answer(K) })
    const w = world({ request: rec.fn })
    w.net.fetchOnce(K, { priority: 'background', warm: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(rec.calls.length, 'NON-VACUITY: the prefetch is out').toBe(1)
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(PRESS_JOIN_DEADLINE_MS - 50)
    expect(rec.calls.length, 'the chart sent before its deadline (it should wait a little)').toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(rec.calls.length, 'the chart never sent its own request').toBe(2)
    expect(rec.calls[1].url).not.toMatch(/[?&]warm=1(?:&|$)/)
    await vi.advanceTimersByTimeAsync(10)
    expect(answered(w), 'the own answer did not land').toBe(true)
  })

  it('PJ2 the own request answered 503: asked again within the backoff, and that lands', async () => {
    let n = 0
    const rec = recorder(async () => {
      n++
      if (n === 1) return hang()
      if (n === 2) throw Object.assign(new Error('unavailable'), { status: 503 })
      return answer(K)
    })
    const w = world({ request: rec.fn })
    w.net.fetchOnce(K, { priority: 'background' })
    await vi.advanceTimersByTimeAsync(0)
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(PRESS_JOIN_DEADLINE_MS + 10)
    expect(rec.calls.length).toBe(2)
    await vi.advanceTimersByTimeAsync(ERROR_RETRY_MS + PRESS_JOIN_DEADLINE_MS + 100)
    expect(rec.calls.length, 'the 503 was not asked again').toBeGreaterThanOrEqual(3)
    expect(answered(w)).toBe(true)
  })

  it('PJ3 a prefetch that answers inside the deadline: one request', async () => {
    const rec = recorder(async () => { await new Promise((r) => setTimeout(r, 200)); return answer(K) })
    const w = world({ request: rec.fn })
    w.net.fetchOnce(K, { priority: 'background' })
    await vi.advanceTimersByTimeAsync(0)
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(PRESS_JOIN_DEADLINE_MS + 50)
    expect(rec.calls.length).toBe(1)
    expect(answered(w)).toBe(true)
  })

  it('PJ4 a prefetch out past PREFETCH_TIMEOUT_MS is given up: the chart takes the slot, never two in flight', async () => {
    let n = 0
    const rec = recorder(async (url, opts) => {
      n++
      if (n === 1) return new Promise((_, reject) => { opts?.signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) })
      return hang()
    })
    const w = world({ request: rec.fn })
    w.net.fetchOnce(K, { priority: 'background' })
    await vi.advanceTimersByTimeAsync(PREFETCH_TIMEOUT_MS + 100)
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(PRESS_JOIN_DEADLINE_MS + 50)
    expect(rec.calls.length, 'the chart never sent').toBe(2)
    expect(rec.calls[0].opts?.signal?.aborted, 'the stale prefetch was not given up').toBe(true)
    expect(w.net.inflight(K), 'two requests in flight for one key').toBe(1)
  })
})
