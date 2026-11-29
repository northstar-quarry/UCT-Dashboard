// A FULL ANSWER OF ANOTHER ROW SERIES NEVER MAKES HISTORY VANISH (2026-11-29, the history-replace rule).
// The reducer resets an entry on a full answer that names another cache_key / adj_basis or a risen history_rev: rows held
// under the old identity may be wrong under the new one, so they must never be shown as the new series. Landed alone, that
// answer shrank the chart to its own window (a few hundred bars) and the depth came back through later windows: history
// visibly vanished and returned. network.js now HOLDS such an answer while it fetches the new identity's deeper rows
// (bounded, STAGE_DEEP_MAX_MS), then lands the answer and those rows in ONE task:
//   S1  history_rev rose: the old frame stays until the swap, then the whole depth under the new rev, in one change;
//       the deeper rows come from the SERVER's window (the lake predates the correction), never the lake;
//   S2  another cache_key with a lake: the lake's rows (seam-proven against the new answer) come in the same task;
//   S3  bounded: a window that never answers leaves the answer to land alone after STAGE_DEEP_MAX_MS;
//   S4  CONTROL: an answer of the SAME identity is never held (no extra request, it lands at once).
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, STAGE_DEEP_MAX_MS } from './network'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const TODAY = '2026-11-24'
const DAYS = ['2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23']
const NOW = etUnix(TODAY, 13 * 60) * 1000 + 30_000           // Tue 13:00:30 ET
const K = keyOf({ sym: 'SIM', tf: '1' })
const bar = (t, k = 1) => ({ t, o: 50 * k, h: 50.2 * k, l: 49.8 * k, c: 50.1 * k, v: 100 })
const mins = (d, a, b, k = 1) => { const o = []; for (let m = a; m < b; m++) o.push(bar(etUnix(d, m), k)); return o }
const deepRows = () => [...DAYS.flatMap((d) => mins(d, 570, 960)), ...mins(TODAY, 570, 780)]
const recent = () => [...mins('2026-11-23', 903, 960), ...mins(TODAY, 570, 780)]   // 267 rows
const ans = (bars, x = {}) => ({ bars, contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:SIM:1:session',
  series_rev: 3000, history_rev: 5, adj_basis: 'A', complete_through: etUnix(TODAY, 780),
  verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified', ...x })

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** A registry holding the deep answered entry, a network over `request`, and every bars length the entry showed. */
function rig({ request, history = null }) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  registry.acquire(K)
  registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(deepRows()) })
  const deep = registry.getSnapshot(K)
  const seen = []
  registry.subscribe(K, () => { { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, h: x.historyRev, ck: x.cacheKey }) } })
  const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request, history })
  return { registry, net, deep, seen }
}

describe('a full answer of another row series is held until its deeper rows land with it', () => {
  it('S1: history_rev rose — the server window lands WITH the answer; never a shallow frame, never the lake', async () => {
    const calls = []
    const olderBars = vi.fn(async () => ({ bars: deepRows() }))
    const request = vi.fn(async (url) => {
      calls.push(url)
      if (/[?&]to=/.test(url)) return ans(deepRows().filter((b) => b.t <= etUnix('2026-11-23', 959)), { history_rev: 6, complete_through: null })
      return ans(recent(), { history_rev: 6 })
    })
    const { registry, net, deep, seen } = rig({ request, history: { olderBars } })
    net.fetchOnce?.(K, { full: true }) ?? net.start(K)
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars[0].t, 'the whole depth, under the new rev').toBe(deep.bars[0].t)
    expect(s.bars.length).toBe(deep.bars.length)
    // every frame the entry showed: the old one, then the new whole one (never the 267-row answer alone)
    const under6 = seen.filter((x) => x.h === 6)
    expect(under6.length).toBeGreaterThan(0)
    expect(Math.min(...under6.map((x) => x.n)), 'no shallow new-rev frame was ever notified').toBe(deep.bars.length)
    expect(calls.some((u) => /[?&]to=/.test(u))).toBe(true)
    expect(olderBars, 'a corrected history is never deepened from the lake').not.toHaveBeenCalled()
  })

  it('S2: another cache_key — the lake rows (seam-proven) land in the same task', async () => {
    const olderBars = vi.fn(async (key, beforeT) => ({ bars: deepRows().filter((b) => b.t <= beforeT) }))
    const request = vi.fn(async () => ans(recent(), { cache_key: 'b2:SIM:1:session' }))
    const { registry, net, deep, seen } = rig({ request, history: { olderBars } })
    net.fetchOnce?.(K, { full: true }) ?? net.start(K)
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.cacheKey).toBe('b2:SIM:1:session')
    expect(s.bars[0].t).toBe(deep.bars[0].t)
    expect(olderBars).toHaveBeenCalled()
    const under = seen.filter((x) => x.ck === 'b2:SIM:1:session')
    expect(under.length).toBeGreaterThan(0)
    expect(Math.min(...under.map((x) => x.n)), 'no shallow new-series frame was ever notified').toBe(deep.bars.length)
  })

  // ⛔ (2026-11-29, sweep 46252538603 HISTORY_LOSS on 3 of 12 presses: WTM 15m 24,932 -> 8,298 rows) A SLOW WINDOW IS NOT A
  // MISSING ONE. The staged server window (to=2025-03-24) took 1,347 ms; an 800 ms bound landed the answer ALONE, the
  // chart shrank to the answer's window, and the depth came back only when later windows landed.
  it('S3s a window slower than the old bound (1,347 ms, production) lands WITH the answer: never the answer alone', async () => {
    const SLOW = 1347
    const request = vi.fn((url) => (/[?&]to=/.test(url)
      ? new Promise((r) => setTimeout(() => r(ans(deepRows().filter((b) => b.t <= etUnix('2026-11-23', 959)), { history_rev: 6, complete_through: null })), SLOW))
      : Promise.resolve(ans(recent(), { history_rev: 6 }))))
    const { registry, net, deep, seen } = rig({ request })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(SLOW + 50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length).toBe(deep.bars.length)
    const under6 = seen.filter((x) => x.h === 6)
    expect(Math.min(...under6.map((x) => x.n)), 'the answer landed alone: history vanished').toBe(deep.bars.length)
  })

  it('S3w the staged window is asked for the whole depth held below the answer, not one 2,000-bar scroll window', async () => {
    const days = []
    for (let d = new Date('2026-11-03T12:00:00Z'); d < new Date('2026-11-24T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.push(d.toISOString().slice(0, 10))
    }
    const deepest = [...days.flatMap((d) => mins(d, 570, 960)), ...mins(TODAY, 570, 780)]
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans(deepest) })
    const held = registry.getSnapshot(K)
    const urls = []
    const request = vi.fn(async (url) => {
      urls.push(url)
      if (/[?&]to=/.test(url)) {
        const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
        const older = deepest.filter((b) => b.t <= etUnix('2026-11-23', 959))
        return ans(older.slice(-n), { history_rev: 6, complete_through: null })
      }
      return ans(recent(), { history_rev: 6 })
    })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const w = urls.find((u) => /[?&]to=/.test(u))
    const below = held.bars.filter((b) => b.t < recent()[0].t).length
    expect(below, 'NON-VACUITY: more than one scroll window below the answer').toBeGreaterThan(2000)
    expect(Number(/[?&]bars=(\d+)/.exec(w)[1])).toBeGreaterThan(below)
    expect(registry.getSnapshot(K).bars.length, 'the whole held depth, under the new rev').toBe(held.bars.length)
  })

  it('S3: bounded — a window that never answers lets the answer land alone after STAGE_DEEP_MAX_MS', async () => {
    const request = vi.fn((url) => (/[?&]to=/.test(url) ? new Promise(() => {}) : Promise.resolve(ans(recent(), { history_rev: 6 }))))
    const { registry, net, deep } = rig({ request })
    net.fetchOnce?.(K, { full: true }) ?? net.start(K)
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_MAX_MS - 50)
    expect(registry.getSnapshot(K).historyRev, 'held: the old frame stays').toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(deep.bars.length)
    await vi.advanceTimersByTimeAsync(100)
    expect(registry.getSnapshot(K).historyRev).toBe(6)
  })

  it('S4 CONTROL: an answer of the SAME identity is never held and asks nothing more', async () => {
    const calls = []
    const request = vi.fn(async (url) => { calls.push(url); return ans(recent(), { series_rev: 3001 }) })
    const { registry, net, deep } = rig({ request })
    net.fetchOnce?.(K, { full: true }) ?? net.start(K)
    await vi.advanceTimersByTimeAsync(5)
    expect(registry.getSnapshot(K).seriesRev).toBe(3001)
    expect(registry.getSnapshot(K).bars[0].t).toBe(deep.bars[0].t)
    expect(calls.filter((u) => /[?&]to=/.test(u))).toEqual([])
  })

  it('S5 CONTROL: another identity that loses no depth (the answer reaches as deep as the entry) is not held', async () => {
    const calls = []
    const request = vi.fn(async (url) => { calls.push(url); return ans(deepRows(), { history_rev: 6 }) })
    const { registry, net } = rig({ request })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(5)
    expect(registry.getSnapshot(K).historyRev).toBe(6)
    expect(calls.filter((u) => /[?&]to=/.test(u))).toEqual([])
  })

  it('S6 the SAME identity, an unproven local copy (closes x0.99): never glued, never shrunk, the server window instead', async () => {
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    const ans0 = recent()
    // a lake copy before any answer, on an older basis (every close x0.99), meeting the answer at its oldest bar
    const old = deepRows().filter((b) => b.t <= ans0[0].t).map((b) => ({ ...b, o: b.o * 0.99, h: b.h * 0.99, l: b.l * 0.99, c: b.c * 0.99 }))
    registry.dispatch(K, { type: ACTION.LAKE_HIT, key: K, payload: { sym: 'SIM', bars: old } })
    const held = registry.getSnapshot(K)
    const seen = []
    registry.subscribe(K, () => { const x = registry.getSnapshot(K); seen.push({ n: x.bars.length, rest: x.restSeen, c0: x.bars[0]?.c }) })
    const calls = []
    const olderBars = vi.fn(async () => ({ bars: old }))
    const request = vi.fn(async (url) => {
      calls.push(url)
      if (/[?&]to=/.test(url)) return ans(deepRows().filter((b) => b.t <= etUnix('2026-11-23', 959)), { complete_through: null })
      return ans(ans0)
    })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request, history: { olderBars } })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.restSeen).toBe(true)
    expect(s.bars[0].t, 'the whole depth').toBe(held.bars[0].t)
    expect(s.bars[0].c, "the server's rows, not the x0.99 copy").toBeCloseTo(50.1, 6)
    const answered = seen.filter((x) => x.rest)
    expect(Math.min(...answered.map((x) => x.n)), 'no shallow answered frame').toBeGreaterThanOrEqual(held.bars.length)
    expect(calls.some((u) => /[?&]to=/.test(u))).toBe(true)
    expect(olderBars).not.toHaveBeenCalled()
  })
})

