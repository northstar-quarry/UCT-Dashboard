// ⛔⛔ A SHORT ANSWER NEVER DELETES THE HELD ROWS OLDER THAN IT; A SHALLOWER ANSWER NEVER REPLACES A DEEPER D/W/M SERIES
// (2026-11-30, speed rig hl4, COV-tf-net-force-zo, production).
//   H1  STLD 15m held 37,500 rows (the lake back to 2021-02-24). A risen history_rev staged its re-read, the server's
//       to= window answered SHORT (4,127 of 16,237: its first row 2022-08-16 is the server's own start), and the rise
//       ENDED below that short window: every held row older than the server's start, 9,644 rows the LAKE provided,
//       went for good (history oldest = exactly that answer's first bar). A short window says the SERVER holds nothing
//       older; it says nothing about rows it never held. They stay (glued at a proven seam), the new rev adopted.
//   W1  STLD W held 1,567 rows (the deep sealed history), a full answer of 600 rows under another history landed alone
//       (600 for ~55 ms), and the deep history re-joined after. The deep D/W/M history is now fetched WITH the answer
//       (the staged hold, as intraday): never a frame below the held depth.
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { fullBarsFor } from '../../utils/barsBackfill'

const TODAY = '2026-11-24'
const NOW = etUnix(TODAY, 13 * 60) * 1000 + 30_000   // Tue 13:00:30 ET
const K = keyOf({ sym: 'SIM', tf: '15' })
const DAYS = (() => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 23))
  while (out.length < 360) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
})()
const bar = (t, k = 1) => ({ t, o: 50 * k, h: 50.2 * k, l: 49.8 * k, c: 50.1 * k, v: 100 })
const quarters = (d, a, b) => { const o = []; for (let m = a; m < b; m += 15) o.push(bar(etUnix(d, m))); return o }
const ALL = [...DAYS.flatMap((d) => quarters(d, 570, 960)), ...quarters(TODAY, 570, 780)]   // 26 a day: ~9.4k rows
const SERVER = ALL.slice(3000)                       // the server's own start is 3,000 rows later than the held copy's
const N_ANS = 4000
const ans = (bars, x = {}) => ({ bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:15:eth-clock',
  series_rev: 3000, history_rev: 5, history_epoch: 0, adj_basis: null, complete_through: etUnix(TODAY, 765),
  verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified', ...x })
const etDate = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('H1: a short re-read window never deletes the held rows older than it', () => {
  it('the rise ends with every held row (the ones older than the server\'s start too), never a frame below the held depth', async () => {
    const calls = []
    const request = vi.fn((url) => {
      calls.push(url)
      const to = /[?&]to=([^&]+)/.exec(url)
      if (!to) return Promise.resolve(ans(SERVER.slice(-N_ANS), { history_rev: 6 }))   // a risen rev, no claim
      const d = decodeURIComponent(to[1])
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      // SHORT: the server holds nothing older than its own start
      return Promise.resolve(ans(SERVER.filter((b) => etDate(b.t) <= d).slice(-n), { history_rev: 6, complete_through: null }))
    })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(ALL) })   // the held copy, back past the server's start
    const held = registry.getSnapshot(K)
    const seen = []
    registry.subscribe(K, () => { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, h: x.historyRev }) })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request })
    for (let i = 0; i < 6 && registry.getSnapshot(K).historyRev !== 6; i++) {
      net.fetchOnce(K, { full: true })
      await vi.advanceTimersByTimeAsync(50)
    }
    const s = registry.getSnapshot(K)
    expect(calls.some((u) => /[?&]to=/.test(u)), 'a re-read window was asked').toBe(true)
    expect(s.historyRev, 'the rise ended').toBe(6)
    expect(s.bars[0].t, 'the rows older than the server\'s start are still there').toBe(ALL[0].t)
    expect(s.bars.length).toBe(held.bars.length)
    expect(Math.min(...seen.map((x) => x.n)), 'never a frame below the held depth').toBeGreaterThanOrEqual(held.bars.length)
  })
})

describe('R1 (review of #3448): what a COMPLETE window may drop', () => {
  // held: the lake's rows below restFrom (ALL[0..999], LOCAL), then rows the server served (ALL[1000..]). The server now
  // starts at ALL[2000]: it deleted ALL[1000..1999], which it once served.
  async function play(signal, claim = {}, k = 1, viaScroll = false, lake = true) {
    const request = vi.fn((url) => {
      const to = /[?&]to=([^&]+)/.exec(url)
      const srv = ALL.slice(2000).map((b) => bar(b.t, k))
      if (!to) return Promise.resolve(ans(srv.slice(-N_ANS), { history_rev: 6, ...claim }))
      const d = decodeURIComponent(to[1])
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      const upTo = srv.filter((b) => etDate(b.t) <= d)
      return Promise.resolve(ans(upTo.slice(-n), { history_rev: 6, complete_through: null, ...claim,
        ...(signal ? { window_complete: upTo.length < n } : {}) }))
    })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(1000)) })
    // the lake's rows: a LAKE_HIT (applyLocal), or a lake WINDOW joined by scroll-back (network _joinLakeWindow's action),
    // which lowers restFrom but never the served marker (serverFrom)
    if (!lake) { /* every held row was served: no lake rows */ } else if (viaScroll) registry.dispatch(K, { type: ACTION.SCROLL_BACK, key: K, gen: registry.getSnapshot(K).gen, payload: { bars: ALL.slice(0, 1001) } })
    else registry.dispatch(K, { type: ACTION.LAKE_HIT, key: K, payload: { sym: 'SIM', bars: ALL.slice(0, 1001) } })
    const held = registry.getSnapshot(K)
    const seen = []
    registry.subscribe(K, () => { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, h: x.historyRev }) })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request })
    for (let i = 0; i < 6 && registry.getSnapshot(K).historyRev !== 6; i++) {
      net.fetchOnce(K, { full: true })
      await vi.advanceTimersByTimeAsync(50)
    }
    return { held, s: registry.getSnapshot(K), seen }
  }

  it('R1a window_complete: the rows the server once served and deleted go; the lake rows below restFrom stay', async () => {
    const { held, s, seen } = await play(true)
    expect(held.bars[0].t, 'non-vacuous: the lake rows joined below restFrom').toBe(ALL[0].t)
    expect(held.restFrom).toBe(ALL[1000].t)
    expect(s.historyRev).toBe(6)
    expect(s.bars.filter((b) => b.t < ALL[1000].t).length, 'the lake rows').toBe(1000)
    expect(s.bars.some((b) => b.t >= ALL[1000].t && b.t < ALL[2000].t), 'the server-served rows it deleted').toBe(false)
    const before = seen.filter((x) => x.h === 5)
    expect(Math.min(...before.map((x) => x.n)), 'never below the held depth while staged').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('R1c the CLAIMED exhausted path: lands at once; the lake rows below restFrom stay even above changed_from', async () => {
    // the step changed from ALL[500] (inside the lake's span) and deleted ALL[1000..1999]; the copy is in the claim
    const claim = { history_changed_from: ALL[500].t, history_changed_since: 5, history_epoch: 0 }
    const { held, s } = await play(true, claim)
    expect(s.historyRev, 'covered on the first read (exhausted, claimed)').toBe(6)
    expect(s.bars.filter((b) => b.t < ALL[1000].t).length, 'the lake rows below restFrom').toBe(1000)
    expect(s.bars.some((b) => b.t >= ALL[1000].t && b.t < ALL[2000].t), 'the server-served rows it deleted').toBe(false)
    expect(held.restFrom).toBe(ALL[1000].t)
  })

  // ⛔ (review of #3448, F1) a COMPLETE window whose oldest bar is 1% off the held row there, with lake rows below it to
  // keep: never glued (a cliff), staged; the held frame stays whole under the old rev
  it('R1d window_complete, a 1% seam mismatch and lake rows below: staged, never glued', async () => {
    const { held, s } = await play(true, {}, 1.01)
    expect(s.historyRev, 'staged, not ended').toBe(5)
    expect(s.bars.filter((b) => b.t < ALL[2000].t).every((b) => b.c === 50.1), 'no new row glued over the held span').toBe(true)
    expect(s.bars.length).toBe(held.bars.length)
  })

  it('R1h the CLAIMED path: lake rows above the floor and a 1% seam mismatch: staged, never glued', async () => {
    const claim = { history_changed_from: ALL[500].t, history_changed_since: 5, history_epoch: 0 }
    const { held, s } = await play(true, claim, 1.01)
    expect(s.historyRev).toBe(5)
    expect(s.bars.filter((b) => b.t < ALL[2000].t).every((b) => b.c === 50.1)).toBe(true)
    expect(s.bars.length).toBe(held.bars.length)
  })

  it('R1e (review of #3448) lake rows joined by SCROLL-BACK (restFrom lowered) survive a complete window; the served-then-deleted rows go', async () => {
    const { held, s } = await play(true, {}, 1, true)
    expect(held.bars[0].t, 'non-vacuous: the lake window joined').toBe(ALL[0].t)
    expect(held.restFrom, 'restFrom was lowered by the lake join').toBe(ALL[0].t)
    expect(held.serverFrom, 'the served marker was not').toBe(ALL[1000].t)
    expect(s.historyRev).toBe(6)
    expect(s.bars.filter((b) => b.t < ALL[1000].t).length, 'the lake rows').toBe(1000)
    expect(s.bars.some((b) => b.t >= ALL[1000].t && b.t < ALL[2000].t), 'the served-then-deleted rows').toBe(false)
  })

  it('R1f the served marker persists with the copy (absent -> keep everything)', async () => {
    const { encodeMeta, decodeEntry } = await import('./persist')
    const { reduce, initialState } = await import('./reducer')
    const { held } = await play(true, {}, 1, true)
    const meta = encodeMeta(held)
    expect(meta.serverFrom).toBe(ALL[1000].t)
    const ctx = { nowMs: Date.now() }
    const r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, key: K, payload: decodeEntry(K, { bars: held.bars.map((b) => ({ ...b })), meta }) }, ctx)
    expect(r.serverFrom).toBe(ALL[1000].t)
    const { serverFrom: _sf, ...old } = meta
    const r0 = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, key: K, payload: decodeEntry(K, { bars: held.bars.map((b) => ({ ...b })), meta: old }) }, ctx)
    expect(r0.serverFrom, 'an older copy names none: nothing is marked served').toBe(null)
  })

  // (follow-up of #3448, F1) a COMPLETE window that keeps nothing (every held row older than it was served: no lake row)
  // glues nothing, so even an unproven seam (1% off) ends the rise: the served-then-deleted rows go, the server's land
  it('R1i window_complete, nothing kept, a 1% seam mismatch: the END lands, the server-served rows older than the window go', async () => {
    const { held, s } = await play(true, {}, 1.01, false, false)
    expect(held.bars[0].t, 'non-vacuous: no lake rows, every held row served').toBe(ALL[1000].t)
    expect(held.serverFrom).toBe(ALL[1000].t)
    expect(s.historyRev, 'ended, not staged').toBe(6)
    expect(s.bars[0].t, 'the served-then-deleted rows are gone').toBe(ALL[2000].t)
    expect(s.bars.every((b) => b.c === 50.1 * 1.01), 'only the server rows').toBe(true)
  })

  it('R1b without the signal (an older server): nothing older is dropped', async () => {
    const { held, s } = await play(false)
    expect(s.historyRev).toBe(6)
    expect(s.bars.map((b) => b.t)).toEqual(held.bars.map((b) => b.t))
  })
})

// ── W1: D/W/M ───────────────────────────────────────────────────────────────────────────────────────────────────────

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
function weekdays(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out.reverse()
}
const dbar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })

describe('W1: a shallower answer of another history never replaces a deeper held D/W/M series', () => {
  beforeEach(() => { vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
  afterEach(() => { localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

  it('the deep sealed history lands WITH the answer: no frame of the answer alone', async () => {
    let rev = 5
    const calls = []
    const request = vi.fn(async (url) => {
      calls.push(url)
      if (url.startsWith('/api/bars-history/')) {
        return { ticker: 'SIM', tf: 'D', sealed: true, last_sealed: '2026-11-09', bars: weekdays(3000, '2026-11-09').map((t) => dbar(t)) }
      }
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      return { ticker: 'SIM', tf: 'D', bars: weekdays(Math.min(n, 3001), '2026-11-10').map((t) => dbar(t)), contract: 1,
        grid: 'plain', cache_key: 'b1:SIM:D:plain', history_rev: rev, history_epoch: 400000000, adj_basis: null }
    })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const key = keyOf({ sym: 'SIM', tf: 'D' })
    registry.acquire(key)
    const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
    net.fetchOnce(key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(50)
    const held = registry.getSnapshot(key)
    expect(held.bars.length, 'non-vacuous: the deep history joined').toBeGreaterThanOrEqual(3000)
    const seen = []
    registry.subscribe(key, () => { const x = registry.getSnapshot(key); seen.push({ n: x.bars.length, h: x.historyRev }) })
    rev = 6                                                   // the server's history moved on
    net.fetchOnce(key, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(key)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length).toBe(held.bars.length)
    const under6 = seen.filter((x) => x.h === 6)
    expect(under6.length).toBeGreaterThan(0)
    expect(Math.min(...under6.map((x) => x.n)), 'never the shallow answer alone').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('W2 (the 5% rescale of the rig): a held copy on another price basis is replaced by the answer AND its deep history at once', async () => {
    const request = vi.fn(async (url) => {
      if (url.startsWith('/api/bars-history/')) {
        return { ticker: 'SIM', tf: 'D', sealed: true, last_sealed: '2026-11-09', bars: weekdays(3000, '2026-11-09').map((t) => dbar(t)) }
      }
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      return { ticker: 'SIM', tf: 'D', bars: weekdays(Math.min(n, 3001), '2026-11-10').map((t) => dbar(t)), contract: 1,
        grid: 'plain', cache_key: 'b1:SIM:D:plain', history_rev: 5, history_epoch: 400000000, adj_basis: 's1:abcdefabcdef' }
    })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const key = keyOf({ sym: 'SIM', tf: 'D' })
    registry.acquire(key)
    // a device copy written before a re-adjustment: every price 5% lower, unstamped
    registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { bars: weekdays(3000, '2026-11-09').map((t) => dbar(t, 95)) } })
    const held = registry.getSnapshot(key)
    expect(held.bars.length).toBe(3000)
    const seen = []
    registry.subscribe(key, () => { const x = registry.getSnapshot(key); seen.push({ n: x.bars.length, rest: x.restSeen, c0: x.bars[0]?.c }) })
    const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
    net.fetchOnce(key, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(key)
    expect(s.restSeen).toBe(true)
    expect(s.bars[0].c, 'the present basis, never the 5% copy glued').toBe(100)
    expect(s.bars.length).toBeGreaterThanOrEqual(3000)
    const answered = seen.filter((x) => x.rest)
    expect(Math.min(...answered.map((x) => x.n)), 'never the shallow answer alone').toBeGreaterThanOrEqual(3000)
  })

  it('W3 (review of #3448, 3): a WEEKLY key: the date-labelled deep rows meet the answer at its oldest week (the seam rule)', async () => {
    const fridays = (n, last) => {
      const out = []
      const d = new Date(`${last}T00:00:00Z`)
      while (out.length < n) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 7) }
      return out.reverse()
    }
    let rev = 5
    let k = 1
    const request = vi.fn(async (url) => {
      if (url.startsWith('/api/bars-history/')) {
        return { ticker: 'SIM', tf: 'W', sealed: true, last_sealed: '2026-11-06', bars: fridays(1200, '2026-11-06').map((t) => dbar(t, 100 * k)) }
      }
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      return { ticker: 'SIM', tf: 'W', bars: fridays(Math.min(n, 1201), '2026-11-13').map((t) => dbar(t, 100)), contract: 1,
        grid: 'plain', cache_key: 'b1:SIM:W:plain', history_rev: rev, history_epoch: 400000000, adj_basis: null }
    })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const key = keyOf({ sym: 'SIM', tf: 'W' })
    registry.acquire(key)
    const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
    net.fetchOnce(key, { depth: fullBarsFor('W') })
    await vi.advanceTimersByTimeAsync(50)
    const held = registry.getSnapshot(key)
    expect(held.bars.length, 'non-vacuous: the weekly deep history joined').toBeGreaterThanOrEqual(1200)
    const seen = []
    registry.subscribe(key, () => { const x = registry.getSnapshot(key); seen.push({ n: x.bars.length, h: x.historyRev }) })
    rev = 6
    net.fetchOnce(key, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(registry.getSnapshot(key).historyRev).toBe(6)
    expect(registry.getSnapshot(key).bars.length).toBe(held.bars.length)
    expect(Math.min(...seen.filter((x) => x.h === 6).map((x) => x.n))).toBeGreaterThanOrEqual(held.bars.length)
    // CONTROL (the seam rule, as intraday): deep rows on another basis (x2) are refused at the join, never glued
    rev = 7
    k = 2
    net.fetchOnce(key, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(registry.getSnapshot(key).bars.every((b) => b.c === 100), 'never a x2 row glued').toBe(true)
  })
})

