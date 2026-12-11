// W / M WHILE THEIR OWN KEY HOLDS NOTHING: THE WEEKS AND MONTHS OF THE HELD DAILY, AT ONCE (a press onto W / M, a first mount).
// (2026-12-10) #4698's refusal of the live feed's lone forming candle matched such a key too (no bar, no answer), so the
// press held the daily frame until the server answered. The lone candle itself: useBarSnapshotBars.oneCandle.test.jsx.
import { it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { ACTION, keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'

beforeEach(() => { _resetBarStoreForTests(); memClear(); vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) })
function params(tf) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'POWL', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: false,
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
function holdDaily() {
  const D = keyOf({ sym: 'POWL', tf: 'D' })
  const st = getBarStore()
  const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i))).filter((d) => d.getUTCDay() % 6).map((d) => ({ t: d.toISOString().slice(0, 10), ...px }))
  st.registry.acquire?.(D)
  act(() => { st.registry.dispatch(D, { type: ACTION.REST_FULL, key: D, gen: st.peek(D)?.gen ?? 0, payload: { ticker: 'POWL', tf: 'D', bars: days } }) })
  expect(st.peek(D)?.bars?.length, 'NON-VACUITY: the daily is held').toBeGreaterThan(30)
  return st
}

for (const [tf, atLeast] of [['W', 8], ['M', 2]]) {
  it(`a first mount on ${tf}: drawn from the held daily`, () => {
    const st = holdDaily()
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
    expect(st.peek(keyOf({ sym: 'POWL', tf }))?.bars?.length ?? 0, 'NON-VACUITY: its own key holds nothing').toBe(0)
    expect(result.current.bars?.length ?? 0).toBeGreaterThanOrEqual(atLeast)
  })
  it(`a press from D onto ${tf}: drawn from the held daily, in the same render`, () => {
    holdDaily()
    const { result, rerender } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params('D') })
    rerender(params(tf))
    expect(result.current.bars?.length ?? 0).toBeGreaterThanOrEqual(atLeast)
  })
  it(`...and with no daily held, ${tf} shows nothing until it is answered`, () => {
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(tf) })
    expect(result.current.bars).toBeNull()
  })
}
