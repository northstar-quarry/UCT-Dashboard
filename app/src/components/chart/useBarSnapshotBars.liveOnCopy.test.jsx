// (2026-12-30, ./liveOnCopy) A CHART DRAWN FROM THE DEVICE'S COPY, NO SERVER ANSWER YET: WHICH FORMING CANDLE IS IT HANDED?
// Through the real hook over a real store: a fake device, a fake live stream, a server that answers when told to.
//   LC1 (red before) the stream moves the copy's forming candle: the chart is handed the stream's candle, at once
//   LC2 (red before) a chart drawn hidden is handed the newest one in the task that shows it, and nothing while it is hidden
//   LC3 the first candle of a new bucket right behind a whole copy
//   LC4 never: the forming candle the copy itself brought, and one a price tick moved
//   LC5 never: a candle of another ticker or timeframe, or one older than the copy's newest
//   LC6 behind a gap of closed candles: the answer first, as before
//   LC7 on another price scale (a split overnight): the answer first, as before
//   LC8 the switch, and the live candle's own switch: the answer first, as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { ANSWER_FIRST_MS, LATER_FIRST_MS } from '../../data/barStore/liveFeed'
import { __resetLiveSoonForTests } from '../../data/barStore/liveSoonSwitch'
import { keyOf, DEV_SRC } from '../../data/barStore/types'
import { fakeCandle, fakePrices, fakeStream } from '../../data/barStore/testing/fakeFeeds'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { liveOnCopy, LIVE_ON_COPY_KEY, COPY_SCALE_BAND, __resetLiveOnCopyForTests } from './liveOnCopy'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, viewDevelopingOf, devFlushTakes } = await import('./useBarSnapshotBars')

const SYM = 'LIVX'
const DAY = 86400
const et = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000   // Wed 2026-11-18 (EST)
const px = (t) => { const i = (t / 60) % 31; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
/** `tf` buckets from `from` (unix s) whose END is at or before `upto`, closed. */
function rows(tf, from, upto) {
  const out = []
  for (let t = from; t + tf * 60 <= upto; t += tf * 60) out.push({ t, ...px(t) })
  return out
}
const yday = (tf) => rows(tf, et(9, 30) - DAY, et(16, 0) - DAY)
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}

let rev = 0   // the stream's count; an answer's candle carries the newest one
/** The server's answer for 5m at the clock: yesterday, today's closed buckets and the forming one (`dev`). */
function answer(dev, scale = 1) {
  const now = Math.floor(Date.now() / 1000)
  const cur = Math.floor((now - et(9, 30)) / 300) * 300 + et(9, 30)
  const of = (b) => ({ ...b, o: b.o * scale, h: b.h * scale, l: b.l * scale, c: b.c * scale })
  return {
    ticker: SYM, tf: '5', bars: [...yday(5), ...rows(5, et(9, 30), cur)].map(of), contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: `b1:${SYM}:5:eth-clock`, series_rev: now, history_rev: 1, verified_through: now - 2, complete_through: cur,
    tail_status: 'verified', developing: { t: cur, ...of(px(cur)), ...dev, rev },
  }
}

/** A store whose device holds `copy` ({rows, through, formingT}) of the 5m chart, with a live stream. */
function world(copy) {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve })))
  const hit = (s, t) => (s === SYM && String(t) === '5' ? { rows: copy.rows, through: copy.through, savedAt: copy.through * 1000, formingT: copy.formingT ?? null } : null)
  const device = { peek: vi.fn(hit), read: vi.fn(async (s, t) => hit(s, t)) }
  const stream = fakeStream(), candle = fakeCandle(), prices = fakePrices()
  const store = createBarStore({
    request, device, history: null, candle, prices, pushEnabled: () => true, stream,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, stream, candle, prices, answerWith: (body) => { for (const r of pending.splice(0)) r.resolve(body) } }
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
    _storeDevRef: ref(), _storeDevPaintRef: ref(), ...over,
  }
}
/** The chart, with every candle its paint was handed (`painted`). `vis`: the layer it sits on. */
async function mount(vis = null) {
  const painted = []
  const p = params()
  p._storeDevPaintRef.current = () => { if (p._storeDevRef.current) painted.push(p._storeDevRef.current) }
  const wrapper = vis ? ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider> : undefined
  const h = renderHook(() => useBarSnapshotBars(p), { wrapper })
  await act(async () => { await vi.advanceTimersByTimeAsync(5) })
  h.rerender()
  return { h, p, painted, now: () => p._storeDevRef.current ?? null }
}
const K = keyOf({ sym: SYM, tf: '5' })
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(40) })   // one flush of the channel
const frame = (t, b, o = {}) => ({ sym: SYM, tf: '5', t_s: t, bar: { t: t * 1000, ...b, final: o.final === true }, rev: ++rev, ...o })
const emit = async (w, t, b, o) => { await act(async () => { w.stream.emit(SYM, '5', frame(t, b, o)) }); await flush() }

/** 10:03:30, the device's copy forming at 10:00 (as of 10:03), on screen, no answer. */
const D0 = px(et(10, 0))
const FORMING = () => ({ rows: [...yday(5), ...rows(5, et(9, 30), et(10, 0)), { t: et(10, 0), ...D0 }], through: et(10, 3), formingT: et(10, 0) })
const LIVE = { o: D0.o, h: D0.h + 0.2, l: D0.l, c: D0.c + 0.17, v: D0.v + 40 }

const fresh = () => { try { localStorage.removeItem(LIVE_ON_COPY_KEY); localStorage.removeItem('uct.liveSoon') } catch { /* none */ } __resetLiveOnCopyForTests(); __resetLiveSoonForTests() }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(et(10, 3, 30) * 1000); rev = 0; fresh() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); fresh() })

describe('a chart drawn from the device\'s copy, before the server has answered', () => {
  it('LC1 (red before) is handed the stream\'s candle at once, and every later one', async () => {
    const w = world(FORMING())
    const c = await mount()
    expect(c.h.result.current.bars?.length, 'NON-VACUITY: the copy is on screen').toBeGreaterThan(0)
    expect(w.store.peek(K).restSeen, 'NON-VACUITY: no answer').toBe(false)
    expect(c.now(), 'nothing live yet').toBeNull()
    await emit(w, et(10, 0), LIVE)
    expect(c.now()).toMatchObject({ t: et(10, 0), ...LIVE })
    expect(c.painted.at(-1), 'and its paint was called').toMatchObject({ c: LIVE.c })
    await emit(w, et(10, 0), { ...LIVE, c: LIVE.c - 0.05 })
    expect(c.now()).toMatchObject({ t: et(10, 0), c: LIVE.c - 0.05 })
    expect(w.store.peek(K).restSeen).toBe(false)
    // the answer lands: it goes on from there
    await act(async () => { w.answerWith(answer({ o: LIVE.o, h: LIVE.h, l: LIVE.l, c: LIVE.c - 0.05, v: LIVE.v })); await vi.advanceTimersByTimeAsync(50) })
    c.h.rerender()
    expect(w.store.peek(K).restSeen).toBe(true)
    await emit(w, et(10, 0), { ...LIVE, c: LIVE.c + 0.03 })
    expect(c.now()).toMatchObject({ t: et(10, 0), c: LIVE.c + 0.03 })
  })

  it('LC2 (red before) drawn hidden: handed the newest one in the task that shows it, none before', async () => {
    const w = world(FORMING())
    const vis = createBoardVisibility({ layer: true })
    act(() => { vis.set('hidden') })
    const c = await mount(vis)
    expect(c.h.result.current.bars?.length, 'NON-VACUITY: the copy is drawn').toBeGreaterThan(0)
    await emit(w, et(10, 0), LIVE)
    await emit(w, et(10, 0), { ...LIVE, c: LIVE.c - 0.08 })
    expect(c.painted.filter((x) => x.c === LIVE.c || x.c === LIVE.c - 0.08), 'a hidden chart painted a tick').toHaveLength(0)
    act(() => { vis.set('visible') })
    expect(c.now(), 'the first frame shows an older price than the page holds').toMatchObject({ t: et(10, 0), c: LIVE.c - 0.08 })
    expect(c.painted.at(-1)).toMatchObject({ c: LIVE.c - 0.08 })
    expect(w.store.peek(K).restSeen).toBe(false)
  })

  it('LC3 the first candle of a new bucket, right behind a copy that is whole up to it', async () => {
    vi.setSystemTime(et(10, 5, 2) * 1000)
    const w = world({ rows: [...yday(5), ...rows(5, et(9, 30), et(10, 5))], through: et(10, 5) })
    const c = await mount()
    expect(w.store.peek(K)?.bars.at(-1).t, 'NON-VACUITY: whole up to 10:05').toBe(et(10, 0))
    const last = w.store.peek(K).bars.at(-1).c
    const B = { o: last, h: last + 0.05, l: last - 0.02, c: last + 0.04, v: 12 }
    await emit(w, et(10, 5), B)
    // (a chart whose own answer is on its way takes a LATER candle after it, or after ANSWER_FIRST_MS: data/barStore/liveFeed)
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_FIRST_MS + 50) })
    c.h.rerender()
    expect(w.store.peek(K).liveGapFrom ?? null, 'NON-VACUITY: nothing is missing').toBeNull()
    expect(w.store.peek(K).restSeen).toBe(false)
    expect(c.now()).toMatchObject({ t: et(10, 5), ...B })
  })

  it('LC4 never the forming candle the copy itself brought, nor one a price tick moved', async () => {
    const w = world(FORMING())
    w.stream.st.delivering = false                                     // the tick fallback is the live source
    const c = await mount()
    expect(w.store.peek(K).developing, 'NON-VACUITY: the copy brought one').toMatchObject({ t: et(10, 0), src: DEV_SRC.LOCAL })
    c.h.rerender()
    expect(c.now()).toBeNull()
    await act(async () => { w.candle.tick(SYM, D0.c + 0.3, et(10, 3, 31) * 1000) })
    await flush()
    c.h.rerender()
    expect(w.store.peek(K).developing.c, 'NON-VACUITY: the tick reached the store').toBe(D0.c + 0.3)
    expect(c.now()).toBeNull()
  })

  it('LC5 never a candle of another ticker or timeframe, nor one older than the copy\'s newest', async () => {
    const w = world(FORMING())
    const c = await mount()
    await act(async () => {
      w.stream.emit('OTHR', '5', { ...frame(et(10, 0), LIVE), sym: 'OTHR' })
      w.stream.emit(SYM, '15', { ...frame(et(10, 0), LIVE), tf: '15' })
      w.stream.emit(SYM, '5', { ...frame(et(10, 0), LIVE), sym: 'OTHR' })          // delivered on this pair, of another ticker
      w.stream.emit(SYM, '5', frame(et(9, 55), { ...px(et(9, 55)), c: 50.01 }))     // before the forming one
    })
    await flush()
    c.h.rerender()
    expect(c.now()).toBeNull()
    expect(w.store.peek(K).developing, 'the copy\'s own candle stands').toMatchObject({ t: et(10, 0), c: D0.c })
    // the same candle in a store entry of another key: not this chart's
    const s = w.store.getSnapshot(K)
    const dev = { t: et(10, 0), ...LIVE, src: DEV_SRC.PUSH }
    expect(devFlushTakes(s, { ...s, developing: dev }, K, w.store), 'CONTROL its own').toBe(true)
    expect(devFlushTakes(s, { ...s, developing: dev, key: `${SYM}_15` }, K, w.store)).toBe(false)
    expect(devFlushTakes({ ...s, key: `${SYM}_15` }, { ...s, developing: dev }, K, w.store)).toBe(false)
  })

  it('LC6 behind a gap of closed candles: the answer first', async () => {
    vi.setSystemTime(et(10, 4, 55) * 1000)
    const w = world({ rows: [...yday(5), ...rows(5, et(9, 30), et(10, 0)), { t: et(10, 0), ...D0 }], through: et(10, 4), formingT: et(10, 0) })
    const c = await mount()
    expect(c.h.result.current.bars?.length).toBeGreaterThan(0)
    vi.setSystemTime(et(10, 11, 2) * 1000)                             // 10:05 is missing
    const B = { o: 51, h: 51.2, l: 50.9, c: 51.1, v: 30 }
    await emit(w, et(10, 10), B)
    await act(async () => { await vi.advanceTimersByTimeAsync(LATER_FIRST_MS + 50) })
    c.h.rerender()
    expect(w.store.peek(K).developing, 'NON-VACUITY: it reached the store').toMatchObject({ t: et(10, 10), src: DEV_SRC.PUSH })
    expect(w.store.peek(K).liveGapFrom, 'NON-VACUITY: marked').toBe(et(10, 5))
    expect(c.now()).toBeNull()
    await act(async () => { w.answerWith(answer({ ...B })); await vi.advanceTimersByTimeAsync(50) })
    c.h.rerender()
    expect(c.now()).toMatchObject({ t: et(10, 10), c: B.c })
    expect(c.h.result.current.bars.some((b) => b.t === et(10, 5)), 'and the gap is closed').toBe(true)
  })

  it.each([['2 for 1', 0.5], ['3 for 2', 2 / 3], ['5 for 4', 0.8], ['1 for 10', 10]])('LC7 the copy on the old side of a split, %s: the answer first', async (_name, k) => {
    const w = world(FORMING())
    const c = await mount()
    const B = { o: LIVE.o * k, h: LIVE.h * k, l: LIVE.l * k, c: LIVE.c * k, v: LIVE.v }
    await emit(w, et(10, 0), B)
    expect(w.store.peek(K).developing.c, 'NON-VACUITY: it reached the store').toBeCloseTo(B.c, 9)
    expect(c.now()).toBeNull()
    await act(async () => { w.answerWith(answer({ ...B }, k)); await vi.advanceTimersByTimeAsync(50) })
    c.h.rerender()
    expect(c.now()?.c).toBeCloseTo(B.c, 9)
  })

  it.each([[LIVE_ON_COPY_KEY], ['uct.liveSoon']])('LC8 %s = 0: the answer first', async (key) => {
    localStorage.setItem(key, '0')
    __resetLiveOnCopyForTests(); __resetLiveSoonForTests()
    const w = world(FORMING())
    const c = await mount()
    await emit(w, et(10, 0), LIVE)
    expect(w.store.peek(K).developing.c, 'NON-VACUITY: it reached the store').toBe(LIVE.c)
    expect(c.now()).toBeNull()
    await act(async () => { w.answerWith(answer({ ...LIVE })); await vi.advanceTimersByTimeAsync(50) })
    c.h.rerender()
    expect(c.now()).toMatchObject({ c: LIVE.c })
  })
})

describe('liveOnCopy: which candle of an unanswered entry may be drawn', () => {
  const t = et(10, 0)
  const entry = (o = {}) => ({
    key: K, sym: SYM, tf: '5', bars: rows(5, et(9, 30), t), restSeen: false, devRev: 3, baseRev: 1,
    liveGapFrom: null, extGapFrom: null, localHoleFrom: null, pendingHistoryRev: null,
    developing: { t, ...LIVE, src: DEV_SRC.PUSH }, ...o,
  })
  const dev = (o) => entry({ developing: { ...entry().developing, ...o } })
  it('the stream\'s, and no other source\'s', () => {
    expect(liveOnCopy(entry())).toBe(true)
    expect(viewDevelopingOf(entry(), entry(), {})).toMatchObject({ t, c: LIVE.c, devRev: 3 })
    expect(viewDevelopingOf(entry(), entry(), { frozen: true }), 'a frozen view').toBeNull()
    for (const src of [DEV_SRC.LOCAL, DEV_SRC.TICK, DEV_SRC.SERVER]) expect(liveOnCopy(dev({ src })), src).toBe(false)
    expect(liveOnCopy(dev({ ticked: true })), 'a tick moved it').toBe(false)
    expect(liveOnCopy(dev({ provisional: true })), 'opened by a guess').toBe(false)
    expect(liveOnCopy(entry({ developing: null }))).toBe(false)
    expect(liveOnCopy(null)).toBe(false)
  })
  it('nothing missing before it, and a copy to draw it on', () => {
    for (const f of ['liveGapFrom', 'extGapFrom', 'localHoleFrom', 'pendingHistoryRev']) expect(liveOnCopy(entry({ [f]: et(9, 50) })), f).toBe(false)
    expect(liveOnCopy(entry({ bars: [] }))).toBe(false)
    expect(liveOnCopy(entry({ tf: 'D' })), 'a daily candle is folded into the server\'s').toBe(false)
  })
  it('within a tenth of the copy\'s last closed price, either way', () => {
    const last = entry().bars.at(-1).c
    for (const [k, yes] of [[1 + COPY_SCALE_BAND - 0.001, true], [1 - COPY_SCALE_BAND + 0.001, true], [1 + COPY_SCALE_BAND + 0.001, false], [1 - COPY_SCALE_BAND - 0.001, false]]) {
      expect(liveOnCopy(dev({ c: last * k })), String(k)).toBe(yes)
    }
  })
})
