// (2026-12-30, lib/leftWork.js; pressSwitch `leftWork`: 49 whole-history loads nobody could end, of tickers long left, on a slow PC)
// THE OTHER TIMEFRAMES' WHOLE HISTORY, READ FOR A MEMBER WHO RESTS ON A TICKER, IS GIVEN UP A WHILE AFTER HE LEFT IT.
//   U1 (red first) the load carries the ticker's signal and joins as a background load does (`own`); it ends LEFT_GRACE_MS after the ticker
//      was left, not before
//   U2 (red first) back within the grace: not ended
//   U3 CONTROL the switch off: asked without a signal, as before
// Its own file: fake timers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { parseKey } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { LEFT_GRACE_MS } from '../../lib/leftWork'
import { __setPressLeftWorkForTests } from './pressSwitch'

const seeds = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 8, 22, 17, 17))
  _resetBarStoreForTests()
  memClear()
  seeds.length = 0
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  const st = getBarStore()
  vi.spyOn(st, 'lakeCarries').mockReturnValue(true)
  vi.spyOn(st, 'lakeSeed').mockImplementation((key, o) => { seeds.push({ sym: parseKey(key).sym, tf: parseKey(key).tf, o }); return new Promise(() => {}) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); __setPressLeftWorkForTests(null) })

function params(sym) {
  const ref = (v = null) => ({ current: v })
  return {
    sym, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
  }
}
const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** the warm's own loads: the only ones of another timeframe */
const warms = (sym) => seeds.filter((s) => s.sym === sym && s.tf !== '5')
const rested = async (sym) => {
  const h = renderHook((p) => useBarSnapshotBars(p), { initialProps: params(sym) })
  await pass(6000)
  expect(warms(sym).length, 'NON-VACUITY: the member rested and the history was asked').toBe(1)
  return h
}

describe('the whole history of the other timeframes', () => {
  it('U1 ends a grace after the ticker was left', async () => {
    __setPressLeftWorkForTests(true)
    const h = await rested('AAAX')
    const { o } = warms('AAAX')[0]
    expect(o?.own).toBe(true)
    await pass(LEFT_GRACE_MS * 3)
    expect(o.signal.aborted, 'ended under the chart that rests on it').toBe(false)
    h.rerender(params('BBBX'))
    await pass(LEFT_GRACE_MS - 50)
    expect(o.signal.aborted, 'ended before the grace').toBe(false)
    await pass(100)
    expect(o.signal.aborted, 'nobody can end it').toBe(true)
  })
  it('U2 back within the grace: it goes on', async () => {
    __setPressLeftWorkForTests(true)
    const h = await rested('CCCX')
    const { o } = warms('CCCX')[0]
    h.rerender(params('DDDX'))
    await pass(1000)
    h.rerender(params('CCCX'))
    await pass(LEFT_GRACE_MS - 1000 - 100)
    expect(o.signal.aborted).toBe(false)
    await pass(LEFT_GRACE_MS * 2)
    expect(o.signal.aborted, 'the member is back and his load was ended').toBe(false)
  })
  it('U3 CONTROL the switch off: no signal', async () => {
    __setPressLeftWorkForTests(false)
    await rested('EEEX')
    expect(warms('EEEX')[0].o).toBe(undefined)
  })
})
