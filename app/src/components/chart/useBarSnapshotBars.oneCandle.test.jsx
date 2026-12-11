// (2026-12-10: POWL M shown as one candle, then 562) THE LIVE FEED'S ONE FORMING CANDLE IS NOT A CHART. A key holding nothing
// else, and no answer, gives the chart no bars (its loading state); the first bars or answer do.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { ACTION, keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'

beforeEach(() => { _resetBarStoreForTests(); memClear(); vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) })
function params(tf, showExtended = false) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'POWL', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended, isIntraday: tf === '5',
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref(tf), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
  }
}
const px = { o: 10, h: 11, l: 9, c: 10.5, v: 100 }
const today = new Date().toISOString().slice(0, 10)
const month = `${today.slice(0, 7)}-01`
// this week's Monday
const week = new Date(Date.parse(`${today}T12:00:00Z`) - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10)

describe('a key holding only the live forming candle', () => {
  for (const [tf, t, older] of [['M', month, ['2025-01-01', '2025-02-01', '2025-03-01']], ['W', week, ['2026-01-05', '2026-01-12', '2026-01-19']]]) {
    it(`${tf}: no bars; then the answer`, () => {
      const K = keyOf({ sym: 'POWL', tf })
      const st = getBarStore()
      const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
      act(() => { st.registry.dispatch(K, { type: ACTION.PUSH_BAR, key: K, event: { sym: 'POWL', t, ...px, rev: 1 } }) })
      expect(st.peek(K)?.developing, 'NON-VACUITY: it holds the candle').toBeTruthy()
      expect(st.peek(K).bars.length).toBe(0)
      expect(result.current.bars).toBeNull()
      act(() => { st.registry.dispatch(K, { type: ACTION.REST_FULL, key: K, gen: st.peek(K).gen, payload: { ticker: 'POWL', tf, bars: older.map((x) => ({ t: x, ...px })), developing: { t, ...px } } }) })
      expect(result.current.bars?.length).toBeGreaterThanOrEqual(3)
    })
  }
})

// (2026-12-10) ...nor is a copy that ends at the close, under a live candle at 17:05, in a view that draws the hour between
describe('a saved 5m copy ending at the close, the live candle an hour on', () => {
  const et = (h, m = 0) => Date.UTC(2026, 11, 10, h + 5, m) / 1000
  afterEach(() => { vi.useRealTimers() })
  for (const ext of [true, false]) {
    it(ext ? 'an extended view draws the copy, never the candle past the hole' : 'CONTROL: a regular-hours view is whole', () => {
      vi.useFakeTimers(); vi.setSystemTime((et(17, 5) + 60) * 1000)
      const K = keyOf({ sym: 'POWL', tf: '5' })
      const st = getBarStore()
      const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params('5', ext) })
      const bars = []
      for (let t = et(9, 30); t < et(16); t += 300) bars.push({ t, ...px })
      act(() => {
        st.registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars } })
        st.registry.dispatch(K, { type: ACTION.PUSH_BAR, key: K, event: { sym: 'POWL', t: et(17, 5), ...px, rev: 1 } })
      })
      expect(st.peek(K).extGapFrom, 'NON-VACUITY').toBe(et(16))
      const ts = (result.current.bars ?? []).map((b) => b.t)
      expect(ts.length).toBeGreaterThan(70)
      expect(ts.includes(et(17, 5))).toBe(!ext)
    })
  }
})
