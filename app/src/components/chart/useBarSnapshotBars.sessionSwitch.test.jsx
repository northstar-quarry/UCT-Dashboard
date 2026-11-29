// (review of #3187, F1) AN EXTENDED / REGULAR HOURS PRESS NEVER PAINTS A SHORT SESSION, through the real hook over a real
// store (createBarStore with fake feeds and a fake server that answers each session its own way).
//   S1 post-market (17:30 ET), the key held in the regular session: the server's regular answer ends at 16:00. The press to
//      extended hours keeps the frame on screen (no bars handed over, the switch hold on), asks the key ONCE in the
//      extended session, and paints when that answer lands; no frame in between is the 16:00 rows under the extended view.
//   S2 in session (10:02 ET), the held rows reach the forming bucket: the press paints at once and asks nothing.
//   S3 the extended answer never comes: past SESSION_SWITCH_HOLD_MS the rows held paint (the chart's own stale state).
//   S4 back to the regular hours from the extended rows: they reach the regular frontier, so it paints at once.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'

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
function world({ ethNever = false, forming = false } = {}) {
  const request = vi.fn((url) => new Promise((resolve) => {
    if (ethNever && /session=eth/.test(String(url))) return
    setTimeout(() => resolve(answer(String(url), Date.now(), { forming })), 120)
  }))
  const store = createBarStore({
    request, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, history: null,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  return { store, request }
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
})
