// ⛔ (2026-12-01, the deploy window: a shown chart's OWN request for a key it has no answer for, hanging on a slow pod) A
// SHOWN KEY'S FIRST ANSWER IS HEDGED. #3487 gave a press that joins a hung PREFETCH a deadline; a chart's own request had
// none, so a cold key (no lake, no device copy) stayed on its skeleton for as long as the pod held the request.
//   SH1 (red first) the own request hangs: a second goes out at SHOWN_HEDGE_MS (beside it, not instead), its answer lands
//   SH2 an answer inside the deadline: one request
//   SH3 the hedge hangs too: never more than two in flight for the key (no stacking)
//   SH4 a key that has answered: its polls are not hedged (the chart shows its rows; a slow poll is no blank)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, SHOWN_HEDGE_MS } from './network'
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

describe("a shown key's own request never hangs the chart", () => {
  it('SH1 (red first) the own request of the chart hangs: a second goes out at SHOWN_HEDGE_MS, and its answer lands', async () => {
    let n = 0
    const rec = recorder(async () => { n++; if (n === 1) return hang(); return answer(K) })
    const w = world({ request: rec.fn })
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(0)
    expect(rec.calls.length, 'NON-VACUITY: the own request is out').toBe(1)
    await vi.advanceTimersByTimeAsync(SHOWN_HEDGE_MS - 50)
    expect(rec.calls.length, 'hedged before the deadline').toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(rec.calls.length, 'the hung request was never hedged').toBe(2)
    expect(rec.calls[1].url).not.toMatch(/[?&]warm=1(?:&|$)/)
    await vi.advanceTimersByTimeAsync(10)
    expect(answered(w), 'the hedge answer did not land').toBe(true)
  })

  it('SH2 an answer inside the deadline: one request', async () => {
    const rec = recorder(async () => { await new Promise((r) => setTimeout(r, SHOWN_HEDGE_MS - 500)); return answer(K) })
    const w = world({ request: rec.fn })
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(SHOWN_HEDGE_MS + 200)
    expect(rec.calls.length).toBe(1)
    expect(answered(w)).toBe(true)
  })

  it('SH3 the hedge hangs too: never more than two in flight for the key', async () => {
    const rec = recorder(async () => hang())
    const w = world({ request: rec.fn })
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(SHOWN_HEDGE_MS * 4)
    expect(rec.max(), 'more than two requests in flight for one key').toBeLessThanOrEqual(2)
    expect(rec.calls.length).toBe(2)
  })

  it('SH4 a key already answered: its later poll is not hedged', async () => {
    let n = 0
    const rec = recorder(async () => { n++; if (n === 1) return answer(K); return hang() })
    const w = world({ request: rec.fn })
    w.registry.acquire?.(K)
    w.net.start(K)
    await vi.advanceTimersByTimeAsync(10)
    expect(answered(w)).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    const polls = rec.calls.length
    expect(polls, 'NON-VACUITY: a poll went out').toBeGreaterThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(SHOWN_HEDGE_MS * 3)
    expect(rec.calls.length, 'the poll of an answered key was hedged').toBe(polls)
    expect(rec.max(), 'the poll of an answered key was hedged (two in flight)').toBe(1)
  })
})
