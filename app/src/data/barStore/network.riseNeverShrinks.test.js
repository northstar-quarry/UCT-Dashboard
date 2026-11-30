// ⛔⛔ A RISEN HISTORY NEVER VISIBLY SHRINKS A SHOWN CHART (2026-11-30). Production: XPO 60m 34,955 rows -> 8,271, ALX 1m
// 26,581 -> 13,326, ~3 s after a press. The server filled a hole years back (XPO 60m goes back to 2006, the hole was at
// 2021-02-02): history_rev rose with a DEEP history_changed_from, every holder took the reset path and re-read only the
// server's window, and the deeper rows it held vanished from the chart.
//   A  ADDITIVE (`history_change_kind: "additive"`, #3435), the claim speaking for this copy (history_changed_since <= H <
//      history_rev, same epoch): the answer MERGES into the held rows (no held row lost), the new history_rev is adopted,
//      nothing is staged or re-read; a delta merges too (no forced full read).
//   A2 a copy TWO STEPS BEHIND (since > H: it may have missed a rewrite) never merges: the rewrite rule (re-read) holds.
//   A3 an OLD server (no history_change_kind): the rewrite rule, as before.
//   B  REWRITE with a deep history_changed_from: the held rows older than it are KEPT (unchanged by definition), the rows
//      from it on are REPLACED by the server's window, which asks only from the floor on; never a frame below the held depth.
//   C  REWRITE with history_changed_from null (unknown): STAGED — the held frame stays under the OLD history_rev until a
//      re-read covers the held span, then the whole depth lands under the new one.
//   D  #3170 still holds: rows that may have changed are never glued across a 0.99 re-basing at the seam.
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TODAY = '2026-11-24'
const NOW = etUnix(TODAY, 13 * 60) * 1000 + 30_000   // Tue 13:00:30 ET
const K = keyOf({ sym: 'SIM', tf: '1' })
const DAYS = (() => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 23))
  while (out.length < 40) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
})()
const bar = (t, k = 1) => ({ t, o: 50 * k, h: 50.2 * k, l: 49.8 * k, c: 50.1 * k, v: 100 })
const mins = (d, a, b, k = 1) => { const o = []; for (let m = a; m < b; m++) o.push(bar(etUnix(d, m), k)); return o }
const ALL = [...DAYS.flatMap((d) => mins(d, 570, 960)), ...mins(TODAY, 570, 780)]     // ~15.8k rows of 1m
const N_ANS = 4000
const ans = (bars, x = {}) => ({ bars, contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:SIM:1:session',
  series_rev: 3000, history_rev: 5, history_epoch: 1, adj_basis: 'A', complete_through: etUnix(TODAY, 780),
  verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified', ...x })
const etDate = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)
const HCF = ALL[6000].t                                  // the deep change: ~9.8k rows below the newest, ~5.8k below the answer
const rewritten = (from) => ALL.map((b) => (b.t >= from ? bar(b.t, 1.01) : b))   // the server's rows after a rewrite from `from`

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** The server under history_rev 6: `rows`; a full answer is its newest N_ANS rows (+ `meta`); a window (`to=` date,
 *  `bars=`) answers the newest `bars` of them up to that ET date. `windowAt(i)` may override the i-th window's body. */
function server({ rows, meta = {}, calls, windowAt = null }) {
  let w = 0
  return vi.fn((url) => {
    calls.push(url)
    const to = /[?&]to=([^&]+)/.exec(url)
    if (!to) return Promise.resolve(ans(rows.slice(-N_ANS), { history_rev: 6, ...meta }))
    w += 1
    const d = decodeURIComponent(to[1])
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    const body = ans(rows.filter((b) => etDate(b.t) <= d).slice(-n), { history_rev: 6, complete_through: null, ...meta })
    return Promise.resolve(windowAt?.(w, body, n) ?? body)
  })
}

/** A registry holding the deep entry (every row of ALL, history_rev 5, epoch 1), the network, and every frame's size. */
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
const windows = (calls) => calls.filter((u) => /[?&]to=/.test(u))
const minSeen = (seen) => Math.min(...seen.map((x) => x.n))

describe('A: an additive history step merges', () => {
  // the server filled holes: a DEEP key (below the answer: history_changed_from, the first new key) and one inside the
  // answer's window. A key on a 1m grid cannot be invented between two held ones, so each hole is a key the copy lacks.
  const deepHoleT = ALL[3000].t
  const holeT = ALL[ALL.length - 1000].t
  const additive = { history_change_kind: 'additive', history_changed_from: deepHoleT, history_changed_since: 5, history_epoch: 1 }
  const holed = () => ALL.filter((b) => b.t !== holeT && b.t !== deepHoleT)

  it('A: merged, no held row lost, the new history_rev adopted, nothing staged', async () => {
    const calls = []
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(holed()) })
    const held = registry.getSnapshot(K)
    const seen = []
    registry.subscribe(K, () => seen.push(registry.getSnapshot(K).bars.length))
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request: server({ rows: ALL, meta: additive, calls }) })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.historyEpoch).toBe(1)
    expect(s.bars.length, "every held row plus the filled key the answer carries").toBe(held.bars.length + 1)
    const ts = new Set(s.bars.map((b) => b.t))
    expect(held.bars.every((b) => ts.has(b.t)), 'no held row lost').toBe(true)
    expect(ts.has(holeT), 'the filled key merged in').toBe(true)
    expect(ts.has(deepHoleT), 'the deep filled key is not in this answer: it comes with a later re-read').toBe(false)
    expect(windows(calls), 'an additive step is never staged / re-read').toEqual([])
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(held.bars.length)
  })

  it('A (reducer): an additive delta merges and adopts the rev (no forced full read)', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(holed()) }, ctx)
    const tail = ALL.slice(-30)
    const s1 = reduce(s0, { type: ACTION.REST_DELTA, key: K, payload: { ...ans(tail, { history_rev: 6, ...additive }), since: tail[0].t } }, ctx)
    expect(s1.needsFull).toBe(false)
    expect(s1.historyRev).toBe(6)
    expect(s1.bars.length).toBe(s0.bars.length)
  })

  it('A2: a copy TWO STEPS BEHIND (since > H: it may have missed a rewrite) never merges', async () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const behind = { ...additive, history_changed_since: 6 }   // the newest step started at 6; the copy is at 5
    const a1 = ans(ALL.slice(-N_ANS), { history_rev: 7, ...behind })
    const s1 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: a1 }, ctx)
    expect(s1.bars.length, 'the pure reducer replaces: no merge').toBe(N_ANS)
    // through the network: the rewrite rule (a staged re-read), never a merge without one
    const calls = []
    const req = server({ rows: ALL, meta: { ...behind }, calls })
    const request = vi.fn((url) => req(url).then((j) => ({ ...j, history_rev: 7 })))
    const { registry, net, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length, 'a re-read was staged').toBe(1)
    expect(registry.getSnapshot(K).historyRev).toBe(7)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
    expect(minSeen(seen)).toBeGreaterThanOrEqual(held.bars.length)
  })

  it('A2 (reducer): the delta of a copy two steps behind asks the full read', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const tail = ALL.slice(-30)
    const s1 = reduce(s0, { type: ACTION.REST_DELTA, key: K, payload: { ...ans(tail, { history_rev: 7, ...additive, history_changed_since: 6 }), since: tail[0].t } }, ctx)
    expect(s1.needsFull).toBe(true)
    expect(s1.historyRev).toBe(5)
  })

  it('A3: an OLD server (no history_change_kind) takes the rewrite rule', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const { history_change_kind: _k, ...old } = additive
    const tail = ALL.slice(-30)
    const s1 = reduce(s0, { type: ACTION.REST_DELTA, key: K, payload: { ...ans(tail, { history_rev: 6, ...old }), since: tail[0].t } }, ctx)
    expect(s1.needsFull).toBe(true)
    const s2 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS), { history_rev: 6, ...old, history_change_kind: 'rewrite' }) }, ctx)
    expect(s2.bars.length, 'any kind other than "additive" is a rewrite').toBe(N_ANS)
  })
})

function registryFree() {
  return initialState(K, { nowMs: NOW })
}

describe('B: a rewrite with a deep history_changed_from keeps what it did not change', () => {
  it('B: rows older than changed_from kept, rows from it replaced, the window asked only from it, never a shrink', async () => {
    const calls = []
    const rows = rewritten(HCF)
    const meta = { history_changed_from: HCF, history_changed_since: 5, history_epoch: 1 }
    const { registry, net, held, seen, olderBars } = rig(server({ rows, meta, calls }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars.map((b) => b.t), 'every held row, in order').toEqual(held.bars.map((b) => b.t))
    expect(s.bars.filter((b) => b.t < HCF).every((b) => b.c === 50.1), 'older than changed_from: the held rows').toBe(true)
    expect(s.bars.filter((b) => b.t >= HCF).every((b) => b.c === 50.1 * 1.01), 'from changed_from: the server\'s new rows').toBe(true)
    expect(minSeen(seen), 'never a frame below the held depth').toBeGreaterThanOrEqual(held.bars.length)
    const win = windows(calls)
    expect(win.length).toBe(1)
    const asked = Number(/[?&]bars=(\d+)/.exec(win[0])[1])
    const olderThanAnswer = held.bars.length - N_ANS
    expect(asked, 'only from changed_from on (padded), not the whole held depth').toBeLessThan(olderThanAnswer)
    expect(asked).toBeGreaterThanOrEqual(held.bars.filter((b) => b.t >= HCF).length - N_ANS)
    expect(olderBars).not.toHaveBeenCalled()
  })
})

describe('C: a rewrite whose changed_from is unknown is staged until the re-read covers the held span', () => {
  it('C: a short (filling) window holds the frame under the old rev; a covering one lands the whole depth', async () => {
    const calls = []
    const rows = rewritten(-Infinity)                     // everything may have changed (a null pair)
    const request = server({ rows, calls, meta: { history_changed_from: null },
      windowAt: (i, body) => (i === 1 ? { ...body, bars: body.bars.slice(-1500), filling: true } : null) })
    const { registry, net, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const mid = registry.getSnapshot(K)
    expect(mid.historyRev, 'staged: the old history_rev').toBe(5)
    expect(mid.bars.length, 'the held depth stays on screen').toBe(held.bars.length)
    // the next poll: a delta naming the risen rev asks the full read; it stages the re-read again
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(windows(calls).length).toBe(2)
    expect(s.historyRev).toBe(6)
    expect(s.bars.map((b) => b.t)).toEqual(held.bars.map((b) => b.t))
    expect(s.bars.every((b) => b.c === 50.1 * 1.01), 'the whole depth re-read: the new rows only').toBe(true)
    expect(minSeen(seen), 'never a frame below the held depth').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('C (reducer): with nothing re-read, the network\'s full answer lands on the held frame, the rise staged', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const a1 = ans(rewritten(-Infinity).slice(-N_ANS), { history_rev: 6, history_epoch: 1 })
    a1.bars = a1.bars.map((b) => ({ ...b, c: b.c / 1.01 * 1.001 }))   // within BASIS_EPS of the held row at the seam
    const s1 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: a1, neverShrink: true }, ctx)
    expect(s1.historyRev).toBe(5)
    expect(s1.bars.length).toBe(s0.bars.length)
    expect(s1.bars[s1.bars.length - 1].c).toBeCloseTo(50.1 * 1.001, 9)   // the answer's rows on top
    expect(s1.bars[0]).toBe(s0.bars[0])                                  // the held rows below it
  })
})

describe('D: #3170 still holds — a 0.99 re-basing at the seam is never glued', () => {
  it('D: rows that may have changed, 1% off at the seam: the held frame stays whole, nothing glued', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const a1 = ans(ALL.slice(-N_ANS).map((b) => bar(b.t, 0.99)), { history_rev: 6 })
    const s1 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: a1, neverShrink: true }, ctx)
    expect(s1, 'the held frame, untouched').toBe(s0)
    // CONTROL: the same answer at the held basis lands on the held frame (staged)
    const s2 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS), { history_rev: 6 }), neverShrink: true }, ctx)
    expect(s2).not.toBe(s0)
    expect(s2.bars.length).toBe(s0.bars.length)
  })
})
