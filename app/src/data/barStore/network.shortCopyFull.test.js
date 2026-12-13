// FIX E (2026-12-13, a 12-13 sweep): two causes of a chart switch painted short, then filled.
//   (a) CGCFW 5m extended: the held copy held ONE row, its first request was a `since=` tail that answered one row, the chart
//       painted 2 bars and the 76 the server held came after. A copy holding fewer rows than half the view's first-paint
//       window asks the FULL window on its record's first request (network `_copyShort`); a copy at or past half, or one
//       the server proved whole, asks exactly as before (CONTROLS: never a later paint for a full copy).
//   (b) PSQH 1m extended: the older window (`scrollBack` -> `_serverScrollJob`, a `to=` page) asked `session=rth` for an
//       extended chart, because the record's session said 'eth' only once an extended subscriber had registered. The
//       window now asks the session its caller shows (network `_pageSession`).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, barsCountFor } from './network'
import { keyOf } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'
import { INTRADAY_POLL_MS } from '../../utils/intradayTailPoll'
import { inExtendedSession } from './extendedSession'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

const CK = 'b1:SIM:5:eth-clock'
/** The server's answer at Date.now(): every 5m bucket from `from` (default: the session's open) to now, `since` exclusive. */
function answer({ since = null, from = Date.UTC(2026, 10, 10, 14, 30) / 1000, extra = {} } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = from; t <= now; t = bucketEndUnix(t, 5, {})) {
    const s = bucketStartUnix(t, 5, {})
    if (since != null && s <= since) continue
    bars.push({ t: s, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  }
  let C = null
  for (const b of bars) { const e = bucketEndUnix(b.t, 5, {}); if (e <= now - 45) C = e }
  const last = bars[bars.length - 1]
  const dev = last && bucketEndUnix(last.t, 5, {}) > now ? { ...last, rev: Date.now() } : null
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: CK, series_rev: Date.now(), history_rev: 1,
    verified_through: now, complete_through: C, developing: dev, tail_status: 'verified', ...extra }
}
const sinceOf = (url) => (/since=(\d+)/.exec(url) ? Number(/since=(\d+)/.exec(url)[1]) : null)
function world(impl) {
  const calls = []
  const request = vi.fn(async (url, opts) => { calls.push(url); return impl(url, opts) })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  return { registry, net, calls }
}
/** A saved copy of `n` 5m session rows ending 15 minutes ago, sealed through its last row (the seal a `since=` tail reads). */
function savedCopy(w, key, n, extra = {}) {
  const end = bucketStartUnix(Math.floor(Date.now() / 1000), 5, {}) - 900
  const bars = []
  for (let t = end; bars.length < n; t -= 300) if (inExtendedSession(t)) bars.unshift({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  w.registry.dispatch(key, { type: 'idb-hit', payload: {
    bars, cache_key: CK, history_rev: 1, series_rev: 1, sealed_spans: [[bars[0].t, end + 300]], complete_through: end + 300, ...extra,
  } })
  return bars
}

describe('FIX E (a) — a short held copy asks the whole window on its first request', () => {
  const key = keyOf({ sym: 'SIM', tf: '5' })
  const half = Math.ceil(barsCountFor(key) / 2)

  it('a 1-row saved copy (CGCFW): the first request is the FULL window, never a since= tail', async () => {
    const w = world((url) => answer({ since: sinceOf(url) }))
    savedCopy(w, key, 1)
    expect(w.registry.getSnapshot(key).sealedSpans.length).toBeGreaterThan(0)
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.calls[0], 'the short copy asked whole').not.toMatch(/since=/)
    expect(w.calls[0]).toMatch(new RegExp(`bars=${barsCountFor(key)}(&|$)`))
    // the record has answered: its polls are deltas again, as before
    await vi.advanceTimersByTimeAsync(INTRADAY_POLL_MS + 10)
    expect(w.calls.length).toBeGreaterThan(1)
    expect(w.calls[1]).toMatch(/since=/)
  })

  it('CONTROL a copy at half the window: a since= tail, exactly as before (a full copy paints no later)', async () => {
    const w = world((url) => answer({ since: sinceOf(url) }))
    savedCopy(w, key, half)
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.calls[0]).toMatch(/since=/)
  })

  it('CONTROL a short copy the server proved whole (`whole_from`: a young listing IS its few rows): a since= tail', async () => {
    const w = world((url) => answer({ since: sinceOf(url) }))
    const first = bucketStartUnix(Math.floor(Date.now() / 1000), 5, {}) - 900 - 300   // (savedCopy's first row of 2)
    savedCopy(w, key, 2, { whole_from: first })
    expect(w.registry.getSnapshot(key).wholeFrom).toBe(first)
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.calls[0]).toMatch(/since=/)
  })

  it('a full answer that left the copy short is all the server holds: the next record of the key asks a since= tail', async () => {
    const w = world((url) => answer({ since: sinceOf(url) }))
    savedCopy(w, key, 1)
    const stop = w.net.start(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.calls[0]).not.toMatch(/since=/)
    expect(w.registry.getSnapshot(key).bars.length).toBeLessThan(half)   // (the session's 7 rows: short, and all there is)
    stop()
    const n = w.calls.length
    w.net.start(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.calls.length).toBe(n + 1)
    expect(w.calls[n], 'asked whole once on this page, not again').toMatch(/since=/)
  })
})

describe('FIX E (b) — the older window asks the session the chart shows', () => {
  const key = keyOf({ sym: 'SIM', tf: '1' })
  const answer1 = () => {
    const now = Math.floor(Date.now() / 1000)
    const bars = []
    for (let t = now - 37 * 60; t < now - 60; t += 60) bars.push({ t: t - (t % 60), o: 1, h: 1, l: 1, c: 1, v: 1 })
    return { bars, contract: 1, grid: 'eth-clock', session: 'eth', cache_key: 'b1:SIM:1:eth-clock', series_rev: 1, history_rev: 1, tail_status: 'verified' }
  }
  const sessionOf = (url) => /[?&]session=(rth|eth)\b/.exec(url)?.[1] ?? null
  const isWindow = (url) => /[?&]to=/.test(url)
  async function opened() {
    const w = world((url) => (isWindow(url) ? { bars: [], window_complete: true } : answer1()))
    // a regular-hours warm opened the key (its record's session: 'rth'), and it answered
    await w.net.fetchOnce(key, { session: 'rth', priority: 'urgent' })
    expect(w.registry.getSnapshot(key).bars.length).toBeGreaterThan(0)
    return w
  }

  it('an extended chart\'s scroll-back (`session: eth`) asks session=eth, whatever opened the key first (PSQH)', async () => {
    const w = await opened()
    await w.net.scrollBack(key, { session: 'eth' })
    const win = w.calls.filter(isWindow)
    expect(win.length).toBe(1)
    expect(sessionOf(win[0])).toBe('eth')
  })

  it('CONTROL a regular-hours chart\'s scroll-back asks session=rth, as before', async () => {
    const w = await opened()
    await w.net.scrollBack(key, { session: 'rth' })
    expect(w.calls.filter(isWindow).map(sessionOf)).toEqual(['rth'])
  })

  it('CONTROL an extended subscriber registered: session=eth with no session named, as before', async () => {
    const w = await opened()
    const stop = w.net.start(key, { session: 'eth' })
    await vi.advanceTimersByTimeAsync(0)
    await w.net.scrollBack(key)
    expect(w.calls.filter(isWindow).map(sessionOf)).toEqual(['eth'])
    stop()
  })
})
