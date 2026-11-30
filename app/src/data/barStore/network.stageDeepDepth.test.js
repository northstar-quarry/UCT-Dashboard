// ⛔⛔ A CORRECTED HISTORY LANDS AS DEEP AS THE ENTRY HELD (2026-11-29, speed rig run 46252538603, COV-zo-m1-arrows).
// Production, the 15m chart of a zoomed-out m1 board, after a server-side history_rev bump on many 15m series (~07:38 UTC):
// DAR 23,292 rows -> 10,976, WTM 24,932 -> 8,298, TJX 19,959 -> 10,950, the newest bar and the view unchanged. A full
// answer under the risen history_rev resets the entry (the old rows may be the ones the correction rewrote), and #3170's
// hold fetched the new identity's deeper rows from the server's window at its DEFAULT size (HISTORY_WINDOW_BARS, 2,000
// rows) while the entry held 14-18k rows older than the answer: the chart kept the answer plus 2,000 rows.
//   D1  the staged server window asks as deep as the entry held: after landing, depth = held, no frame under the new rev
//       below that, never the lake; D1b a SHALLOWER server and no claim: staged on the held frame, retried after the
//       backoff, then ENDS with exactly the server's rows (2026-11-30, review of #3438 N1 / B1);
//   D2  a window that misses STAGE_DEEP_MAX_MS keeps the held frame (historyStaging) and lands the full depth when it
//       arrives: never the shallow answer alone;
//   D3  a window that never answers: past STAGE_DEEP_HOLD_MS the answer lands ON the held frame, the rise staged under the
//       old history_rev (2026-11-30: never the answer alone); the next full read stages the re-read again and lands it;
//   D4  a window refused at the seam: the same staged hold, then the next full read lands the whole depth.
// ⛔ RED ON MASTER (176cb99a95): D1 lands answer + 2,000 rows; D2 lands the answer alone at STAGE_DEEP_MAX_MS. Synthetic prices.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, STAGE_DEEP_MAX_MS, STAGE_DEEP_HOLD_MS } from './network'
import { RISE_RETRY_POLLS } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TODAY = '2026-11-24'
const NOW = etUnix(TODAY, 13 * 60) * 1000 + 30_000   // Tue 13:00:30 ET
const K = keyOf({ sym: 'SIM', tf: '1' })
// 64 weekdays before TODAY, 390 regular-session minutes each: ~25k rows of 1m
const DAYS = (() => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 23))
  while (out.length < 64) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
})()
const bar = (t, k = 1) => ({ t, o: 50 * k, h: 50.2 * k, l: 49.8 * k, c: 50.1 * k, v: 100 })
const mins = (d, a, b, k = 1) => { const o = []; for (let m = a; m < b; m++) o.push(bar(etUnix(d, m), k)); return o }
const ALL = [...DAYS.flatMap((d) => mins(d, 570, 960)), ...mins(TODAY, 570, 780)]
const answerRows = () => ALL.slice(-9000)                  // the full answer: 9,000 rows under the new rev
const ans = (bars, x = {}) => ({ bars, contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:SIM:1:session',
  series_rev: 3000, history_rev: 5, adj_basis: 'A', complete_through: etUnix(TODAY, 780),
  verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified', ...x })
const etDate = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)

/** The server: under history_rev 6 it holds its newest `serverDepth` rows; a window (`to=` date, `bars=`) answers the
 *  newest `bars` of them up to and including that ET date. `delayMs`: how long a window takes (Infinity: never). */
function server({ serverDepth, delayMs = 0, calls }) {
  const rows = ALL.slice(-serverDepth)
  return vi.fn((url) => {
    calls.push(url)
    const to = /[?&]to=([^&]+)/.exec(url)
    if (!to) return Promise.resolve(ans(answerRows(), { history_rev: 6 }))
    const d = decodeURIComponent(to[1])
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    const upTo = rows.filter((b) => etDate(b.t) <= d)
    const body = ans(upTo.slice(-n), { history_rev: 6, complete_through: null })
    if (delayMs === Infinity) return new Promise(() => {})
    return new Promise((resolve) => setTimeout(() => resolve(body), delayMs))
  })
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** A registry holding the deep entry (every row of ALL, history_rev 5: the device / lake copy a zoomed-out chart held). */
function rig(request) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  registry.acquire(K)
  registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(ALL) })
  const held = registry.getSnapshot(K)
  const seen = []
  registry.subscribe(K, () => { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, h: x.historyRev }) })
  const olderBars = vi.fn(async () => ({ bars: ALL }))
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request, history: { olderBars } })
  return { registry, net, held, seen, olderBars }
}
/** The rows the server holds under the new rev, as the entry must show them (time and close, newest last). */
const serverTail = (serverDepth) => ALL.slice(-serverDepth)

describe('a corrected history (history_rev rose) lands as deep as the entry held', () => {
  it('D1 (the server holds every row): depth = held, never a shallow frame, never the lake', async () => {
    const calls = []
    const { registry, net, held, seen, olderBars } = rig(server({ serverDepth: 30_000, calls }))
    expect(held.bars.length).toBeGreaterThanOrEqual(19_000)   // non-vacuous: a ~20k-row entry (the store's 1m depth cap)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length, 'as deep as held').toBe(held.bars.length)
    const under6 = seen.filter((x) => x.h === 6)
    expect(under6.length).toBeGreaterThan(0)
    expect(Math.min(...under6.map((x) => x.n)), 'no new-rev frame below the held depth').toBeGreaterThanOrEqual(held.bars.length)
    expect(s.bars.map((b) => b.t)).toEqual(held.bars.map((b) => b.t))
    expect(olderBars).not.toHaveBeenCalled()
    // one staged window, asked as deep as the entry held older than the answer
    const win = calls.filter((u) => /[?&]to=/.test(u))
    expect(win.length).toBe(1)
    expect(Number(/[?&]bars=(\d+)/.exec(win[0])[1])).toBeGreaterThanOrEqual(held.bars.length - answerRows().length)
  })

  // ⛔⛔ (2026-11-30, review of #3438 N1 + B1) a SHALLOWER server (15,000 rows, held ~25k) and NO claim: the rows beyond its
  // window are never kept as the new history (a delete at the head must not survive). The rise is STAGED on the held
  // frame (old rev, nothing vanishes), retried after the backoff, and ENDS after the last retry: the server-proven span
  // lands (the one accepted shrink, of rows the server does not hold)
  it("D1b (the server holds 15,000): staged on the held frame, retried, then ENDS with exactly the server's rows", async () => {
    const calls = []
    const { registry, net, held, seen } = rig(server({ serverDepth: 15_000, calls }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(registry.getSnapshot(K).historyRev, 'staged').toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
    for (let i = 0; i < RISE_RETRY_POLLS.length; i++) {
      expect(registry.getSnapshot(K).historyRev).toBe(5)
      net.fetchOnce(K, { full: true })
      await vi.advanceTimersByTimeAsync(50)
    }
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'ended: the new history adopted').toBe(6)
    expect(s.bars.map((b) => b.t)).toEqual(serverTail(15_000).map((b) => b.t))
    const before = seen.filter((x) => x.h === 5)
    expect(Math.min(...before.map((x) => x.n)), 'never below the held depth before the end').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('D2: a window slower than STAGE_DEEP_MAX_MS keeps the held frame (historyStaging) and lands the full depth', async () => {
    const calls = []
    const slow = STAGE_DEEP_MAX_MS + 1200
    const { registry, net, held, seen } = rig(server({ serverDepth: 30_000, delayMs: slow, calls }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_MAX_MS + 100)
    expect(registry.getSnapshot(K).historyRev, 'held past the first cap: the old frame stays').toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
    expect(net.historyStaging(K), 'the honest loading state').toBe(true)
    await vi.advanceTimersByTimeAsync(slow)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length).toBe(held.bars.length)
    expect(net.historyStaging(K)).toBe(false)
    const under6 = seen.filter((x) => x.h === 6)
    expect(Math.min(...under6.map((x) => x.n)), 'never the shallow answer alone').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('D3: a window that never answers: the answer lands ON the held frame after STAGE_DEEP_HOLD_MS (staged), the next full read lands the depth', async () => {
    const calls = []
    let windows = 0
    const fast = server({ serverDepth: 30_000, calls: [] })
    const request = vi.fn((url, o) => {
      if (/[?&]to=/.test(url)) {
        windows += 1
        calls.push(url)
        if (windows === 1) return new Promise(() => {})   // the staged window hangs
      }
      return fast(url, o)
    })
    const { registry, net, olderBars, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_HOLD_MS - 200)
    expect(registry.getSnapshot(K).historyRev, 'still held, inside the bound').toBe(5)
    await vi.advanceTimersByTimeAsync(400)
    // ⛔⛔ (2026-11-30) past the bound the answer lands ON the held frame: the rise is staged (old history_rev), never a
    // shrink to the answer alone
    const mid = registry.getSnapshot(K)
    expect(mid.historyRev, 'past the bound: the rise staged, never re-read').toBe(5)
    expect(mid.bars.length, 'the held depth stays on screen').toBe(held.bars.length)
    expect(Math.min(...seen.map((x) => x.n)), 'no frame below the held depth').toBeGreaterThanOrEqual(held.bars.length)
    // the next full read (a poll's delta names the risen rev) stages the re-read again, and this time it lands
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(200)
    const s = registry.getSnapshot(K)
    expect(windows, 'the held depth asked again').toBeGreaterThanOrEqual(2)
    expect(Number(/[?&]bars=(\d+)/.exec(calls[1])[1])).toBeGreaterThanOrEqual(10_000)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length, 'as deep as held').toBe(held.bars.length)
    expect(Math.min(...seen.map((x) => x.n)), 'no frame below the held depth, ever').toBeGreaterThanOrEqual(held.bars.length)
    expect(olderBars, 'a corrected history is never deepened from the lake').not.toHaveBeenCalled()
  })
  it('D4 (review): a staged window REFUSED at the seam (served at another basis) stages the rise on the held frame, then the next full read lands the whole depth', async () => {
    let windows = 0
    const rows = ALL
    const request = vi.fn((url) => {
      const to = /[?&]to=([^&]+)/.exec(url)
      if (!to) return Promise.resolve(ans(answerRows(), { history_rev: 6 }))
      windows += 1
      const d = decodeURIComponent(to[1])
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      const upTo = rows.filter((b) => etDate(b.t) <= d).slice(-n)
      // the first window is on another price basis (every row x2): the seam check refuses it whole
      const body = windows === 1 ? upTo.map((b) => ({ ...b, o: b.o * 2, h: b.h * 2, l: b.l * 2, c: b.c * 2 })) : upTo
      return Promise.resolve(ans(body, { history_rev: 6, complete_through: null }))
    })
    const { registry, net, olderBars, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(100)
    // ⛔⛔ (2026-11-30) the refused window leaves the rise staged on the held frame (never the answer alone) ...
    expect(registry.getSnapshot(K).historyRev).toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
    // ... and the next full read stages the re-read again: this window joins
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(100)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(windows, 'the refused window is asked again').toBeGreaterThanOrEqual(2)
    expect(s.bars.length, 'as deep as held').toBe(held.bars.length)
    expect(Math.min(...seen.map((x) => x.n)), 'no frame below the held depth, ever').toBeGreaterThanOrEqual(held.bars.length)
    expect(s.bars.every((b) => b.c === 50.1), "the server's rows, never the refused basis").toBe(true)
    expect(olderBars).not.toHaveBeenCalled()
  })
})
