// ⚡ (2026-12-27) A RANGE PRESS TAKES THE BACKFILL'S WINDOW: `_olderNow` (StockChart holdRangeForWindow, rangeNav.rangeWindowHold).
// A chart the member rests on asks its first older window DEEP_ARM_MS after the switch (useBarSnapshotBars.deepArm.test).
// A range press inside that rest whose frame reaches past the rows drawn needs that window NOW, and must not ask a second
// one beside it (a window queued behind another reads 6,000 rows further back, and the press would wait for both):
//   N1 pressed during the rest: the backfill's first window is asked at once (not at the rest's end), and only once;
//   N2 pressed while the window is in flight: that very read is answered, nothing new asked;
//   N3 a chart the backfill does not run on (a grid cell): one window asked at urgent rank.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { useBarSnapshotBars, DEEP_ARM_MS } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'

// Tue 2026-09-22 13:17 ET (EDT) — mid-session.
const clock = pinWallClock('2026-09-22T17:17:00Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const rows = () => {
  const out = []
  for (let t = et(9, 30); t <= et(13, 15); t += 300) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
  return out
}

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'SIMX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}
const land = (sym) => act(() => {
  const st = getBarStore()
  const K = keyOf({ sym, tf: '5' })
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: sym, tf: '5', bars: rows() } })
})
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
/** scrollBack answered by hand: `answer(i, res)` settles the i-th call */
function scrolls() {
  const calls = []
  const spy = vi.spyOn(getBarStore(), 'scrollBack').mockImplementation((key, opts) => new Promise((resolve) => { calls.push({ key, opts, resolve }) }))
  return { spy, calls, answer: (i, res) => act(async () => { calls[i].resolve(res) }) }
}

describe('_olderNow: a range press takes the backfill\'s window', () => {
  it('N1 pressed during the rest: the first window is asked at once, once, and the press is answered with it', async () => {
    const s = scrolls()
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params() })
    land('SIMX')
    await wait(30)
    expect(s.spy, 'NON-VACUITY: nothing asked yet, the rest is not over').not.toHaveBeenCalled()
    let got = 'pending'
    act(() => { result.current._olderNow().then((r) => { got = r }) })
    await wait(10)
    expect(s.spy, 'the press waited for the rest to end').toHaveBeenCalledTimes(1)
    expect(s.calls[0].opts).toMatchObject({ priority: 'grid' })   // (the backfill's own read)
    await s.answer(0, { ok: true, added: 0, empty: true })
    await wait(DEEP_ARM_MS + 100)
    expect(s.spy, 'a second window was asked beside the press\'s').toHaveBeenCalledTimes(1)
    expect(got).toMatchObject({ added: false, exhausted: true })
  })
  it('N2 pressed while the backfill\'s window is in flight: that read answers it, nothing new is asked', async () => {
    const s = scrolls()
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params() })
    land('SIMX')
    await wait(DEEP_ARM_MS + 80)
    expect(s.spy, 'NON-VACUITY: the backfill asked its window').toHaveBeenCalledTimes(1)
    let got = 'pending'
    act(() => { result.current._olderNow().then((r) => { got = r }) })
    await wait(10)
    expect(s.spy, 'the press asked a window beside the one in flight').toHaveBeenCalledTimes(1)
    await s.answer(0, { ok: true, added: 0, empty: true })
    await wait(10)
    expect(got).toMatchObject({ exhausted: true })
  })
  it('N3 a grid cell (no backfill runs): one window asked at urgent rank', async () => {
    const s = scrolls()
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params({ backgroundWarm: false }) })
    land('SIMX')
    await wait(DEEP_ARM_MS + 80)
    expect(s.spy, 'NON-VACUITY: a grid cell asks nothing by itself').not.toHaveBeenCalled()
    act(() => { result.current._olderNow() })
    await wait(10)
    expect(s.spy).toHaveBeenCalledTimes(1)
    expect(s.calls[0].opts).toMatchObject({ priority: 'urgent' })
  })
})
