// (review of #3187, F1) AN EXTENDED / REGULAR HOURS PRESS NEVER PAINTS A SHORT SESSION, through the real hook over a real
// store (createBarStore with fake feeds and a fake server that answers each session its own way).
//   S1 post-market (17:30 ET), the key held in the regular session: the server's regular answer ends at 16:00. The press to
//      extended hours keeps the frame on screen (no bars handed over, the switch hold on), asks the key ONCE in the
//      extended session, and paints when that answer lands; no frame in between is the 16:00 rows under the extended view.
//   S2 in session (10:02 ET), the held rows reach the forming bucket: the press paints at once and asks nothing.
//   S3 the extended answer never comes: past SESSION_SWITCH_HOLD_MS the rows held paint (the chart's own stale state).
//   S4 back to the regular hours from the extended rows: they reach the regular frontier, so it paints at once.
//   S5 (re-review, S1) the extended stream's first frame (a 17:30 developing bar) lands before the answer: the hold stays
//      (contiguity: the CLOSED rows must reach the last closed extended bucket; a developing bar proves nothing)
//   S6 (re-review, S2) the extended request fails (503 warming): the hold stays to its bound (an error is no answer)
//   S7 (re-review, S3) past the bound the rows paint with the regular verdict withheld (tail_status / verified_through
//      null until the key answers in the extended session), so the chart judges them behind the extended frontier
//   S8 a kick that rides a regular request already in flight brings no extended answer: the hold runs to its bound, and
//      the key's next request asks the extended session
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { fakeCandle, fakePrices, fakeStream } from '../../data/barStore/testing/fakeFeeds'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, SESSION_SWITCH_HOLD_MS } = await import('./useBarSnapshotBars')

const SYM = 'SIMS'
const utc = (h, m) => Date.UTC(2026, 10, 10, h, m)          // Tue 2026-11-10, EST (UTC-5)
const PRE = utc(9, 0) / 1000                                // 04:00 ET
const OPEN = utc(14, 30) / 1000                             // 09:30 ET
const CLOSE = utc(21, 0) / 1000                             // 16:00 ET

/** The server: 5m rows; a regular-session ask ends at the close (its frontier), an extended one runs to now. */
function answer(url, nowMs, { forming = false } = {}) {
  const eth = /[?&]session=eth\b/.test(url)
  const nowS = Math.floor(nowMs / 1000)
  const from = eth ? PRE : OPEN
  const end = eth ? nowS : Math.min(nowS, CLOSE)
  const bars = []
  for (let b = from; b + 300 <= end; b += 300) bars.push({ t: b, o: 100 + (b % 11) / 10, h: 102, l: 98, c: 100.5, v: 10 })
  const fb = Math.floor(nowS / 300) * 300
  if (forming && fb + 300 > nowS && fb < end + 300) bars.push({ t: fb, o: 100, h: 101, l: 99, c: 100, v: 1 })
  return {
    bars, contract: 1, grid: 'eth-clock', session: eth ? 'eth' : 'rth', cache_key: `b1:${SYM}:5:eth-clock`, series_rev: nowMs,
    history_rev: 1, verified_through: end, complete_through: bars.length ? Math.min(bars.at(-1).t + 300, end) : null, developing: null,
    tail_status: 'verified',
  }
}
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}
function world({ ethNever = false, forming = false, ethFails = false, delay = () => 120 } = {}) {
  const request = vi.fn((url) => new Promise((resolve, reject) => {
    const eth = /session=eth/.test(String(url))
    if (ethNever && eth) return
    setTimeout(() => (ethFails && eth
      ? reject(Object.assign(new Error('503'), { status: 503, warming: true }))
      : resolve(answer(String(url), Date.now(), { forming }))), delay(String(url)))
  }))
  const stream = fakeStream()
  const store = createBarStore({
    request, stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history: null,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, request, stream }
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
const ethAsks = (w) => w.request.mock.calls.filter(([u]) => /session=eth/.test(String(u))).length
const lastT = (bars) => (bars?.length ? bars.at(-1).t : null)

/** Mount in `startExt`, let its answer land, then press to the other session the way StockChart does (the series on
 *  screen is the shown session's). */
async function mountAndPress(w, { startExt = false } = {}) {
  let p = params({ showExtended: startExt, _sessQ: startExt ? '&session=eth' : '&session=rth' })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  for (let i = 0; i < 10; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(100) }); h.rerender(p) }
  const shown = h.result.current.bars
  p._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: startExt, bars: shown }
  p = { ...p, showExtended: !startExt, _sessQ: !startExt ? '&session=eth' : '&session=rth' }
  h.rerender(p)
  return { h, p, shown }
}

describe('an Extended / Regular hours press never paints a short session', () => {
  afterEach(() => { vi.useRealTimers(); S.store = null })

  it('S1 post-market, regular rows end at 16:00: hold, one extended ask, paint on its answer, never the short rows', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))   // 17:30 ET
    const w = world()
    const { h, p, shown } = await mountAndPress(w)
    expect(lastT(shown)).toBe(CLOSE - 300)                 // the regular chart on screen ends at 15:55
    expect(h.result.current.bars).toBeNull()
    expect(h.result.current._tfSwitchHold).toBe(true)
    const seen = []
    for (let i = 0; i < 20; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      h.rerender(p)
      seen.push(lastT(h.result.current.bars))
    }
    expect(ethAsks(w)).toBe(1)
    const painted = seen.filter((t) => t != null)
    expect(painted.length).toBeGreaterThan(0)
    // every painted frame reaches the extended frontier (the bucket closed before 17:30), never the 16:00 rows
    for (const t of painted) expect(t).toBe(utc(22, 25) / 1000)
  })

  it('S2 in session the regular rows reach the forming bucket: the press paints at once and asks nothing', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(15, 2))   // 10:02 ET
    const w = world({ forming: true })
    const { h } = await mountAndPress(w)
    const before = w.request.mock.calls.length
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    expect(h.result.current._tfSwitchHold).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(w.request.mock.calls.length).toBe(before)
  })

  it('S3 the extended answer never comes: past the bound, the rows held paint', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    const w = world({ ethNever: true })
    const { h, p } = await mountAndPress(w)
    expect(h.result.current.bars).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_SWITCH_HOLD_MS - 50) })
    h.rerender(p)
    expect(h.result.current.bars).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    h.rerender(p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
  })

  it('S4 back to the regular hours from the extended rows: paints at once', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    const w = world()
    const { h } = await mountAndPress(w, { startExt: true })
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    expect(h.result.current._tfSwitchHold).toBe(false)
  })

  it('S5 the extended stream writes a 17:30 developing bar before the answer: the hold stays', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    const w = world({ delay: (u) => (/session=eth/.test(u) ? 600 : 120) })
    const { h, p } = await mountAndPress(w)
    expect(h.result.current.bars).toBeNull()
    const t = utc(22, 30) / 1000
    w.stream.emit(SYM, '5', { sym: SYM, tf: '5', t_s: t, rev: 1, final: false, bar: { t: t * 1000, o: 100, h: 100.2, l: 99.9, c: 100.1, v: 3 } })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    h.rerender(p)
    expect(S.store.getSnapshot(`${SYM}_5`).developing?.t).toBe(t)   // the frame landed
    expect(h.result.current.bars).toBeNull()                         // and the 16:00 rows are still not painted
    for (let i = 0; i < 20; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(50) }); h.rerender(p) }
    expect(lastT(h.result.current.bars)).toBeGreaterThanOrEqual(utc(22, 25) / 1000)
  })

  it('S6 the extended request fails (503 warming): the hold stays to its bound, never released onto the short rows', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    const w = world({ ethFails: true })
    const { h, p } = await mountAndPress(w)
    for (let i = 0; i < 10; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(50) }); h.rerender(p) }
    expect(ethAsks(w)).toBeGreaterThan(0)
    expect(h.result.current.bars).toBeNull()
  })

  it('S7 past the bound the rows paint with the regular verdict withheld; the extended answer restores a verdict', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    const w = world({ ethNever: true })
    const { h, p } = await mountAndPress(w)
    expect(h.result.current.data?.tail_status).toBe(null)
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_SWITCH_HOLD_MS + 50) })
    h.rerender(p)
    expect(lastT(h.result.current.bars)).toBe(CLOSE - 300)
    // the chart now shows the extended view: what it has on screen says so, and the verdict stays withheld
    p._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: true, bars: h.result.current.bars }
    h.rerender({ ...p })
    expect(h.result.current.data?.tail_status).toBe(null)
    expect(h.result.current.data?.verified_through).toBe(null)
  })

  it('S8 a kick riding a regular request in flight brings no extended answer: hold to the bound, next ask extended', async () => {
    vi.useFakeTimers(); vi.setSystemTime(utc(22, 30))
    let n = 0
    const w = world({ delay: () => (++n === 2 ? SESSION_SWITCH_HOLD_MS + 500 : 120) })
    let p = params({ showExtended: false, _sessQ: '&session=rth' })
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    for (let i = 0; i < 10; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(100) }); h.rerender(p) }
    S.store.network.kick(`${SYM}_5`, { abort: true })               // a regular request now in flight (the slow one)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(w.request.mock.calls.length).toBe(2)
    p._onScreenSrcRef.current = { sym: SYM, tf: '5', ext: false, bars: h.result.current.bars }
    p = { ...p, showExtended: true, _sessQ: '&session=eth' }
    h.rerender(p)
    for (let i = 0; i < 8; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(100) }); h.rerender(p) }
    expect(ethAsks(w)).toBe(0)                                       // the kick joined the request in flight
    expect(h.result.current.bars).toBeNull()                         // held: an answer of the other session releases nothing
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_SWITCH_HOLD_MS) })
    h.rerender(p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)         // the bound: the rows, verdict withheld
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(ethAsks(w)).toBeGreaterThan(0)                            // the key's next request asks the extended session
  })
})
