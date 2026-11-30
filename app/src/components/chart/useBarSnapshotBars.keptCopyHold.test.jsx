// ⛔ (review of #3457, F1 + the kick) A PRESS ONTO A KEPT COPY (a key another holder keeps alive, answered in this life, its
// rows minutes behind the clock) holds the shown frame for the key's next answer, and:
//   KH1 with no answer within TF_SWITCH_EMPTY_HOLD_MS (a slow server, a 429, a warming 503, a poll not due) its rows PAINT
//       at the bound: candles, never the skeleton (that is the unanswered rule's honest state only)
//   KH2 the press asks the kept key's tail AT ONCE (its record exists, so the chart's subscribe schedules nothing and its
//       next poll may be far): the hold is one round trip
// Harness: useBarSnapshotBars.tfSwitchEmpty.test.jsx's (the real hook over a real store, fake server). Synthetic prices.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { LAKE_JOIN_WAIT_MS } from '../../data/barStore/prefetch'


const S = vi.hoisted(() => ({ store: null, saved60: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS } = await import('./useBarSnapshotBars')

const SYM = 'SIMH'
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
  memPeekEntry: (sym, tf) => (tf === '60' && S.saved60 ? { bars: S.saved60, savedAt: Date.now() - 60_000 } : null), idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

function world({ lakeDelayMs = 200, lake = true, restDelayMs = 80, emptyTf = null, earlyTf = null, early = null, empty200Tf = null, noDataReason = undefined } = {}) {
  let earlyLeft = early ? 1 : 0
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    // an EARLY empty answer that fills later: the first ask of `earlyTf` answers `early`, every later one rows
    if (tf === earlyTf && earlyLeft > 0) {
      earlyLeft--
      if (early === 'warming') {
        const e = Object.assign(new Error('warming'), { status: 503, warming: true, retryAfterMs: 400 })
        setTimeout(() => reject(e), restDelayMs)
      } else {
        setTimeout(() => resolve({ ...answer(tf, Date.now()), bars: [], developing: null, filling: true }), restDelayMs)
      }
      return
    }
    if (tf === empty200Tf) {
      setTimeout(() => resolve({ ...answer(tf, Date.now()), bars: [], developing: null }), restDelayMs)
      return
    }
    const body = tf === emptyTf
      ? { bars: [], no_data: true, ...(noDataReason ? { reason: noDataReason } : {}), contract: 1, grid: 'session', session: 'rth', series_rev: Date.now(), history_rev: 7, developing: null }
      : answer(tf, Date.now())
    setTimeout(() => resolve(body), restDelayMs)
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
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}




beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(SWITCH - 2000); S.saved60 = null })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); S.saved60 = null })


// ── a press onto a KEPT copy (answered in this life, behind the clock) ───────────────────────────────────────────────
// The 1m key is kept alive by another holder (a dwell / a linked chart: its own network ref). Its first ask answers; every
// later ask FAILS (a 500) until `cfg.okFrom`, then answers after `cfg.lateMs`: an answered copy whose rows stop at the
// first answer, minutes behind the clock at the press.
function keptWorld(cfg) {
  let first1 = true
  const asks = []
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const tf = Number(/[?&]tf=(\w+)/.exec(url)?.[1])
    if (tf === 1) {
      asks.push(Date.now())
      if (first1) { first1 = false; setTimeout(() => resolve(answer(1, Date.now())), 20); return }
      if (Date.now() < cfg.okFrom) { setTimeout(() => reject(Object.assign(new Error('boom'), { status: 500 })), 20); return }
      setTimeout(() => resolve(answer(1, Date.now())), cfg.lateMs)
      return
    }
    setTimeout(() => resolve(answer(tf, Date.now())), 20)
  }))
  const store = createBarStore({
    request, history: null, pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, asks }
}

async function keptPress(w, beforePress = () => {}) {
  const key1 = `${SYM}_1`
  w.store.registry.acquire(key1)
  w.store.network.start(key1, { priority: 'background' })   // the other holder
  const p = params()
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  h.rerender(p)
  expect(w.store.network.answered(key1), 'non-vacuous: the kept key answered').toBe(true)
  const answeredAt = w.store.network.answeredAt(key1)
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })      // 3 minutes: its later asks failed
  h.rerender(p)
  expect(w.store.network.answeredAt(key1), 'non-vacuous: no answer since').toBe(answeredAt)
  const q = { ...p, resolvedTf: '1', _barsTf: '1' }
  q._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: false, bars: h.result.current.bars }
  q._shownTfRef.current = { sym: SYM, tf: '5' }
  beforePress()
  const pressAt = Date.now()
  const asksBefore = w.asks.length
  h.rerender(q)
  return { h, q, pressAt, asksBefore }
}

describe('a press onto a KEPT copy (answered, behind the clock)', () => {
  it('KH1 held at first; with no answer within the bound its rows PAINT (candles), never the skeleton', async () => {
    const cfg = { okFrom: Infinity, lateMs: 200 }
    const w = keptWorld(cfg)
    const { h, q } = await keptPress(w)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    h.rerender(q)
    expect(h.result.current._tfSwitchHold, 'held: the copy is minutes behind').toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(TF_SWITCH_EMPTY_HOLD_MS + 200) })
    h.rerender(q)
    expect(h.result.current._tfSwitchHold, 'the bound released the hold').toBe(false)
    const b = h.result.current.bars
    expect(Array.isArray(b) && b.length > 0, 'the kept rows paint at the bound (never the skeleton)').toBe(true)
  })

  it("KH2 the press asks the kept key's tail at once: the hold is one round trip", async () => {
    const cfg = { okFrom: Infinity, lateMs: 200 }
    const w = keptWorld(cfg)
    const { h, q, pressAt, asksBefore } = await keptPress(w, () => { cfg.okFrom = Date.now() })
    let released = null
    for (let i = 0; i < 60 && released == null; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(25) })
      h.rerender(q)
      if (!h.result.current._tfSwitchHold) released = Date.now() - pressAt
    }
    const asked = w.asks.slice(asksBefore)
    expect(asked.length, 'the kept key was asked after the press').toBeGreaterThan(0)
    expect(asked[0] - pressAt, 'asked at once (not at its next poll)').toBeLessThan(400)
    expect(released, 'released by that answer, one round trip, well inside the bound').toBeLessThan(1000)
    const b = h.result.current.bars
    expect(Array.isArray(b) && b.length > 0).toBe(true)
  })
})
