// ⛔⛔ (2026-11-29, speed rig 46342483609, master A side, board zo-m1 zoomed out, STLD never seen) AN INTRADAY TIMEFRAME PRESS
// NEVER PAINTS A PAGE SHORT OF THE VIEW IT WILL SHOW. D -> 1m painted the 600-row tail page under the kept ~10,500-bar zoom
// (logical from -9,913, the view mostly empty), then the lake's depth grew it to 20,000 rows at +284 ms with a -56% price
// rescale: SHORT_PAINT + VISIBLE_CHANGE (reps 3 and 4). #3380 holds this for a press onto D / W / M (the deep sealed
// history, store.deepPending); this is the same view-short hold for a press onto an intraday key (native or custom),
// whose "more is coming" is the lake's depth (store.lakePending, woken by network.subscribeSettled).
// Through the real hook over a real store (fake server, fake lake, synthetic prices):
//   I1 (red first) D shown 300 bars across, 5m pressed: the server's tail page (today's session) lands while the lake's
//      depth is due: held; the lake's depth (covering 300 + lookback: 700 rows) paints, once
//   I2 bounded: a lake that never answers: held at most TF_SWITCH_EMPTY_HOLD_MS, then the rows held paint
//   I3 a CUSTOM timeframe (10m, base 5m): the same hold on its base key's lake depth
//   C1 CONTROL: no lake for the key (nothing more coming): the tail page paints at once
//   C2 CONTROL: a press whose rows already cover the view (the lake's depth held before the press): paints at once
// (follow-up of #3391, F1)
//   F5 the lake load REJECTS: no hold to the bound, the rows paint at once with the unavailable note (not busy)
//   F6 the lake slow, then lands: held, then the whole depth, no note
//   F7-F9 (review of #3391, b + the lead's delay rule) a FIRST paint (no press) short of the view: a lake landing at 300 ms
//      never shows the loading note; one still due at 1 s shows it (not before FIRST_NOTE_DELAY_MS); a rejected lake shows the
//      unavailable note at once
//   T1 (the #3388 warm trap) settled deep, trimmed below that after the last subscriber left, pressed back: the press's
//      subscribe STARTS a fresh lake load (history.olderBars asked again) and that load's settle ends the hold, painting
//      the reloaded depth once; never the 4 s bound
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createRegistry, DEFAULT_DEPTH_CAPS } from '../../data/barStore/registry'
import { ACTION } from '../../data/barStore/types'
import { LAKE_JOIN_WAIT_MS } from '../../data/barStore/prefetch'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { noteForcedCommit, clearForcedCommit } from '../../hooks/forcedCommit'


const S = vi.hoisted(() => ({ store: null, saved60: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
// (review of #6576 R2, F3) every need the hook asks, with the relax it passed: a pass-through spy, so LB6 rails the CALL SITE
const needCalls = vi.hoisted(() => [])
const needOut = vi.hoisted(() => [])
vi.mock('./paintLog', async (orig) => {
  const m = await orig()
  return { ...m, viewNeedOfSpan: (span, relax) => { needCalls.push(relax ?? null); const n = m.viewNeedOfSpan(span, relax); needOut.push(n); return n } }
})
const { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS, viewNeedRelaxOf } = await import('./useBarSnapshotBars')
const { viewNeedOfSpan } = await import('./paintLog')

const SYM = 'SIMH'
// the lake: the ten weekdays of November before the press day (EST throughout) and its closed buckets: ~800 5m rows
const LAKE_DAYS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13]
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
const ETH = { on: false, days: null }   // (FC7) the 5m answer carries both sessions' rows of five days: ~1,060 stored, ~420 drawn (`days`: LB1-LB3's own)
function answer(tfMin, nowMs) {
  const bars = []
  if (ETH.on && tfMin === 5) {
    const eth = (from, to) => { const out = []; for (let b = from; b < to; b += 300) { const a = agg(5, b, nowMs); if (a) out.push(a) } return out }
    for (const d of ETH.days || [8, 9, 10, 11, 12]) bars.push(...eth(utc(d, 9, 0) / 1000, OPEN(d)), ...dayBars(5, d, nowMs), ...eth(OPEN(d) + 390 * 60, utc(d, 25, 0) / 1000))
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
  for (const d of LAKE_DAYS) rows.push(...dayBars(tfMin, d, nowMs))
  return rows
}

const NO_IO = {
  memPeekEntry: (sym, tf) => (tf === '60' && S.saved60 ? { bars: S.saved60, savedAt: Date.now() - 60_000 } : null), idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

function world({ lakeDelayMs = 200, lake = true, lakeFail = false, caps = null, restDelayMs = 80, emptyTf = null, earlyTf = null, early = null, empty200Tf = null, noDataReason = undefined } = {}) {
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
    olderBars: vi.fn((key) => new Promise((resolve, reject) => {
      const tf = Number(String(key).split('_').pop()) || 60
      const ms = typeof lakeDelayMs === 'function' ? lakeDelayMs() : lakeDelayMs
      if (lakeFail) { setTimeout(() => reject(new Error('lake down')), ms); return }
      setTimeout(() => resolve({ bars: lakeRows(tf, Date.now()), exhausted: false }), ms)
    })),
    prime: () => {},
    hasSymbol: async () => true,
  } : null
  // (`caps`: a mutable depth-cap table, so a rail can trim an idle entry the way #3388's off-screen trim does)
  const registry = caps ? createRegistry({ ctx: () => ({ nowMs: Date.now() }), depthCaps: caps }) : undefined
  const store = createBarStore({
    request, history, pushEnabled: () => false, ...(registry ? { registry } : {}),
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




beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(SWITCH - 2000); S.saved60 = null; ETH.on = false; ETH.days = null; clearForcedCommit(SYM, '5') })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); S.saved60 = null })


const chartShowing = (width) => ({ current: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 200 - width, to: 200 }) }) } })
/** D on screen (a daily chart records no intraday on-screen source), then the press onto `tf`, `width` bars across */
async function pressFromDaily(h, p, tf, width) {
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  const q = { ...p, resolvedTf: tf, _barsTf: tf, _chartRef: chartShowing(width) }
  q._onScreenSrcRef.current = null
  q._shownTfRef.current = { sym: SYM, tf: 'D' }
  h.rerender(q)
  return q
}
/** step the clock, re-rendering, and note every non-empty set handed to the chart */
async function watch(h, q, ms, painted, step = 20) {
  for (let t = 0; t < ms; t += step) {
    await act(async () => { await vi.advanceTimersByTimeAsync(step) })
    h.rerender(q)
    const b = h.result.current.bars
    if (Array.isArray(b) && b.length && painted.at(-1) !== b.length) painted.push(b.length)
  }
}

describe('an intraday timeframe press never paints a page short of the view it will show', () => {
  it('I1 (red first) the tail page lands while the lake depth is due: held; the lake depth paints, once', async () => {
    world({ lakeDelayMs: 500, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, 300, painted)
    const K = S.store.registry.keys().find((k) => k.endsWith('_5')) || null
    expect(S.store.peek(K)?.bars?.length, 'the tail page landed (today only)').toBeGreaterThan(0)
    expect(S.store.peek(K)?.bars?.length).toBeLessThan(700)
    expect(painted, 'the tail page painted under a 300-bar view while the lake depth was due').toEqual([])
    expect(h.result.current._tfSwitchHold, 'the press is pending while the frame on screen is held').toBe(true)
    await watch(h, q, 1200, painted)
    expect(painted.length, `one paint, the covering one: ${JSON.stringify(painted)}`).toBe(1)
    expect(painted[0]).toBeGreaterThanOrEqual(700)
  })

  // (review of #3710, F1) the chart's own ask of the depth it is short of is a paint waiting: `awaited`, so the lake join
  // does not wait for input-quiet behind it (network.lakeSeed). The control: the ask is seen at all.
  it('I1b a chart short of its view while the depth is due asks the lake AWAITED, never as a background join', async () => {
    world({ lakeDelayMs: 500, restDelayMs: 80 })
    const asks = []
    const real = S.store.lakeSeed
    S.store.lakeSeed = (key, opts) => { asks.push({ key, awaited: opts?.awaited === true }); return real(key, opts) }
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    await watch(h, q, 300, [])
    const K = S.store.registry.keys().find((k) => k.endsWith('_5')) || null
    const mine = asks.filter((a) => a.key === K)
    expect(mine.length, 'CONTROL: the chart asked the lake for the key it is short of').toBeGreaterThan(0)
    expect(mine.filter((a) => !a.awaited), 'a short chart asked the lake as a background join').toEqual([])
  })

  // (review of #3710, the lead's ruling) ...on a SHOWN board only: a double buffer's shadow there is the next flip's paint
  // (awaited); a chart on a board that is itself hidden (a kept board) keeps the quiet background join
  for (const [name, mk, want] of [
    ['a shadow slot of the visible board asks AWAITED', () => { const board = createBoardVisibility({ layer: true }); const slot = createBoardVisibility({ layer: true, parent: board }); slot.set('hidden'); return slot }, true],
    ['a chart on a kept (hidden) board asks a background join', () => { const board = createBoardVisibility({ layer: true, kept: true }); board.set('hidden'); return createBoardVisibility({ layer: true, parent: board }) }, false],
    ['a chart on a board of a workspace that is away asks a background join', () => { const board = createBoardVisibility({ layer: true }); board.away = true; return createBoardVisibility({ layer: true, parent: board }) }, false],
  ]) {
    it(`I1c ${name}`, async () => {
      world({ lakeDelayMs: 500, restDelayMs: 80 })
      const asks = []
      const real = S.store.lakeSeed
      S.store.lakeSeed = (key, opts) => { asks.push({ key, awaited: opts?.awaited === true }); return real(key, opts) }
      const vis = mk()
      const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
      const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
      const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p, wrapper })
      const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
      await watch(h, q, 300, [])
      const K = S.store.registry.keys().find((k) => k.endsWith('_5')) || null
      // the chart's own ask is the last one for the key (the switch hold's earlier ask is awaited on every board)
      const mine = asks.filter((a) => a.key === K)
      expect(mine.length, 'CONTROL: the chart asked the lake').toBeGreaterThan(0)
      expect(mine.at(-1).awaited).toBe(want)
    })
  }

  it('I2 bounded: a lake that never answers: held at most TF_SWITCH_EMPTY_HOLD_MS, then the rows held paint', async () => {
    world({ lakeDelayMs: 60_000, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, TF_SWITCH_EMPTY_HOLD_MS - 300, painted, 100)
    expect(painted, 'released before the bound').toEqual([])
    await watch(h, q, 600, painted, 100)
    expect(painted.length, 'past the bound the held rows paint').toBe(1)
  })

  it('I3 a CUSTOM timeframe (10m, base 5m): held on the lake depth of its base key, then painted once', async () => {
    world({ lakeDelayMs: 500, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: false }, '10', 150)
    const painted = []
    await watch(h, q, 300, painted)
    expect(painted, 'the custom timeframe painted its base tail page while the lake depth was due').toEqual([])
    await watch(h, q, 1200, painted)
    expect(painted.length, JSON.stringify(painted)).toBe(1)
    // the lake's whole depth, resampled (~400 10m rows: less than the view's need, but nothing more is coming once it settled)
    expect(painted[0], 'the first custom frame holds the lake depth, not the tail page').toBeGreaterThan(300)
  })

  it('C1 CONTROL: no lake for the key (nothing more coming): the tail page paints at once', async () => {
    world({ lake: false, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, 300, painted)
    expect(painted.length).toBe(1)
  })

  it('C2 CONTROL: the lake depth already held before the press: paints at once', async () => {
    world({ lakeDelayMs: 50, restDelayMs: 80 })
    // the 5m key loaded (tail + lake) while another chart showed it, then the D chart, then the press
    const warm = params()
    const w = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: warm })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    const K5 = S.store.registry.keys().find((k) => k.endsWith('_5'))
    act(() => { S.store.lakeSeed(K5) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(S.store.peek(K5).bars.length, 'the lake depth is held before the press').toBeGreaterThanOrEqual(700)
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, 100, painted)
    expect(painted.length).toBe(1)
    expect(painted[0]).toBeGreaterThanOrEqual(700)
    w.unmount()
  })
  // ⛔ (follow-up of #3391, F1) A LAKE LOAD THAT FAILED IS NOT ONE STILL COMING: no hold to the bound, the rows paint at once
  // with the chart's unavailable note (`_historyUnavailable`), never busy
  it('F5 the lake rejects: no hold past the failure, the rows paint with the unavailable note, not busy', async () => {
    world({ lakeDelayMs: 400, lakeFail: true, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, 1000, painted)
    expect(painted.length, 'held to the bound for a lake load that failed').toBe(1)
    expect(h.result.current._tfSwitchHold).toBe(false)
    expect(h.result.current._historyPartial, 'busy after the lake failed').toBe(false)
    expect(h.result.current._historyUnavailable, 'a short page whose lake failed painted silently').toBe(painted[0])
  })
  it('F6 the lake slow, then lands: held, then the whole depth, and no note', async () => {
    world({ lakeDelayMs: 900, restDelayMs: 80 })
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const painted = []
    await watch(h, q, 600, painted)
    expect(painted).toEqual([])
    await watch(h, q, 1200, painted)
    expect(painted.length).toBe(1)
    expect(painted[0]).toBeGreaterThanOrEqual(700)
    expect(h.result.current._historyUnavailable).toBe(0)
    expect(h.result.current._historyPartial).toBe(false)
  })

  // ⛔ (follow-up of #3391, the #3388 warm trap) A KEY SETTLED DEEP, TRIMMED TO ITS CAP AFTER ITS LAST SUBSCRIBER LEFT (held now
  // less than it settled at: lakePending reads due again), PRESSED BACK: its subscribe starts a fresh lake load and that
  // load's settle ends the hold. Never the 4 s bound.
  it('T1 settled deep, trimmed below its settled depth after unsubscribe, pressed back: a fresh lake load starts, and its settle ends the hold', async () => {
    const caps = { ...DEFAULT_DEPTH_CAPS }
    let lakeMs = 50
    const { history } = world({ lakeDelayMs: () => lakeMs, restDelayMs: 80, caps })
    const warm = params()
    const w = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: warm })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    const K5 = S.store.registry.keys().find((k) => k.endsWith('_5'))
    const deep = S.store.peek(K5).bars.length
    expect(deep, 'the lake depth settled while shown').toBeGreaterThanOrEqual(700)
    expect(S.store.lakePending(K5)).toBe(false)
    w.unmount()                                                       // the last subscriber leaves
    caps['5'] = 500                                                   // ...and the off-screen trim takes it below its settled depth
    act(() => { const b0 = S.store.peek(K5).bars[0]; S.store.registry.dispatch(K5, { type: ACTION.LAKE_HIT, key: K5, payload: { sym: SYM, bars: [{ ...b0, t: b0.t - 300 }, b0] } }) })   // (any change: the trim is finalize's)
    caps['5'] = DEFAULT_DEPTH_CAPS['5']                               // (#3388: a shown key is never trimmed again)
    expect(S.store.peek(K5).bars.length, 'trimmed').toBe(500)
    expect(S.store.lakePending(K5), 'non-vacuity: the trimmed key reads due again').toBe(true)
    lakeMs = 400
    const loads = (k) => history.olderBars.mock.calls.filter(([key]) => key === k).length
    // which load: the subscribe's FRESH lake load (network.lakeSeed: asks the newest rows, `beforeT` past now) or the chart's
    // SCROLL-BACK window (network._lakeScrollJob, the depth the chart asks of an entry shallower than it: `beforeT` = the
    // held oldest bar). Both read history.olderBars.
    const kinds = (k, from) => history.olderBars.mock.calls.slice(from).filter(([key]) => key === k).map(([, beforeT]) => (beforeT * 1000 > Date.now() - 60_000 ? 'fresh' : 'scroll'))
    const before = loads(K5)
    const allBefore = history.olderBars.mock.calls.length
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    const held0 = S.store.peek(K5).bars.length
    const painted = []
    const t0 = Date.now()
    let at = null
    for (let t = 0; t < 1500 && at == null; t += 20) {
      await act(async () => { await vi.advanceTimersByTimeAsync(20) })
      h.rerender(q)
      const b = h.result.current.bars
      if (Array.isArray(b) && b.length) { painted.push(b.length); at = Date.now() - t0 }
    }
    expect(held0, 'non-vacuity: still trimmed at the press').toBe(500)
    expect(loads(K5), 'the press back started no lake load: a hold on the trimmed key could only end at the 4 s bound').toBeGreaterThan(before)
    // ⛔ the press's own fresh load, not only the scroll-back window: the scroll-back alone also deepens the trimmed entry
    // (so a hold would still end), but it is not what ends a hold when the chart asks no deeper depth
    expect(kinds(K5, allBefore), 'the press back started no FRESH lake load (only the scroll-back window read the lake)').toContain('fresh')
    expect(at, 'the hold did not end on the settle of the load').not.toBeNull()
    expect(at, 'the hold outlived the load (400 ms)').toBeLessThan(1000)
    expect(painted[0], 'the first paint is the reloaded depth, not the trimmed 500').toBeGreaterThanOrEqual(700)
  })
  // ⛔ (review of #3391, b) ANY FIRST PAINT of an intraday key (a symbol switch, a mount: no press), short of the view, not done.
  // (lead's rule) "Loading full history…" ('first') only once the lake is STILL due FIRST_NOTE_DELAY_MS after the paint: a
  // normal lake landing inside it never flashes a note; a failed load shows the unavailable note at once
  // (`from`: the symbol on screen before, a SWITCH; null: a first load. `forced`: the hand-off's clock forced it, ms left)
  async function firstPaint(lakeDelayMs, { lakeFail = false, ms = 1600, from = null, forced = null, whole = false, width = 300 } = {}) {
    world({ lakeDelayMs, lakeFail, restDelayMs: 80 })
    if (whole) vi.spyOn(S.store.persist, 'deviceRthWhole').mockReturnValue(true)
    if (forced != null) noteForcedCommit(SYM, '5', Date.now() + forced)
    const p = params({ _chartRef: chartShowing(width), _shownTfRef: { current: from ? { sym: from, tf: '5' } : null } })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const seen = []
    let paintedAt = null
    let firstRows = 0
    for (let t = 0; t < ms; t += 20) {
      await act(async () => { await vi.advanceTimersByTimeAsync(20) })
      h.rerender(p)
      const r = h.result.current
      if (paintedAt == null && r.bars?.length) { paintedAt = t; firstRows = r.bars.length; if (p._shownTfRef.current) p._shownTfRef.current = { sym: SYM, tf: '5' } }
      const st = r.bars?.length ? (r._historyUnavailable ? 'unavailable' : r._historyPartial || 'none') : 'blank'
      if (seen.at(-1)?.st !== st) seen.push({ st, at: t })
    }
    return { seen, paintedAt, firstRows, states: seen.map((x) => x.st) }
  }
  it('F7 the lake lands at 300 ms (a normal load): never the loading note', async () => {
    const { states } = await firstPaint(300)
    expect(states, 'the note flashed on a normal lake load').not.toContain('first')
    expect(states).not.toContain('unavailable')
  })
  it('F8 the lake still due 1 s after a short first paint: the loading note, not before the delay', async () => {
    const { FIRST_NOTE_DELAY_MS } = await import('./useBarSnapshotBars')
    const { seen, paintedAt, states } = await firstPaint(5000, { ms: 1400 })
    expect(states, 'a short first paint still due at 1 s read as complete').toContain('first')
    const at = seen.find((x) => x.st === 'first').at
    expect(at - paintedAt, 'the note before the delay').toBeGreaterThanOrEqual(FIRST_NOTE_DELAY_MS - 20)
  })
  // ⛔⛔ (2026-12-09, review of #4483) A SWITCH THE HAND-OFF'S CLOCK FORCED: no short candles before that ONE clock ends
  // (hooks/forcedCommit), then the held rows with the note at once. A first load, and a switch nothing forced, as before.
  it('FC1 chain-forced, the lake lands inside the clock: the first candles ARE the covering depth', async () => {
    const { paintedAt, firstRows, states } = await firstPaint(1500, { ms: 2400, from: 'OLD', forced: 3000 })
    expect(paintedAt, 'non-vacuity: it painted').not.toBeNull()
    expect(paintedAt, 'short candles before the lake landed').toBeGreaterThanOrEqual(1500 - 20)
    expect(firstRows, 'short of the 300-bar view (700 rows)').toBeGreaterThanOrEqual(700)
    expect(states).not.toContain('first')
  })
  it('FC2 chain-forced, the lake still out at the end of the clock: the held rows then, the note with them, no second wait', async () => {
    const { paintedAt, seen } = await firstPaint(9000, { ms: 2400, from: 'OLD', forced: 1000 })
    expect(paintedAt).toBeGreaterThanOrEqual(1000 - 20)
    expect(paintedAt, 'a second wait after the clock').toBeLessThanOrEqual(1060)
    expect(seen[1].st, 'short candles with no note').toBe('first')
  })
  it("FC3 forced at its own 4 s ('hang', the clock already over): the held rows at once, with the note", async () => {
    const { paintedAt, seen } = await firstPaint(9000, { ms: 600, from: 'OLD', forced: 0 })
    expect(paintedAt, 'the clock was over: it waited again').toBeLessThan(200)
    expect(seen[1].st, 'short candles with no note').toBe('first')
  })
  it('FC4 CONTROL a FIRST LOAD is never held, and its note keeps its delay', async () => {
    const { paintedAt, seen } = await firstPaint(9000, { ms: 600, forced: 3000 })
    expect(paintedAt, 'a first load waited for the lake').toBeLessThan(200)
    expect(seen[1].st).toBe('none')
  })
  it('FC5 CONTROL a switch nothing forced is never held, and its note keeps its delay', async () => {
    const { paintedAt, seen } = await firstPaint(9000, { ms: 600, from: 'OLD' })
    expect(paintedAt).toBeLessThan(200)
    expect(seen[1].st).toBe('none')
  })
  it('FC6 a thin name whose device copy is its whole series: never held', async () => {
    const { paintedAt, firstRows } = await firstPaint(9000, { ms: 600, from: 'OLD', forced: 3000, whole: true })
    expect(firstRows, 'non-vacuity: short of the 700-row view').toBeLessThan(700)
    expect(paintedAt).toBeLessThan(200)
  })
  it('FC7 more rows stored than the view needs, fewer drawn: the note is up from the first candle until the depth lands', async () => {
    ETH.on = true
    const { paintedAt, firstRows, seen } = await firstPaint(1500, { ms: 2600, from: 'OLD', forced: 0, width: 180 })
    expect(firstRows, 'non-vacuity: more stored rows than the 600-row need').toBeGreaterThan(600)
    expect(paintedAt).toBeLessThan(200)
    expect(seen.map((x) => x.st), 'counted the stored rows, not the drawn ones').toEqual(['blank', 'first', 'none'])
    expect(seen[2].at, 'the note left before the depth landed').toBeGreaterThanOrEqual(1400)
  })
  // ⭐ (2026-12-26, the rig's R5: `hold prep:short:561/600`) THE CHART ASKS THE SWITCH'S OWN NEED. A narrow view whose drawing
  // reads at most VIEW_LOOKBACK_ROWS back of its left edge (`historyLookback`, StockChart's chart/historyLookback) needs its width
  // plus 400 rows, and two whole sessions (paintLog viewNeedOfSpan `relax`), not the 600-row floor: the hand-off shows such a
  // switch at once, and the chart must not then call the same rows short. The FC7 world over six weekday sessions (496 drawn 5m
  // rows: 6 x 78 and today's 28) under the 5m default view, 78 bars across: the floor (600) calls them short, the known
  // lookback (need 478) does not.
  async function relaxPaint(historyLookback, over = {}) {
    ETH.on = true
    ETH.days = [5, 6, 9, 10, 11, 12]
    world({ lakeDelayMs: 1500, restDelayMs: 80 })
    noteForcedCommit(SYM, '5', Date.now())
    const p = params({ _chartRef: chartShowing(78), _shownTfRef: { current: { sym: 'OLD', tf: '5' } }, historyLookback, ...over })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const seen = []
    let rows = 0
    for (let t = 0; t < 1000; t += 20) {
      await act(async () => { await vi.advanceTimersByTimeAsync(20) })
      h.rerender(p)
      const r = h.result.current
      if (!rows && r.bars?.length) { rows = r.bars.length; p._shownTfRef.current = { sym: SYM, tf: '5' } }
      const st = r.bars?.length ? (r._historyUnavailable ? 'unavailable' : r._historyPartial || 'none') : 'blank'
      if (seen.at(-1) !== st) seen.push(st)
    }
    return { seen, rows }
  }
  it('LB1 a known lookback (252: HVC) under a 78-bar view: the 496 drawn rows cover it, no note while the lake is due', async () => {
    const { seen, rows } = await relaxPaint(252)
    expect(rows, 'non-vacuity: it painted').toBeGreaterThan(0)
    expect(seen, 'the chart called a covering first paint short').toEqual(['blank', 'none'])
  })
  it('LB2 CONTROL an unknown lookback (null): the 600-row floor, the same rows are short (the note, as FC7)', async () => {
    const { seen } = await relaxPaint(null)
    expect(seen).toEqual(['blank', 'first'])
  })
  it('LB3 CONTROL a lookback over VIEW_LOOKBACK_ROWS (401): the floor stands', async () => {
    const { seen } = await relaxPaint(401)
    expect(seen).toEqual(['blank', 'first'])
  })
  // (review of #6576, F3) the relax is never taken at a date or in a replay: the hook hands viewNeedOfSpan no `relax` there,
  // so the same 78-bar 5m view with the same known lookback asks the 600-row floor
  it('LB4 a dated view or a replay: no relax, the 600-row floor stands for the same known lookback', () => {
    const live = viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252 })
    expect(viewNeedOfSpan(78, live), 'NON-VACUITY: live, the known lookback relaxes the floor').toBe(478)
    expect(viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252, viewWindow: { to: SWITCH / 1000 } })).toBeNull()
    expect(viewNeedOfSpan(78, viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252, viewWindow: { to: SWITCH / 1000 } }))).toBe(600)
    expect(viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252, replayCutoff: '2026-03-10' })).toBeNull()
    expect(viewNeedOfSpan(78, viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252, replayCutoff: '2026-03-10' }))).toBe(600)
  })
  // (review of #6576 R2, F-A) the chart's own rule counts its symbol's day: a coin trades 24 hours (two 5m days are 576 rows,
  // and the previous day's lines read the whole day before the newest from the held rows); an equity's widest day is 04:00-20:00
  it('LB5 the session counted is the symbol\'s: a coin 5m view 65 across asks 576, an equity 465', () => {
    const coin = viewNeedRelaxOf({ allDaySession: true, resolvedTf: '5', historyLookback: 252 })
    expect(coin.session).toBe('allDay')
    expect(viewNeedOfSpan(65, coin)).toBe(576)
    const eq = viewNeedRelaxOf({ resolvedTf: '5', historyLookback: 252 })
    expect(eq.session).toBe('extended')
    expect(viewNeedOfSpan(65, eq)).toBe(465)
    expect(viewNeedOfSpan(65, { tf: '60', lookback: 252, session: 'allDay' }), '60m: two coin days are 48 rows').toBe(465)
    expect(viewNeedOfSpan(65, { tf: '5', lookback: 252, session: 'nope' }), 'an unknown kind: the floor').toBe(600)
  })
  // (review of #6576 R2, F3) THE CALL SITE: the hook itself, at a date or in a replay, hands viewNeedOfSpan no relax
  it('LB6 the hook at a dated view or in a replay passes no relax; live it does (the same chart and lookback)', async () => {
    needCalls.length = 0
    await relaxPaint(252)
    expect(needCalls.length, 'NON-VACUITY: the live hook asked a need').toBeGreaterThan(0)
    expect(needCalls.some((r) => r && r.lookback === 252), 'NON-VACUITY: live, the relax is passed').toBe(true)
    S.store?.dispose()
    needCalls.length = 0
    await relaxPaint(252, { viewWindow: { to: Math.floor(SWITCH / 1000) } })
    expect(needCalls.length, 'NON-VACUITY: a dated view: the hook asked a need').toBeGreaterThan(0)
    expect(needCalls.filter(Boolean), 'a dated view: the hook passed a relax').toEqual([])
    // a replay: the intraday short rules skip a replay altogether (`!replayCutoff` on _intraSwitch / _firstIntra / the
    // lake's switch), so the hook asks no need at all; viewNeedRelaxOf's replay exclusion is the second line (LB4)
    S.store?.dispose()
    needCalls.length = 0
    await relaxPaint(252, { replayCutoff: '2026-03-12' })
    expect(needCalls.filter(Boolean), 'a replay: the hook passed a relax').toEqual([])
  })
  // (review of #6576 R3, N1) THE CHART'S OWN TIMEFRAME PRESS ONTO 5m, at the hook: a chart whose rows are a 24-hour day
  // (`allDaySession`, StockChart roundTheClock: a coin, or a host-marked 24-hour symbol; the hook reads only that flag, not
  // the symbol's shape, so this world's symbol stands in: a pair-shaped name reads another store path here) asks two whole 24-hour days (576) under a 65-bar view, never width + 400
  // (465), so its previous-day lines are never drawn from a partly held day; the same press on an equity asks 465
  async function pressCoin(sym, allDaySession) {
    ETH.on = true
    ETH.days = [5, 6, 9, 10, 11, 12]
    world({ lakeDelayMs: 1500, restDelayMs: 80 })
    const p = params({ sym, resolvedTf: 'D', _barsTf: 'D', isIntraday: false, historyLookback: 252, allDaySession })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    const q = { ...p, isIntraday: true, resolvedTf: '5', _barsTf: '5', _chartRef: chartShowing(65) }
    q._onScreenSrcRef.current = null
    q._shownTfRef.current = { sym, tf: 'D' }
    needCalls.length = 0
    needOut.length = 0
    h.rerender(q)
    const painted = []
    await watch(h, q, 1400, painted)
    const needs = [...new Set(needOut)]
    h.unmount()
    return { painted, needs }
  }
  it('LB7 a coin 5m press, 65 across: the chart asks 576 (two 24-hour days), an equity 465', async () => {
    const coin = await pressCoin(SYM, true)
    expect(coin.needs, 'NON-VACUITY: the coin press asked a need').not.toEqual([])
    expect(coin.needs, 'the coin press asked width + 400, not two 24-hour days').toEqual([576])
    S.store?.dispose()
    const eq = await pressCoin(SYM, false)
    expect(eq.needs, 'NON-VACUITY: the equity press asked width + 400').toEqual([465])
  })
  it('F9 the lake rejects (600 ms): the unavailable note at once, never the loading note', async () => {
    const { seen, states } = await firstPaint(600, { lakeFail: true })
    expect(states, 'the loading note before a failure').not.toContain('first')
    expect(states.at(-1), 'the rejected lake left a silent short chart').toBe('unavailable')
    expect(seen.find((x) => x.st === 'unavailable').at, 'the unavailable note waited').toBeLessThan(600 + 200)
  })

  // ⭐ (2026-12-04, production: 38-46 /api/hist requests a click) the double buffer's shadow, moved to a row at its press,
  // paints that row's page short of the view and asks the lake itself: the pieces its view draws (prefetch lakeForView),
  // never the whole depth for a row the member may be passing through. A timeframe press asks the whole depth, as before.
  const lakeAsks = () => {
    const asks = []
    const real = S.store.lakeSeed
    S.store.lakeSeed = (key, opts) => { asks.push({ key, awaited: opts?.awaited === true, bars: opts?.bars ?? 0 }); return real(key, opts) }
    return asks
  }
  it('F10 the first paint of a shadow slot short of its view asks the pieces its view draws, not the whole depth', async () => {
    const { lakeTargetBars } = await import('../../utils/historyPrepend')
    world({ lakeDelayMs: 500, restDelayMs: 80 })
    const asks = lakeAsks()
    const board = createBoardVisibility({ layer: true })
    const slot = createBoardVisibility({ layer: true, parent: board })
    slot.set('hidden')
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={slot}>{children}</BoardVisibilityContext.Provider>
    const p = params({ _chartRef: chartShowing(300) })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p, wrapper })
    for (let t = 0; t < 400; t += 20) { await act(async () => { await vi.advanceTimersByTimeAsync(20) }); h.rerender(p) }
    expect(h.result.current.bars?.length, 'NON-VACUITY: the shadow painted its page').toBeGreaterThan(0)
    expect(asks.length, 'NON-VACUITY: the chart short of its view asked the lake').toBeGreaterThan(0)
    for (const a of asks) {
      expect(a.awaited, 'the shadow of a shown board asks awaited (#3710)').toBe(true)
      expect(a.bars, 'a first paint asked the whole depth').toBeGreaterThan(0)
      expect(a.bars, 'a first paint asked the whole depth').toBeLessThan(lakeTargetBars('5') / 4)
    }
  })
  it('F11 CONTROL a timeframe press short of its view asks the whole depth, as before', async () => {
    world({ lakeDelayMs: 500, restDelayMs: 80 })
    const asks = lakeAsks()
    const p = params({ resolvedTf: 'D', _barsTf: 'D', isIntraday: false })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    const q = await pressFromDaily(h, { ...p, isIntraday: true }, '5', 300)
    await watch(h, q, 300, [])
    expect(asks.length, 'NON-VACUITY: the press asked the lake').toBeGreaterThan(0)
    expect(asks.filter((a) => a.bars > 0), 'a timeframe press was bounded to a first frame').toEqual([])
  })
})
