// ⚡ (2026-12-09) A TIMEFRAME PRESS ONTO A KEY THAT ALREADY COVERS THE VIEW NEVER WAITS FOR THE LAKE (useBarSnapshotBars
// `_lakeCovers`). The lake's depth is older rows: once the held rows reach the view the press keeps (paintLog viewNeedOfSpan,
// the symbol switch's `rows >= need`), the join lands behind the left edge. Through the real hook over a real store:
//   C1  the server's answer holds more rows than the view needs, the lake is still due (200 ms): the press paints on the
//       answer, not on the lake, and never shrinks after it
//   C2  the same press on a key SHORT of the view still holds for the lake (the rule unchanged: tfLakeHold L1)
//   C3  (review of #4442) the view's rows are the rows it DRAWS (the switch's own count, heldRows / rthRowCount): a 5m
//       copy holding ~1,060 rows of both sessions, ~420 of them regular-hours, is short of a 600-row view and holds
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { LAKE_JOIN_WAIT_MS } from '../../data/barStore/prefetch'
import { keyOf } from '../../data/barStore/types'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'SIMH'
const DEEP = { on: false, eth: false }
const utc = (d, h, m, s = 0) => Date.UTC(2026, 10, d, h, m, s)          // Nov 2026 is EST (UTC-5)
const SWITCH = utc(13, 16, 50, 28)                                         // Fri 11:50:28 ET
const OPEN = (d) => utc(d, 14, 30) / 1000
const px = (ms) => Math.round((100 + Math.sin(ms / 7000) * 2 + (ms % 997) / 1000) * 100) / 100

function agg(tfMin, b, uptoMs) {
  const end = Math.min(uptoMs, (b + tfMin * 60) * 1000 - 1)
  if (end < b * 1000) return null
  let o = px(b * 1000), h = o, l = o, c = o
  for (let ms = b * 1000; ms <= end; ms += 1000) { const p = px(ms); h = Math.max(h, p); l = Math.min(l, p); c = p }
  return { t: b, o, h, l, c, v: 100 }
}
/** RTH buckets of `tfMin` on day `d` (09:30 grid, 6.5 h), closed by `uptoMs`. */
function dayBars(tfMin, d, uptoMs) {
  const out = []
  for (let b = OPEN(d); b < OPEN(d) + 390 * 60; b += tfMin * 60) {
    if ((b + tfMin * 60) * 1000 > uptoMs) break
    const a = agg(tfMin, b, uptoMs); if (a) out.push(a)
  }
  return out
}
/** The server's answer at `nowMs`: today's session only (a few bars), developing bar included. */
function answer(tfMin, nowMs) {
  const bars = []
  if (DEEP.on && tfMin === 60) for (let d = -160; d < 13; d++) bars.push(...dayBars(60, d, nowMs))
  // (C3) a 5m copy held with BOTH sessions' rows: five sessions of pre-market (04:00-09:25 ET), regular and post-market
  // (16:00-19:55 ET) rows, today's pre-market: ~1,060 rows held, ~420 of them drawn by a regular-hours view
  if (DEEP.eth && tfMin === 5) {
    const eth = (from, to) => { const out = []; for (let b = from; b < to; b += 300) { const a = agg(5, b, nowMs); if (a) out.push(a) } return out }
    for (const d of [8, 9, 10, 11, 12]) {
      bars.push(...eth(utc(d, 9, 0) / 1000, OPEN(d)), ...dayBars(5, d, nowMs), ...eth(OPEN(d) + 390 * 60, utc(d, 25, 0) / 1000))
    }
    bars.push(...eth(utc(13, 9, 0) / 1000, OPEN(13)))
  }
  for (let b = OPEN(13); b * 1000 <= nowMs; b += tfMin * 60) { const a = agg(tfMin, b, nowMs); if (a) bars.push(a) }
  const nowS = Math.floor(nowMs / 1000)
  const last = bars.at(-1)
  return {
    bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:${tfMin}:session`, series_rev: nowMs, history_rev: 7,
    verified_through: nowS - 2, complete_through: null,
    developing: last && last.t + tfMin * 60 > nowS ? { ...last, rev: nowMs } : null, tail_status: 'verified',
  }
}
/** The lake: the four sessions before today plus today's closed buckets (they prove the basis). */
function lakeRows(tfMin, nowMs) {
  const rows = []
  for (const d of [9, 10, 11, 12, 13]) rows.push(...dayBars(tfMin, d, nowMs))
  return rows
}

const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

function world({ lakeDelayMs = 200, lake = true, restDelayMs = 80 } = {}) {
  const request = vi.fn((url) => new Promise((resolve) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    setTimeout(() => resolve(answer(tf, Date.now())), restDelayMs)
  }))
  const history = lake ? {
    olderBars: vi.fn((key) => new Promise((resolve) => {
      const tf = Number(String(key).split('_').pop()) || 60
      setTimeout(() => resolve({ bars: lakeRows(tf, Date.now()), exhausted: false }), lakeDelayMs)
    })),
    prime: () => {},
    hasSymbol: async () => true,
  } : null
  const store = createBarStore({
    request, history, pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, request, history }
}

function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}

/** Mount on `from`, let it settle, switch to `to` the way StockChart does, then step 10 ms at a time. */
async function switchTo60(from = '5', to = '60') {
  let p = params({ resolvedTf: from, _barsTf: from })
  p.activeTfRef.current = from
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  h.rerender(p)
  const t0 = Date.now()
  p = { ...p, resolvedTf: to, _barsTf: to }
  p._onScreenSrcRef.current = { sym: SYM, tf: from, ext: false, bars: h.result.current.bars }
  const toKey = keyOf({ sym: SYM, tf: to })
  h.rerender(p)
  const frames = []
  for (let i = 0; i < 80; i++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    h.rerender(p)
    const bars = h.result.current.bars
    frames.push({ ms: Date.now() - t0, n: bars ? bars.length : null, hold: h.result.current._tfSwitchHold, held: S.store.peek(toKey)?.bars?.length ?? 0 })
  }
  return frames
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(SWITCH - 2000); DEEP.on = false; DEEP.eth = false })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); DEEP.on = false; DEEP.eth = false })

describe('a timeframe press onto a key that covers the view', () => {
  it('C1 paints on the answer while the lake is still due', async () => {
    DEEP.on = true
    const w = world({ lakeDelayMs: 200, restDelayMs: 80 })
    const frames = await switchTo60()
    const painted = frames.filter((f) => f.n != null)
    const first = painted[0]
    expect(first).toBeTruthy()
    expect(first.n).toBeGreaterThanOrEqual(600)               // COVER_ROWS: the view's need with no chart width
    expect(first.ms).toBeLessThan(150)                        // the answer (~80 ms), not the lake (~200 ms)
    expect(Math.min(...painted.map((f) => f.n))).toBe(first.n) // never a shorter frame after it
    expect(w.history.olderBars).toHaveBeenCalled()             // the lake was due all the same
  })

  it('C3 (review of #4442) a key holding more rows than the view needs but DRAWING fewer still holds for the lake', async () => {
    DEEP.eth = true
    world({ lakeDelayMs: 200, restDelayMs: 80 })
    const frames = await switchTo60('60', '5')
    const answered = frames.find((f) => f.ms >= 100 && f.ms < 190)
    expect(answered.held).toBeGreaterThanOrEqual(600)          // held: both sessions' rows, more than the view's 600
    const first = frames.find((f) => f.n != null)
    expect(first).toBeTruthy()
    expect(first.ms).toBeGreaterThanOrEqual(190)                // drawn: ~420 regular-hours rows, short: the lake's hold
  })

  it('C2 a key short of the view still holds for the lake', async () => {
    world({ lakeDelayMs: 200, restDelayMs: 80 })
    const frames = await switchTo60()
    const first = frames.find((f) => f.n != null)
    expect(first.n).toBeLessThan(600)
    expect(first.ms).toBeGreaterThanOrEqual(190)
  })
})
