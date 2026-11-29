// ⛔⛔ (2026-11-29, #3227) THE HELD FRAME OF A CORRECTED HISTORY IS SAID TO BE UPDATING. Through the real hook over a real
// store: a 5m chart holds ~4,000 rows under history_rev 7; a full answer of 300 rows arrives under history_rev 8 and its
// deeper window takes 2 s. While the window is out past STAGE_DEEP_MAX_MS the hook keeps the old rows on screen AND
// reports `_historyStaging` true (StockChart's currentness reads it as UPDATING); the window lands and both end together:
// the whole new depth, `_historyStaging` false.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { STAGE_DEEP_MAX_MS } from '../../data/barStore/network'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'SIMH'
const K5 = keyOf({ sym: SYM, tf: '5' })
const ET = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 5, mi) / 1000
const DAYS = (() => {
  const o = []
  const d = new Date(Date.UTC(2026, 10, 23))
  while (o.length < 52) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) o.unshift(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return o
})()
const ALL = DAYS.flatMap((iso) => {
  const [y, m, dd] = iso.split('-').map(Number)
  const out = []
  for (let b = 0; b < 78; b++) out.push({ t: ET(y, m, dd, 9, 30) + b * 300, o: 10, h: 10.5, l: 9.5, c: 10.2, v: 100 })
  return out
})   // 52 sessions x 78 = 4,056 rows
const pay = (bars, hist) => ({ bars, contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${SYM}:5:session`,
  series_rev: hist * 10, history_rev: hist, verified_through: ET(2026, 11, 23, 16, 0), complete_through: null,
  developing: null, tail_status: 'current', adj_basis: 'A' })
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}
const etDate = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10)

function world() {
  const request = vi.fn((url) => {
    const to = /[?&]to=([^&]+)/.exec(url)
    if (!to) return Promise.resolve(pay(ALL.slice(-300), 8))
    const d = decodeURIComponent(to[1])
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return new Promise((resolve) => setTimeout(() => resolve(pay(ALL.filter((b) => etDate(b.t) <= d).slice(-n), 8)), 2_000))
  })
  const store = createBarStore({
    request, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  vi.setSystemTime(Date.UTC(2026, 10, 24, 13, 0))   // Tue 08:00 ET: before the open, the 23rd's session is the newest
  store.registry.dispatch(K5, { type: 'rest-full', key: K5, gen: 0, payload: pay(ALL, 7) })
  return { store, request }
}
function params() {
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
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers() })

describe('a corrected history held for its deeper rows', () => {
  it('the hook keeps the old frame AND says it is updating until the whole new depth lands', async () => {
    const { store } = world()
    const p = params()
    const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    h.rerender(p)
    const deep = h.result.current.bars?.length || 0
    expect(deep, 'NON-VACUITY: the deep frame is on screen').toBeGreaterThan(3000)
    expect(h.result.current._historyStaging).toBe(false)
    await act(async () => { store.network.fetchOnce(K5, { full: true }); await vi.advanceTimersByTimeAsync(STAGE_DEEP_MAX_MS + 200) })
    // (no rerender of our own: the flip itself re-renders the chart, network.subscribeHistoryStaging)
    expect(store.peek(K5).historyRev, 'held: the old identity is still the entry').toBe(7)
    expect(h.result.current._historyStaging, 'the held frame is reported as updating').toBe(true)
    expect(h.result.current.bars?.length).toBe(deep)
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(store.peek(K5).historyRev).toBe(8)
    expect(h.result.current._historyStaging, 'the deep window landed: no longer updating').toBe(false)
    expect(h.result.current.bars?.length, 'the whole new depth').toBeGreaterThanOrEqual(deep)
  })
})
