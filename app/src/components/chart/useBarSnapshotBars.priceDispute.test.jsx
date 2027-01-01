// (2026-12-30, ZNB) WHAT A CHART SHOWS WHILE TWO COPIES OF ITS CANDLES DISAGREE ON THE PRICES (data/barStore/reducer `_disputes`; the
// store's half: data/barStore/prefetch.priceDispute.test.js): nothing of either, and no error, until the server has answered; when it
// cannot, the error the chart says ("Failed to load chart for ZNB", with Retry: StockChart showFatalError reads `error` and no bars).
//   H1 W and M are not drawn from the held DAILY rows either: a copy of the days is one of the two again
//   H2 ...the days the server answered are its own word: drawn from them
//   H3 the server cannot be reached: no bars, and once it has been away for AWAY_HOLD_MS the error is there to say
import { it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { ACTION, keyOf } from '../../data/barStore/types'
import { AWAY_HOLD_MS } from '../../data/barStore/network'
import { memClear } from '../../utils/barsMemCache'

beforeEach(() => { _resetBarStoreForTests(); memClear(); vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) })
function params(tf) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'ZNB', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: false,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref(tf), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
  }
}
const bar = (t, k) => ({ t, o: 10 * k, h: 11 * k, l: 9 * k, c: 10.5 * k, v: 100 })
const DAYS = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 7, 1 + i))).filter((d) => d.getUTCDay() % 6)
const STEPS = { D: DAYS, W: DAYS.filter((d) => d.getUTCDay() === 1), M: [0, 1, 2, 3, 4, 5, 6].map((m) => new Date(Date.UTC(2026, m, 1))) }
const rows = (tf, k) => STEPS[tf].map((d) => bar(d.getTime() / 1000, k))
const wire = (tf, k) => STEPS[tf].map((d) => bar(d.toISOString().slice(0, 10), k))
const land = (tf, type, payload) => {
  const st = getBarStore(), K = keyOf({ sym: 'ZNB', tf })
  st.registry.acquire?.(K)
  act(() => { st.registry.dispatch(K, { type, key: K, gen: st.peek(K)?.gen ?? 0, payload }) })
  return st.peek(K)
}
/** The device's copy, then a saved one eight times too high. */
function apart(tf) {
  expect(land(tf, ACTION.DEVICE_HIT, { sym: 'ZNB', bars: rows(tf, 1), on_dispute: 'wait' }).bars.length, 'NON-VACUITY').toBeGreaterThan(2)
  const s = land(tf, ACTION.IDB_HIT, { bars: wire(tf, 8), on_dispute: 'wait' })
  expect([s.priceDispute, s.bars.length], 'NON-VACUITY: the two are apart').toEqual([true, 0])
}

it.each(['W', 'M'])('H1 %s: not drawn from a copy of the days either', (tf) => {
  expect(land('D', ACTION.DEVICE_HIT, { sym: 'ZNB', bars: rows('D', 8) }).bars.length, 'NON-VACUITY: days are held').toBeGreaterThan(30)
  const plain = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
  expect(plain.result.current.bars?.length ?? 0, 'NON-VACUITY: with no dispute the days are drawn').toBeGreaterThan(1)
  plain.unmount()
  apart(tf)
  const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
  expect(result.current.bars).toBeNull()
  expect(result.current.error, 'waiting is no error').toBeFalsy()
})

it.each(['W', 'M'])('H2 %s: drawn from the days the server has answered', (tf) => {
  land('D', ACTION.REST_FULL, { ticker: 'ZNB', tf: 'D', bars: wire('D', 1) })
  apart(tf)
  const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
  expect(result.current.bars?.length ?? 0).toBeGreaterThan(1)
  expect(result.current.bars.at(-1).close ?? result.current.bars.at(-1).c, "on the server's prices").toBeCloseTo(10.5, 6)
})

it.each(['D', 'W', '5'])('H3 %s, the server cannot be reached: no bars, and the error is there to say', async (tf) => {
  if (tf === '5') {
    const t0 = Date.UTC(2026, 9, 5, 13, 30) / 1000
    const five = (k) => Array.from({ length: 60 }, (_, i) => bar(t0 + i * 300, k))
    land('5', ACTION.DEVICE_HIT, { sym: 'ZNB', bars: five(1), on_dispute: 'wait' })
    expect(land('5', ACTION.IDB_HIT, { bars: five(8), on_dispute: 'wait' }).priceDispute, 'NON-VACUITY').toBe(true)
  } else apart(tf)
  vi.useFakeTimers()
  try {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    const { result, unmount } = renderHook((p) => useBarSnapshotBars(p), { initialProps: { ...params(tf), isIntraday: tf === '5' } })
    await act(() => vi.advanceTimersByTimeAsync(AWAY_HOLD_MS - 4000))
    expect([result.current.bars, result.current.error], 'a server that is away is not yet an error (network.serverAway.test.js)').toEqual([null, undefined])
    await act(() => vi.advanceTimersByTimeAsync(8000))
    expect(result.current.error).toBeTruthy()
    expect(result.current.bars).toBeNull()
    unmount()
  } finally { vi.useRealTimers() }
  expect(getBarStore().peek(keyOf({ sym: 'ZNB', tf })).bars.length, 'no copy came back in').toBe(0)
})
