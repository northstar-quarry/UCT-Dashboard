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
import { createNetwork, STAGE_DEEP_MAX_BARS, STAGE_DEEP_HOLD_MS, RISE_PAGE_MAX } from './network'
import { reduce, initialState, RISE_RETRY_POLLS, riseClaim, isSealedRow } from './reducer'
import { encodeMeta, decodeEntry } from './persist'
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
/** `signal` (default on): a window holding fewer rows than asked says it is the series' start (`window_complete`, the
 *  server's bars_fetch rule for a FINAL fill); off: the field is absent (an older server). */
function server({ rows, meta = {}, calls, windowAt = null, answerOf = (r) => r.slice(-N_ANS), signal = true }) {
  let w = 0
  return vi.fn((url) => {
    calls.push(url)
    const to = /[?&]to=([^&]+)/.exec(url)
    const since = /[?&]since=(\d+)/.exec(url)
    if (since) return Promise.resolve(ans(rows.filter((b) => b.t > Number(since[1])), { history_rev: 6, ...meta }))
    if (!to) return Promise.resolve(ans(answerOf(rows), { history_rev: 6, ...meta }))
    w += 1
    const d = decodeURIComponent(to[1])
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    const upTo = rows.filter((b) => etDate(b.t) <= d)
    const body = ans(upTo.slice(-n), { history_rev: 6, complete_through: null, ...meta,
      ...(signal ? { window_complete: upTo.length < n } : {}) })
    return Promise.resolve(windowAt?.(w, body, n) ?? body)
  })
}

/** A registry holding the deep entry (every row of ALL, history_rev 5, epoch 1), the network, and every frame's size. */
function rig(request, { stageDeepMaxBars } = {}) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  registry.acquire(K)
  registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(ALL) })
  const held = registry.getSnapshot(K)
  const seen = []
  registry.subscribe(K, () => { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, h: x.historyRev }) })
  const olderBars = vi.fn(async () => ({ bars: ALL }))
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request, history: { olderBars },
    ...(stageDeepMaxBars ? { stageDeepMaxBars } : {}) })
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
  it("D + B2: 1% off at the seam: the held rows stay whole, nothing glued, but the answer's NEWEST bar is shown", () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    const newest = bar(etUnix(TODAY, 780), 0.99)                         // one minute newer than anything held
    const a1 = ans([...ALL.slice(-N_ANS).map((b) => bar(b.t, 0.99)), newest], { history_rev: 6, complete_through: null })
    const s1 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: a1, neverShrink: true }, ctx)
    expect(s1.historyRev, 'staged').toBe(5)
    expect(s1.bars.slice(0, s0.bars.length).every((b, i) => b === s0.bars[i]), 'every held row, untouched (no 0.99 glue)').toBe(true)
    expect(s1.bars.length).toBe(s0.bars.length + 1)
    expect(s1.bars[s1.bars.length - 1].t, "the answer's newest bar is shown: the tail never freezes").toBe(newest.t)
    // CONTROL: the same answer at the held basis glues the held rows below it (staged)
    const s2 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS), { history_rev: 6 }), neverShrink: true }, ctx)
    expect(s2.bars.length).toBe(s0.bars.length)
    expect(s2.bars[s2.bars.length - 1]).not.toBe(s0.bars[s0.bars.length - 1])   // the answer's rows on top
  })
})

describe('B1 / E1: a rise that can never be covered backs off, and ENDS only on windows that answered', () => {
  const ctx = { nowMs: NOW }
  const held0 = () => reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
  const full = () => ans(ALL.slice(-N_ANS), { history_rev: 6 })
  const delta = () => ({ ...ans(ALL.slice(-5), { history_rev: 6 }), since: ALL[ALL.length - 6].t })
  // a window that ANSWERED and joins (it holds the answer's oldest bar), but is still filling: it covers 1,000 rows only
  const filling = () => ({ json: ans(ALL.slice(-N_ANS - 1000), { history_rev: 6, complete_through: null, filling: true }), asked: 12_000 })
  const read = (s, deeper) => reduce(s, { type: ACTION.REST_FULL, key: K, payload: full(), neverShrink: true, ...(deeper ? { deeper } : {}) }, ctx)

  it('E1: a joined-but-uncovered window, read after the 1, 4, 16 poll waits (deltas merge meanwhile): the 4th such read ENDS', () => {
    let s = held0()
    const depth = s.bars.length
    let fulls = 0
    let deltas = 0
    for (let poll = 0; poll < 60 && s.historyRev !== 6; poll++) {
      if (poll === 0 || s.needsFull) { fulls++; s = read(s, filling()) }
      else { deltas++; s = reduce(s, { type: ACTION.REST_DELTA, key: K, payload: delta() }, ctx) }
      if (s.historyRev === 5) expect(s.bars.length, 'never below the held depth while staged').toBe(depth)
    }
    expect(fulls, 'RISE_RETRY_POLLS.length + 1 answered reads').toBe(RISE_RETRY_POLLS.length + 1)
    expect(deltas).toBe(1 + 4 + 16 + RISE_RETRY_POLLS.length)
    expect(s.historyRev, 'ended: defined, the new history').toBe(6)
    expect(s.stagedRise).toBe(null)
    // (2026-11-30, hl4) an END keeps every held row older than its window at a proven seam (was: dropped below a filling one)
    expect(s.bars.length, 'the answer, its window, and every held row older than it').toBe(depth)
  })

  it('E1: windows that FAILED never end the rise: after 8 reads the held frame is whole and still staged', () => {
    let s = held0()
    const depth = s.bars.length
    const skips = []
    for (let i = 0; i < 8; i++) { s = read(s, null); skips.push(s.stagedRise.skip) }
    expect(s.historyRev).toBe(5)
    expect(s.bars.length).toBe(depth)
    expect(s.stagedRise.tries, 'no failed window counts toward the end').toBe(0)
    expect(skips, 'the backoff still bounds the asks').toEqual([1, 4, 16, 16, 16, 16, 16, 16])
  })

  it('E1: a CLAIMED rise never ends uncovered: answered windows short of the floor leave it staged', () => {
    let s = held0()
    const claim = { history_changed_from: ALL[2000].t, history_changed_since: 5, history_epoch: 1 }
    for (let i = 0; i < 8; i++) {
      s = reduce(s, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS), { history_rev: 6, ...claim }), neverShrink: true,
        deeper: filling() }, ctx)
    }
    expect(s.historyRev).toBe(5)
    expect(s.bars.length).toBe(held0().bars.length)
  })

  it('B1 (network): polls against a window that is always filling ask at most 4 full reads, then the rise ends', async () => {
    const calls = []
    const request = server({ rows: ALL, calls, windowAt: (i, body) => ({ ...body, bars: body.bars.slice(-1500), filling: true }) })
    const { registry, net, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    for (let i = 0; i < 40 && registry.getSnapshot(K).historyRev !== 6; i++) {
      net.fetchOnce(K)
      await vi.advanceTimersByTimeAsync(50)
    }
    const fullReads = calls.filter((u) => !/[?&](since|to)=/.test(u))
    expect(fullReads.length, 'never re-asked forever').toBeLessThanOrEqual(RISE_RETRY_POLLS.length + 1)
    expect(registry.getSnapshot(K).historyRev, 'ended, defined').toBe(6)
    const staged = seen.filter((x) => x.h === 5)
    expect(Math.min(...staged.map((x) => x.n)), 'no shrink while staged').toBeGreaterThanOrEqual(held.bars.length)
  })

  it('E1 (network): windows that always FAIL keep the held frame whole and staged, the asks bounded by the backoff', async () => {
    const calls = []
    const base = server({ rows: ALL, calls })
    const request = vi.fn((url) => (/[?&]to=/.test(url) ? (calls.push(url), Promise.resolve(null)) : base(url)))
    const { registry, net, held, seen } = rig(request)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    for (let i = 0; i < 30; i++) { net.fetchOnce(K); await vi.advanceTimersByTimeAsync(50) }
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'still staged').toBe(5)
    expect(s.bars[0].t, 'the held frame, whole').toBe(held.bars[0].t)
    expect(Math.min(...seen.map((x) => x.n))).toBeGreaterThanOrEqual(held.bars.length)
    // 31 polls: reads at 0, then after waits of 1, 4, 16 (+1 each for the asking delta): at most 4
    expect(calls.filter((u) => !/[?&](since|to)=/.test(u)).length).toBeLessThanOrEqual(4)
  })

  // (network.js `riseEnd`: a held span deeper than STAGE_DEEP_MAX_BARS rows; the registry's bar budget keeps a test entry
  // below that, so the reducer's half is railed here)
  it('E2: an UNCLAIMED span deeper than one window (riseEnd) ENDS on its first answered read, keeping the held rows at a proven seam', () => {
    const s0 = held0()
    const win = { json: ans(ALL.slice(-N_ANS - 3000), { history_rev: 6, complete_through: null }), asked: N_ANS + 3000 }
    const s1 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: full(), neverShrink: true, riseEnd: true, deeper: win }, ctx)
    expect(s1.historyRev).toBe(6)
    expect(s1.stagedRise).toBe(null)
    expect(s1.bars.map((b) => b.t), 'the deep held rows below the window stay').toEqual(s0.bars.map((b) => b.t))
    // the window's seam disagrees (0.99): never dropped wholesale, staged instead
    const off = { json: ans(ALL.slice(-N_ANS - 3000).map((b, i) => (i < 3000 ? bar(b.t, 0.99) : b)), { history_rev: 6, complete_through: null }), asked: N_ANS + 3000 }
    const s2 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: full(), neverShrink: true, riseEnd: true, deeper: off }, ctx)
    expect(s2.historyRev).toBe(5)
    expect(s2.bars.length).toBe(s0.bars.length)
    // riseEnd with a window that FAILED: no end
    const s3 = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: full(), neverShrink: true, riseEnd: true }, ctx)
    expect(s3.historyRev).toBe(5)
    expect(STAGE_DEEP_MAX_BARS).toBeGreaterThan(0)
  })
})

describe('E2: a restored copy keeps its claim', () => {
  it('the epoch persists with the device meta and comes back on the restored copy (an older copy reads null)', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    expect(s0.historyEpoch).toBe(1)
    const meta = encodeMeta(s0)
    const r = reduce(registryFree(), { type: ACTION.IDB_HIT, key: K, payload: decodeEntry(K, { bars: s0.bars.map((b) => ({ ...b })), meta }) }, ctx)
    expect(r.historyRev).toBe(5)
    expect(r.historyEpoch, 'the restored copy keeps its epoch').toBe(1)
    const a1 = ans(ALL.slice(-N_ANS), { history_rev: 6, history_changed_from: ALL[2000].t, history_changed_since: 5, history_epoch: 1 })
    expect(riseClaim(r, a1), 'so its claim').not.toBe(null)
    // a copy written before the field: null, no claim
    const { historyEpoch: _e, ...oldMeta } = meta
    const r0 = reduce(registryFree(), { type: ACTION.IDB_HIT, key: K, payload: decodeEntry(K, { bars: s0.bars.map((b) => ({ ...b })), meta: oldMeta }) }, ctx)
    expect(r0.historyEpoch).toBe(null)
    expect(riseClaim(r0, a1)).toBe(null)
  })
})

describe('a staged entry never marks un-re-read rows sealed; staged frames agree on invalidatedFor (N2)', () => {
  it('only rows the new history carried are sealed while staged, through a backoff delta too', () => {
    const ctx = { nowMs: NOW }
    const s0 = reduce(registryFree(), { type: ACTION.REST_FULL, key: K, payload: ans(ALL) }, ctx)
    expect(s0.bars.filter((b) => isSealedRow(s0, b)).length).toBeGreaterThan(N_ANS)   // non-vacuous: the deep rows were sealed
    const oldest = ALL[ALL.length - N_ANS].t
    let s = reduce(s0, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS), { history_rev: 6 }), neverShrink: true }, ctx)
    expect(s.historyRev).toBe(5)
    expect(s.bars.filter((b) => isSealedRow(s, b)).every((b) => b.t >= oldest), 'glued staged frame').toBe(true)
    expect(s.invalidatedFor).toBe(null)
    s = reduce(s, { type: ACTION.REST_DELTA, key: K, payload: { ...ans(ALL.slice(-5), { history_rev: 6 }), since: ALL[ALL.length - 6].t } }, ctx)
    expect(s.historyRev).toBe(5)
    expect(s.bars.filter((b) => isSealedRow(s, b)).every((b) => b.t >= oldest), 'after a backoff delta').toBe(true)
    // the tail-only staged frame (an unproven seam)
    // (held with an earlier invalidation mark: both staged frames clear it alike, N2)
    const s0m = Object.freeze({ ...s0, invalidatedFor: 'basis' })
    const t = reduce(s0m, { type: ACTION.REST_FULL, key: K, payload: ans(ALL.slice(-N_ANS).map((b) => bar(b.t, 0.99)), { history_rev: 6 }), neverShrink: true }, ctx)
    expect(t.historyRev).toBe(5)
    expect(t.bars.some((b) => isSealedRow(t, b)), 'no held row of the old history stays sealed').toBe(false)
    expect(t.invalidatedFor).toBe(null)
  })
})

describe('B3: the seam day is counted from the first held row at or after the answer', () => {
  it('B3: a claimed floor and a seam day the answer carries partly: the window asks the whole held seam day', async () => {
    const calls = []
    // the answer carries 2 rows of today (09:30 and 12:59); the copy holds all 210. 1,900 held rows lie between the floor
    // and the answer: past the 2,000-row window floor once padded (190), and the 208-row seam shortfall exceeds the pad
    const today = (b) => etDate(b.t) === TODAY
    const ends = (b) => today(b) && (b.t === etUnix(TODAY, 570) || b.t === etUnix(TODAY, 779))
    const floorT = ALL[ALL.length - 210 - 1900].t
    const meta = { history_changed_from: floorT, history_changed_since: 5, history_epoch: 1 }
    const { registry, net } = rig(server({ rows: ALL, meta, calls, answerOf: (r) => r.filter(ends) }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const win = calls.filter((u) => /[?&]to=/.test(u))
    expect(win.length).toBe(1)
    const asked = Number(/[?&]bars=(\d+)/.exec(win[0])[1])
    expect(asked, 'held rows from the floor (padded) + the whole held seam day').toBeGreaterThanOrEqual(1900 + 190 + 210)
    expect(registry.getSnapshot(K).historyRev, 'the window reached the floor: covered at once').toBe(6)
  })
})

describe('N1: a short window keeps rows beyond it only for a CLAIMED rise', () => {
  // ⛔ (2026-11-30, speed rig hl4: STLD 15m lost every lake row older than the server's start) SUPERSEDES review N1 of #3438:
  // a short window says the SERVER holds nothing older, never that the held rows older than it are gone (the lake's, a
  // device copy's). Under a window the server says is COMPLETE, only the rows it once SERVED (at or after restFrom) go
  // (review of #3448, R1); without the signal every held row stays (network.shortWindowKeepsHeld.test.js H1, R1a/R1b).
  for (const signal of [true, false]) {
    it(`N1: an unclaimed rise whose server deleted its oldest rows, ${signal ? 'window_complete: the served rows go' : 'no signal: they stay'}`, async () => {
      const calls = []
      const rows = ALL.slice(3000)                            // the server deleted the 3,000 oldest rows (it served them)
      const { registry, net, held } = rig(server({ rows, calls, signal }))
      net.fetchOnce(K, { full: true })
      await vi.advanceTimersByTimeAsync(50)
      const s1 = registry.getSnapshot(K)
      expect(s1.historyRev, 'a short window does not cover an unclaimed rise: staged').toBe(5)
      expect(s1.bars.length).toBe(held.bars.length)
      for (let i = 0; i < RISE_RETRY_POLLS.length; i++) { net.fetchOnce(K, { full: true }); await vi.advanceTimersByTimeAsync(50) }
      const s = registry.getSnapshot(K)
      expect(s.historyRev).toBe(6)
      if (signal) expect(s.bars[0].t, 'the rows the server served and deleted are gone').toBe(rows[0].t)
      else expect(s.bars.map((b) => b.t), 'every held row stays').toEqual(held.bars.map((b) => b.t))
    })
  }

  it('N1 CONTROL: a CLAIMED rise with a short window lands at once: held rows below changed_from kept, the deleted ones gone', async () => {
    const calls = []
    const from = ALL[5000].t
    // the newest step rewrote from ALL[5000] and deleted ALL[5000..5199]; the server holds nothing below ALL[5200]
    const rows = rewritten(from).slice(5200)
    const meta = { history_changed_from: from, history_changed_since: 5, history_epoch: 1 }
    const { registry, net, held } = rig(server({ rows, meta, calls }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'covered: the window came back short of a claimed floor').toBe(6)
    expect(s.bars.filter((b) => b.t < from).length, 'below changed_from: every held row').toBe(5000)
    expect(s.bars.some((b) => b.t >= from && b.t < rows[0].t), 'rows the server no longer holds above the floor: gone').toBe(false)
    expect(s.bars.length).toBe(held.bars.length - 200)
    expect(s.bars.filter((b) => b.t >= from).every((b) => b.c === 50.1 * 1.01)).toBe(true)
  })

  it('X1: the same short window WITHOUT the server\'s signal (an older server) is not exhausted: staged, every held row', async () => {
    const calls = []
    const from = ALL[5000].t
    const rows = rewritten(from).slice(5200)
    const meta = { history_changed_from: from, history_changed_since: 5, history_epoch: 1 }
    const { registry, net, held } = rig(server({ rows, meta, calls, signal: false }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'a short length alone proves nothing').toBe(5)
    expect(s.bars.length).toBe(held.bars.length)
  })

  it('X1: a short window that says window_complete: false is not exhausted either', async () => {
    const calls = []
    const from = ALL[5000].t
    const rows = rewritten(from).slice(5200)
    const meta = { history_changed_from: from, history_changed_since: 5, history_epoch: 1 }
    const { registry, net, held } = rig(server({ rows, meta, calls, windowAt: (i, body) => ({ ...body, window_complete: false }) }))
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(registry.getSnapshot(K).historyRev).toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
  })
})

describe('P: a CLAIMED rise deeper than one window is PAGED back to its floor', () => {
  const from = ALL[500].t                                    // ~11.3k held rows between the floor and the answer
  const meta = { history_changed_from: from, history_changed_since: 5, history_epoch: 1 }

  it('P1: chained to= windows cover the floor: the whole depth lands, every row from the floor re-read', async () => {
    const calls = []
    const req = server({ rows: rewritten(from), meta, calls })
    const { registry, net, held, seen, olderBars } = rig(req, { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    const win = windows(calls)
    expect(win.length, 'more than one page, at most RISE_PAGE_MAX').toBeGreaterThan(1)
    expect(win.length).toBeLessThanOrEqual(RISE_PAGE_MAX)
    expect(win.every((u) => /[?&]bars=4000(&|$)/.test(u)), 'each page one window').toBe(true)
    // the chain stops at the floor: no page is asked from before the floor's day
    expect(win.every((u) => decodeURIComponent(/[?&]to=([^&]+)/.exec(u)[1]) >= etDate(from)), 'no page past the floor').toBe(true)
    expect(s.historyRev).toBe(6)
    expect(s.bars.map((b) => b.t), 'full depth').toEqual(held.bars.map((b) => b.t))
    expect(s.bars.filter((b) => b.t >= from).every((b) => b.c === 50.1 * 1.01), 'from the floor: the server\'s new rows').toBe(true)
    expect(s.bars.filter((b) => b.t < from).every((b) => b.c === 50.1), 'below it: the held rows').toBe(true)
    expect(minSeen(seen)).toBeGreaterThanOrEqual(held.bars.length)
    expect(olderBars).not.toHaveBeenCalled()
    expect(net.pagerPagesHeld(K), '(N1) handed over: the pager keeps no page').toBe(0)
    // (review N2) the chain's pages are background asks: never queued ahead of a chart's own
    expect(req.mock.calls.filter(([u]) => /[?&]to=/.test(u)).every(([, o]) => o?.priority === 'background')).toBe(true)
  })

  it('P2: the page cap reached short of the floor: staged (never the possibly-changed rows kept as the new history)', async () => {
    const calls = []
    const { registry, net, held, seen } = rig(server({ rows: rewritten(from), meta, calls }), { stageDeepMaxBars: 2000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(windows(calls).length, 'exactly the cap').toBe(RISE_PAGE_MAX)
    expect(s.historyRev, 'staged').toBe(5)
    expect(s.bars.length).toBe(held.bars.length)
    expect(minSeen(seen)).toBeGreaterThanOrEqual(held.bars.length)
    expect(s.stagedRise && s.stagedRise.skip).toBe(RISE_RETRY_POLLS[0])
    // (review P2) pages short of the floor are never handed over: no re-read row of the paged span is on screen yet
    const answerOldest = ALL[ALL.length - N_ANS].t
    expect(s.bars.filter((b) => b.t < answerOldest).every((b) => b.c === 50.1), 'the held rows, untouched').toBe(true)
    expect(net.pagerPagesHeld(K), 'not handed over: the pages wait for the next attempt').toBe(RISE_PAGE_MAX)
  })

  it('P9 (review N1): an evicted key takes the pages of its pager with it', async () => {
    const calls = []
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }), maxKeys: 1 })
    registry.acquire(K)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(ALL) })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {},
      request: server({ rows: rewritten(from), meta, calls }), stageDeepMaxBars: 2000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(net.pagerPagesHeld(K)).toBe(RISE_PAGE_MAX)
    registry.release(K)
    const K2 = keyOf({ sym: 'OTHER', tf: '1' })
    registry.acquire(K2)
    registry.dispatch(K2, { type: ACTION.REST_FULL, key: K2, payload: ans(ALL.slice(-10)) })
    expect(registry.has(K), 'evicted').toBe(false)
    expect(net.pagerPagesHeld(K)).toBe(0)
  })

  it('P4: pages that reach the series start (the LAST page says window_complete): rows the server no longer holds above the floor go', async () => {
    const calls = []
    const floorT = ALL[200].t
    const m = { history_changed_from: floorT, history_changed_since: 5, history_epoch: 1 }
    const rows = rewritten(floorT).slice(300)                // the step deleted ALL[200..299]; the server starts at ALL[300]
    const { registry, net, held } = rig(server({ rows, meta: m, calls }), { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(windows(calls).length).toBeGreaterThan(1)
    expect(s.historyRev, 'exhausted on the word of the last page').toBe(6)
    expect(s.bars.filter((b) => b.t < floorT).length, 'below the floor: kept').toBe(200)
    expect(s.bars.length).toBe(held.bars.length - 100)
  })

  it('P5 (review P1): page 3 at another history_rev ends the chain before it is merged: staged, and stays so', async () => {
    const calls = []
    const req = server({ rows: rewritten(from), meta, calls, windowAt: (i, body) => (i === 3 ? { ...body, history_rev: 7 } : null) })
    const { registry, net, held } = rig(req, { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length, 'the chain stopped at the foreign page').toBe(3)
    expect(registry.getSnapshot(K).historyRev).toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length, 'an ended chain is not re-run for the same staged rev').toBe(3)
    expect(registry.getSnapshot(K).historyRev).toBe(5)
  })

  it('P6 (review P1): page 2 whose seam day disagrees (closes x0.99) is never merged: staged', async () => {
    const calls = []
    const req = server({ rows: rewritten(from), meta, calls,
      windowAt: (i, body) => (i === 2 ? { ...body, bars: body.bars.map((b) => bar(b.t, 1.01 * 0.99)) } : null) })
    const { registry, net, held } = rig(req, { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length).toBe(2)
    expect(registry.getSnapshot(K).historyRev).toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
  })

  it('P7 (review P2): a slow server (2 s a page) keeps its pages across the 6 s abort and converges on the next attempt', async () => {
    const calls = []
    const base = server({ rows: rewritten(from), meta, calls })
    const request = vi.fn((url) => (/[?&]to=/.test(url)
      ? new Promise((resolve) => setTimeout(() => resolve(base(url)), 2000)) : base(url)))
    const { registry, net, held, seen } = rig(request, { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_HOLD_MS + 100)
    expect(registry.getSnapshot(K).historyRev, 'attempt 1: past the bound, staged').toBe(5)
    await vi.advanceTimersByTimeAsync(4000)                 // the chain finishes in the background
    net.fetchOnce(K, { full: true })                        // attempt 2
    await vi.advanceTimersByTimeAsync(100)
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'converged on attempt 2').toBe(6)
    expect(s.bars.map((b) => b.t)).toEqual(held.bars.map((b) => b.t))
    const pages = windows(calls).length
    expect(pages, 'no fetched page thrown away and asked again').toBeLessThanOrEqual(RISE_PAGE_MAX)
    expect(minSeen(seen)).toBeGreaterThanOrEqual(held.bars.length)
  })

  it('P8 (review P1): a page that shares no row with the newer one (a hole at the seam day) is never merged: staged', async () => {
    const calls = []
    const req = server({ rows: rewritten(from), meta, calls, windowAt: (i, body) => {
      if (i !== 2) return null
      const lastDay = etDate(body.bars[body.bars.length - 1].t)
      return { ...body, bars: body.bars.filter((b) => etDate(b.t) !== lastDay) }
    } })
    const { registry, net, held } = rig(req, { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length).toBe(2)
    expect(registry.getSnapshot(K).historyRev).toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(held.bars.length)
  })

  it('P2b (review P2): pages short of the floor are never handed to the reducer, even when they would glue cleanly', async () => {
    const calls = []
    // the server's rows equal the held ones (a seam that would prove): only the hand-over rule keeps them off screen
    const { registry, net, held } = rig(server({ rows: ALL, meta, calls }), { stageDeepMaxBars: 2000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(windows(calls).length).toBe(RISE_PAGE_MAX)
    expect(s.historyRev).toBe(5)
    const answerOldest = ALL[ALL.length - N_ANS].t
    const older = s.bars.filter((b) => b.t < answerOldest)
    expect(older.length).toBe(held.bars.filter((b) => b.t < answerOldest).length)
    expect(older.every((b, i) => b === held.bars[i]), 'the held row objects: no paged row handed over').toBe(true)
  })

  it('P3: an UNCLAIMED span that deep is not paged: one window, the reducer\'s riseEnd', async () => {
    const calls = []
    const { registry, net, held } = rig(server({ rows: ALL, calls }), { stageDeepMaxBars: 4000 })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(windows(calls).length).toBe(1)
    expect(registry.getSnapshot(K).historyRev).toBe(6)
    expect(registry.getSnapshot(K).bars.length, 'E2: the held rows older than the full window stay at its proven seam').toBe(held.bars.length)
  })
})
