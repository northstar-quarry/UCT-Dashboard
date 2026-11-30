// (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 2) THE CHART'S FIRST FRAME FROM A SAVED COPY, ARMED (data/barStore/earlyPaint.js).
// The lead's rule: a stale or short chart is a FAIL even with a badge. Through the real hook over a real store (the device
// test's harness: a fake device source, a server that answers when told to), the clock PINNED:
//   EH1 session, push OFF: a fresh device copy is NOT painted before the answer (nothing would apply the forming bar);
//       the answer paints once
//   EH1c (control) the same, unarmed: painted before the answer (today's behaviour)
//   EH2 session, push ON: painted before the answer, and the live tail's frame for the forming bucket reaches the chart
//       (the developing channel) before the answer
//   EH3 closed (18:00): a device copy complete through the close paints before the answer, whole (its last row included)
//   EH4 closed: a copy short of the close (through 15:00) is not painted; the answer paints
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { Suspense, use, startTransition, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices, fakeStream } from '../../data/barStore/testing/fakeFeeds'
import * as speed from '../../lib/chartSpeed'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'NEWB'
const DAY = 86400
const et = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000   // Wed 2026-11-18 (EST)
const px = (t) => { const i = (t / 60) % 31; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
/** `tf` buckets from `from` (unix s) whose END is at or before `upto`, closed. */
function rows(tf, from, upto) {
  const out = []
  for (let t = from; t + tf * 60 <= upto; t += tf * 60) out.push({ t, ...px(t) })
  return out
}
const session = (tf, open, close) => rows(tf, open, close)
const yday = (tf) => session(tf, et(9, 30) - DAY, et(16, 0) - DAY)

const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

/** The server's answer for `tf` at the clock: yesterday, today's PRE-MARKET bar (the key is shared by both sessions),
 *  today's closed buckets and the forming one. */
function answerFor(tf) {
  const now = Math.floor(Date.now() / 1000)
  const cur = Math.floor((now - et(9, 30)) / (tf * 60)) * tf * 60 + et(9, 30)
  const closed = [...yday(tf), { t: et(9, 0), ...px(et(9, 0)) }, ...rows(tf, et(9, 30), cur)]
  return {
    ticker: SYM, tf: String(tf), bars: closed, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:${tf}:eth-clock`,
    series_rev: now, history_rev: 1, verified_through: now - 2, complete_through: cur, tail_status: 'verified',
    developing: { t: cur, ...px(cur), rev: now },
  }
}

/** A store whose device holds `byTf[tf]` ({rows, through, formingT}) and whose server answers on `answerAll()`.
 *  `stream` + `pushEnabled`: the live push feed (off by default). */
function world(byTf, { stream = null, pushEnabled = () => false } = {}) {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve })))
  const hit = (t) => { const c = byTf[t]; return c ? { rows: c.rows, through: c.through, savedAt: c.through * 1000, formingT: c.formingT ?? null } : null }
  const device = { peek: vi.fn((s, t) => (s === SYM ? hit(t) : null)), read: vi.fn(async (s, t) => (s === SYM ? hit(t) : null)) }
  const store = createBarStore({
    request, device, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled, ...(stream ? { stream } : {}),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  const answerAll = () => {
    for (const r of pending.splice(0)) r.resolve(answerFor(Number(/[?&]tf=(\w+)/.exec(r.url)?.[1])))
  }
  return { store, device, request, answerAll }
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
async function mount(p) {
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await act(async () => { await vi.advanceTimersByTimeAsync(5) })
  h.rerender(p)
  return h
}
async function answered(w, h, p) {
  await act(async () => { w.answerAll(); await vi.advanceTimersByTimeAsync(50) })
  h.rerender(p)
}
const K = (tf) => keyOf({ sym: SYM, tf: String(tf) })

/** The device copy of `tf` joins the store with no chart on it (what a warm or a linked chart's prime does). */
async function joinDevice(w, tf) {
  await act(async () => { w.store.persist.hydrate(K(tf), { urgent: true }).catch(() => {}); await vi.advanceTimersByTimeAsync(5) })
}

const ARM = 'uct.boardSnapshot'
beforeEach(() => { vi.useFakeTimers(); localStorage.setItem(ARM, '1'); speed.__resetChartSpeedForTests() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); localStorage.removeItem(ARM); speed.__resetChartSpeedForTests() })
const FRESH_5 = () => {
  const d = px(et(10, 0))
  return { rows: [...yday(5), ...rows(5, et(9, 30), et(10, 0)), { t: et(10, 0), ...d }], through: et(10, 4), formingT: et(10, 0) }
}

/** The live tail has DELIVERED the forming bucket `t` before the chart mounts (a row the member had ahead on the push
 *  stream: store.watchLive): the feed is delivering the pair, and a developing frame of `t` (seeded or not) is merged. */
async function deliverBefore(w, stream, t, seeded) {
  await joinDevice(w, 5)                                                  // the row's saved copy is in the store (its warm)
  w.store.watchLive(K(5))
  stream.st.live.set(`${SYM}:5`, et(9, 30) * 1000)
  const d = px(t)
  await act(async () => {
    stream.emit(SYM, '5', { sym: SYM, tf: '5', t_s: t, bar: { t: t * 1000, ...d, final: false }, rev: 1, seeded })
    await vi.advanceTimersByTimeAsync(5)
  })
}

describe('step 2: a saved copy is a first frame only when provably complete', () => {
  it('EH1 session, push off: not painted before the answer; the answer paints once', async () => {
    vi.setSystemTime(et(10, 4, 30) * 1000)
    const w = world({ 5: FRESH_5() })
    const p = params()
    const h = await mount(p)
    expect(w.store.peek(K(5)).source).toBe('device')
    expect(h.result.current.bars).toBeNull()
    await answered(w, h, p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    expect(w.store.peek(K(5)).restSeen).toBe(true)
  })

  it('EH1c control, unarmed: the same copy paints before the answer', async () => {
    localStorage.removeItem(ARM)
    vi.setSystemTime(et(10, 4, 30) * 1000)
    world({ 5: FRESH_5() })
    const h = await mount(params())
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
  })

  it('EH2 session, push on: painted before the answer, and the forming bar is applied by the live tail', async () => {
    vi.setSystemTime(et(10, 4, 30) * 1000)
    const stream = fakeStream()
    const w = world({ 5: FRESH_5() }, { stream, pushEnabled: () => true })
    await deliverBefore(w, stream, et(10, 0), true)                      // a SEEDED frame of the forming bucket, merged
    const paint = vi.fn()
    const p = params({ _storeDevPaintRef: { current: paint } })
    const h = await mount(p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    expect(h.result.current.bars.at(-1).t).toBe(et(10, 0))             // whole: the forming bucket's row is in it
    const d = px(et(10, 0))
    vi.setSystemTime(et(10, 4, 50) * 1000)
    paint.mockClear()
    await act(async () => {
      stream.emit(SYM, '5', { sym: SYM, tf: '5', t_s: et(10, 0), bar: { t: et(10, 0) * 1000, o: d.o, h: d.h + 0.1, l: d.l, c: d.c + 0.05, v: d.v + 200, final: false }, rev: 2, seeded: true })
      await vi.advanceTimersByTimeAsync(50)
    })
    // the channel itself painted it (no re-render of the chart: a developing-only change)
    expect(w.store.peek(K(5)).restSeen).toBe(false)
    expect(paint).toHaveBeenCalled()
    expect(p._storeDevRef.current?.t).toBe(et(10, 0))
    expect(p._storeDevRef.current?.c).toBeCloseTo(d.c + 0.05)
  })

  it('EH5 a first frame proven and shown keeps its last candle when the bucket rolls before the answer', async () => {
    vi.setSystemTime(et(10, 4, 30) * 1000)
    const stream = fakeStream()
    const w = world({ 5: FRESH_5() }, { stream, pushEnabled: () => true })
    await deliverBefore(w, stream, et(10, 0), true)
    const p = params()
    const h = await mount(p)
    const shown = h.result.current.bars
    expect(shown?.length).toBeGreaterThan(0)
    vi.setSystemTime(et(10, 11, 5) * 1000)                              // past the next rolls, no answer, no frames
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })   // the store's status tick re-derives it
    h.rerender(p)
    expect(w.store.peek(K(5)).restSeen).toBe(false)
    expect(h.result.current.bars?.length).toBe(shown.length)                // still whole: never blanked, never short
  })

  it('EH-F2 session, push on but NOT delivered yet, the forming row 30 s old: not painted before the answer', async () => {
    vi.setSystemTime(et(10, 4, 30) * 1000)
    const w = world({ 5: FRESH_5() }, { stream: fakeStream(), pushEnabled: () => true })
    const p = params()
    const h = await mount(p)
    expect(h.result.current.bars).toBeNull()
    await answered(w, h, p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
  })

  it('EH-SEED (review of #3364, F2(i)) delivered, but the server said the frame is NOT seeded (its seed failed): not painted before the answer', async () => {
    vi.setSystemTime(et(10, 4, 30) * 1000)
    const stream = fakeStream()
    const w = world({ 5: FRESH_5() }, { stream, pushEnabled: () => true })
    await deliverBefore(w, stream, et(10, 0), false)
    expect(w.store.live.mergedFrame(K(5))).toEqual({ t: et(10, 0), seeded: false })   // merged, and unseeded
    const p = params()
    const h = await mount(p)
    expect(h.result.current.bars).toBeNull()
    await answered(w, h, p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
  })

  it('EH-N13 proven while PROVISIONAL (a thin name, closed: rows end 15:00, the device stamped through the 16:00 close): painted with its last candle, and a re-render after the first paint still paints whole', async () => {
    // (in session, a proven first frame now always holds a current forming bar (F2: a merged seeded frame, or a fresh
    // forming row), so its status reads context; the PROVISIONAL proven frame is the thin name's, judged by its rows)
    vi.setSystemTime(et(18, 0) * 1000)
    const all = [...yday(5), ...rows(5, et(9, 30), et(15, 0))]
    const w = world({ 5: { rows: all, through: et(16, 0) } })
    const p = params()
    const h = await mount(p)
    expect(w.store.peek(K(5)).status).toBe('provisional')
    expect(h.result.current.bars?.length).toBe(all.length)                 // never the stale context minus its last candle
    expect(h.result.current.bars.at(-1).t).toBe(et(14, 55))
    // the chart now has a frame on screen (StockChart writes these refs after painting): the sticky disjunct paints it
    p._shownTfRef = { current: { sym: SYM, tf: '5' } }
    p._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: false, bars: h.result.current.bars }
    h.rerender({ ...p })
    expect(w.store.peek(K(5)).restSeen).toBe(false)
    expect(h.result.current.bars?.length).toBe(all.length)
  })

  it('EH-F3 a custom timeframe (240 on 60m) is left out: not painted before the answer; control unarmed paints', async () => {
    vi.setSystemTime(et(18, 0) * 1000)
    const base = []
    for (let d = 1; d <= 14; d++) for (let h = 0; h < 6; h++) base.push({ t: et(9, 30) - d * DAY + h * 3600, ...px(et(9, 30) - d * DAY + h * 3600) })
    for (let h = 0; h < 6; h++) base.push({ t: et(9, 30) + h * 3600, ...px(et(9, 30) + h * 3600) })
    base.sort((a, b) => a.t - b.t)
    world({ 60: { rows: base, through: et(16, 0) } })
    const p = params({ resolvedTf: '240', _barsTf: '60', activeTfRef: { current: '240' } })
    const h = await mount(p)
    expect(h.result.current.bars).toBeNull()
    S.store?.dispose()
    localStorage.removeItem(ARM)
    world({ 60: { rows: base, through: et(16, 0) } })
    const h2 = await mount(params({ resolvedTf: '240', _barsTf: '60', activeTfRef: { current: '240' } }))
    expect(h2.result.current.bars?.length).toBeGreaterThan(0)
  })

  it('EH3 closed: a copy complete through the close paints before the answer, whole', async () => {
    vi.setSystemTime(et(18, 0) * 1000)
    const today = rows(5, et(9, 30), et(16, 0))
    const w = world({ 5: { rows: [...yday(5), ...today], through: et(16, 0) } })
    const h = await mount(params())
    expect(w.store.peek(K(5)).restSeen).toBe(false)
    expect(h.result.current.bars?.length).toBe(yday(5).length + today.length)
    expect(h.result.current.bars.at(-1).t).toBe(et(15, 55))
  })

  it('EH4 closed: a copy short of the close is not painted; the answer paints', async () => {
    vi.setSystemTime(et(18, 0) * 1000)
    const w = world({ 5: { rows: [...yday(5), ...rows(5, et(9, 30), et(15, 0))], through: et(15, 0) } })
    const p = params()
    const h = await mount(p)
    expect(h.result.current.bars).toBeNull()
    await answered(w, h, p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
  })
})
