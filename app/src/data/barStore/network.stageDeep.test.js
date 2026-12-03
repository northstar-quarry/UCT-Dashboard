// A FULL ANSWER OF ANOTHER ROW SERIES NEVER MAKES HISTORY VANISH (2026-11-29, the history-replace rule).
// The reducer resets an entry on a full answer that names another cache_key / adj_basis or a risen history_rev: rows held
// under the old identity may be wrong under the new one, so they must never be shown as the new series. Landed alone, that
// answer shrank the chart to its own window (a few hundred bars) and the depth came back through later windows: history
// visibly vanished and returned. network.js now HOLDS such an answer while it fetches the new identity's deeper rows
// (bounded, STAGE_DEEP_MAX_MS), then lands the answer and those rows in ONE task:
//   S1  history_rev rose: the old frame stays until the swap, then the whole depth under the new rev, in one change;
//       the deeper rows come from the SERVER's window (the lake predates the correction), never the lake;
//   S2  another cache_key with a lake: the lake's rows (seam-proven against the new answer) come in the same task;
//   S3  bounded: a window that never answers lets the answer land after STAGE_DEEP_HOLD_MS ON the held frame, the rise
//       staged under the old history_rev (2026-11-30: never the answer alone);
//   S4  CONTROL: an answer of the SAME identity is never held (no extra request, it lands at once).
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, STAGE_DEEP_MAX_MS, STAGE_DEEP_HOLD_MS } from './network'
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

  // ⭐ (2026-11-29, run 46252538603) the hold no longer gives up at STAGE_DEEP_MAX_MS: the held frame stays (historyStaging)
  // until STAGE_DEEP_HOLD_MS, and only then does the answer the server proved land (network.stageDeepDepth.test.js D2 / D3)
  // ⛔⛔ (2026-11-30, XPO 60m 34,955 -> 8,271) past STAGE_DEEP_HOLD_MS the answer no longer lands ALONE: the rise is staged
  // (reducer `_riseNeverShrinks`): its rows land on top of the held frame, under the OLD history_rev (rows it never re-read
  // are never trusted as the new history), and the next full read stages the re-read again
  it('S3: bounded — a window that never answers: past STAGE_DEEP_HOLD_MS the answer lands ON the held frame, the rise staged', async () => {
    const request = vi.fn((url) => (/[?&]to=/.test(url) ? new Promise(() => {}) : Promise.resolve(ans(recent(), { history_rev: 6 }))))
    const { registry, net, deep, seen } = rig({ request })
    net.fetchOnce?.(K, { full: true }) ?? net.start(K)
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_MAX_MS + 50)
    expect(registry.getSnapshot(K).historyRev, 'held past the first cap: the old frame stays').toBe(5)
    expect(registry.getSnapshot(K).bars.length).toBe(deep.bars.length)
    await vi.advanceTimersByTimeAsync(STAGE_DEEP_HOLD_MS - STAGE_DEEP_MAX_MS)
    const s = registry.getSnapshot(K)
    expect(s.historyRev, 'never re-read: the rise stays staged').toBe(5)
    expect(s.bars[0].t, 'the held depth is still shown').toBe(deep.bars[0].t)
    expect(Math.min(...seen.map((x) => x.n)), 'no frame below the held depth').toBeGreaterThanOrEqual(deep.bars.length)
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

describe('the seam day is counted as the SERVER holds it (lane C, follow-up of #3227)', () => {
  it('S7: a held copy with only 60 rows of today, an answer carrying 210: every held row older than today comes back', async () => {
    // 8 full sessions before today (3,120 rows: deeper than the 2,000-row floor, so the window size is what decides)
    const OLDER_DAYS = ['2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', ...DAYS]
    const older = OLDER_DAYS.flatMap((d) => mins(d, 570, 960))
    const server = [...older, ...mins(TODAY, 570, 780)]                 // the server: those sessions + today 09:30-12:59
    const etDate = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    registry.acquire(K)
    // held under rev 5: the older sessions plus only 09:30-10:29 of today (60 rows)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, payload: ans([...older, ...mins(TODAY, 570, 630)]) })
    expect(registry.getSnapshot(K).bars.length).toBe(older.length + 60)
    const calls = []
    const request = vi.fn(async (url) => {
      calls.push(url)
      const to = /[?&]to=([^&]+)/.exec(url)
      if (!to) return ans(mins(TODAY, 570, 780), { history_rev: 6 })   // the answer: today 09:30-12:59 (210 rows)
      const d = decodeURIComponent(to[1])
      const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
      return ans(server.filter((b) => etDate(b.t) <= d).slice(-n), { history_rev: 6, complete_through: null })
    })
    const net = createNetwork({ registry, isHidden: () => false, onVisible: () => () => {}, request, history: { olderBars: vi.fn() } })
    net.fetchOnce(K, { full: true })
    await vi.advanceTimersByTimeAsync(50)
    const s = registry.getSnapshot(K)
    expect(s.historyRev).toBe(6)
    expect(s.bars.length, 'every held row before today, plus the answer').toBe(older.length + 210)
    expect(s.bars[0].t, 'the oldest held row is still there').toBe(older[0].t)
  })
})

// ⛔⛔ (#3769 review) A STAGED READ THAT REJECTS IS A FAILED STAGE. TERM-033 moved `_fetchStaged`'s `.catch(() => null)` onto a
// Symbol sentinel, and a Symbol is TRUTHY: tested after `if (out)`, the failure spread to `{}` and landed as an answer with
// no rows and no `failed`, so `_deepenAfterStage` never ran and a deep chart stayed at the answer's window (the
// "history vanishes" case #3227 fixed). Every rail above resolved its failures to null, which is why barStore stayed green.
//   S8  the stage's lake read REJECTS: the answer lands, then the held depth is asked again and comes back;
//   S9  CONTROL: the same flow whose stage answers NOTHING (null): the same recovery (the path that was always right);
//   S10 the stage rejects LATE (past STAGE_DEEP_MAX_MS, inside the hold): the time-cap path, the same recovery.
describe('a staged read that FAILS is a failed stage: the held depth is asked again (review of #3769)', () => {
  const flow = (firstStage) => {
    let failedOnce = false
    const olderBars = vi.fn(async (key, beforeT) => {
      if (!failedOnce && firstStage === 'reject') { failedOnce = true; throw new Error('503 window refused') }
      if (!failedOnce && firstStage === 'late') {                    // (S10: refused AFTER the first cap, inside the hold)
        failedOnce = true
        return new Promise((_, no) => setTimeout(() => no(new Error('429 window refused')), STAGE_DEEP_MAX_MS + 100))
      }
      if (!failedOnce) return null                                   // (S9: the lake answers nothing; the server next)
      return { bars: deepRows().filter((b) => b.t <= beforeT) }
    })
    const request = vi.fn(async (url) => {
      if (/[?&]to=/.test(url)) {
        if (!failedOnce) { failedOnce = true; return ans([], { cache_key: 'b2:SIM:1:session', complete_through: null }) }
        return ans(deepRows().filter((b) => b.t <= etUnix('2026-11-23', 959)), { cache_key: 'b2:SIM:1:session', complete_through: null })
      }
      return ans(recent(), { cache_key: 'b2:SIM:1:session' })
    })
    return { olderBars, request }
  }
  for (const [name, firstStage] of [['S8: the stage REJECTS', 'reject'], ['S9 CONTROL: the stage answers null', 'null'],
    ['S10: the stage REJECTS late (past STAGE_DEEP_MAX_MS, inside the hold)', 'late']]) {
    it(`${name}: the answer lands, then the held depth is asked again and comes back`, async () => {
      const { olderBars, request } = flow(firstStage)
      const { registry, net, deep } = rig({ request, history: { olderBars } })
      net.fetchOnce(K, { full: true })
      await vi.advanceTimersByTimeAsync(STAGE_DEEP_HOLD_MS + 10_000)
      const s = registry.getSnapshot(K)
      expect(s.cacheKey, 'the answer landed').toBe('b2:SIM:1:session')
      expect(olderBars.mock.calls.length + request.mock.calls.filter(([u]) => /[?&]to=/.test(u)).length,
        'the depth was asked again after the failed stage').toBeGreaterThanOrEqual(2)
      expect(s.bars[0].t, 'the held depth came back').toBe(deep.bars[0].t)
    })
  }
})
