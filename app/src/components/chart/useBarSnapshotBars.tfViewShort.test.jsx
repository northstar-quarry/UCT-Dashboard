// ⛔⛔ (2026-11-29, speed rig 46333236633, both builds) A TIMEFRAME PRESS ONTO D / W / M NEVER PAINTS A PAGE SHORT OF THE VIEW
// IT WILL SHOW. UUUU (never seen) 1m -> D painted the 600-row cover page under the kept ~10,500-bar zoom (logical from -9,913),
// then the deep history grew it by 13,080 rows with a -72.7% price rescale: SHORT_PAINT + VISIBLE_CHANGE. The press keeps the
// outgoing zoom width (StockChart `pendingTfReframeRef`), so the first D paint must hold that width plus the averages'
// lookback (paintLog viewNeedOfSpan, the symbol switch's viewNeed rule), unless nothing more is coming.
// Through the real hook over the real store (the D key's rows dispatched; deepPending / subscribeSettled stubbed):
//   V1 (red first) 1m shown 1,500 bars across, D pressed, the cover page (600) lands with the deep history due: held (no
//      bars, the press pending); the second piece (2,400 rows, covering 1,500 + lookback) paints, once
//   V2 the join settles with nothing more (a young listing, 800 rows): paints what there is at once
//   V3 bounded: the deep history never comes: held at most TF_SWITCH_EMPTY_HOLD_MS, then the rows held paint
//   V4 W pressed (the same rule on W)
//   C1 CONTROL: the D key already holds a covering page at the press: paints at once (no hold)
//   C2 CONTROL: a default-width view (no wider than the cover page): the 600-row page paints at once
// All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { viewNeedOfSpan } from './paintLog'

const day = 86400
const END = Math.floor(Date.UTC(2026, 10, 25) / 1000)
const rows = (n, step = day) => Array.from({ length: n }, (_, i) => ({ t: END - (n - 1 - i) * step, o: 10, h: 11, l: 9, c: 10.5, v: 100 }))

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const ref = (v = null) => ({ current: v })
/** a chart showing `width` logical bars across (the outgoing 1m frame the press keeps as the D zoom) */
const chartShowing = (width) => ref({ timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 200 - width, to: 200 }) }) })
function params(tf, over = {}) {
  return {
    sym: 'VSX', resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: false,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref(tf), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    // what the chart last painted: the same symbol at 1m (the press is a timeframe switch)
    _shownTfRef: ref({ sym: 'VSX', tf: '1' }),
    _chartRef: chartShowing(1500),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}
const land = (tf, n) => act(() => {
  const st = getBarStore()
  const K = keyOf({ sym: 'VSX', tf })
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: 'VSX', tf, bars: rows(n, tf === 'W' ? 7 * day : day) } })
})
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const settleCbs = new Set()
function arm(tf, deep) {
  const st = getBarStore()
  const K = keyOf({ sym: 'VSX', tf })
  vi.spyOn(st, 'cutShort').mockReturnValue(false)
  const state = { deep }
  vi.spyOn(st, 'deepPending').mockImplementation((k) => k === K && state.deep)
  vi.spyOn(st.network, 'subscribeSettled').mockImplementation((k, cb) => { settleCbs.add(cb); return () => settleCbs.delete(cb) })
  return state
}

describe('a timeframe press onto D / W / M and the rows the view it will show needs', () => {
  it('the need: the kept width plus the lookback (1,500 across: 1,900 rows)', () => {
    expect(viewNeedOfSpan(1500)).toBe(1900)
    expect(viewNeedOfSpan(null)).toBe(600)
  })

  it('V1 the cover page short of the kept zoom with the deep history due: held; the covering piece paints once', () => {
    arm('D', true)
    const p = params('D')
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    const painted = []
    const note = () => { if (result.current.bars?.length) painted.push(result.current.bars.length) }
    land('D', 600)                                                     // piece 1: the cover page
    note()
    expect(result.current.bars, 'the 600-row cover page painted under a 1,500-bar view').toBeNull()
    expect(p.tfSwitchHoldRef.current, 'the press is pending while the frame on screen is held').toBe(true)
    land('D', 2400)                                                    // piece 2: the deep history (more may still come)
    note()
    expect(result.current.bars?.length, 'the covering page paints').toBe(2400)
    expect(painted).toEqual([2400])
  })

  it('V2 the join settles with nothing more coming (a young listing): what there is paints at once', () => {
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', 800)
    expect(result.current.bars).toBeNull()
    state.deep = false
    act(() => { for (const cb of [...settleCbs]) cb() })              // settled, adding nothing (the entry did not move)
    expect(result.current.bars?.length).toBe(800)
  })

  it('V3 bounded: the deep history never comes: held at most TF_SWITCH_EMPTY_HOLD_MS, then the held rows paint', async () => {
    vi.useFakeTimers()
    arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', 600)
    await wait(TF_SWITCH_EMPTY_HOLD_MS - 200)
    expect(result.current.bars, 'released before the bound').toBeNull()
    await wait(400)
    expect(result.current.bars?.length, 'past the bound the held rows paint').toBe(600)
  })

  it('V4 W pressed: the same rule', () => {
    arm('W', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('W') })
    land('W', 600)
    expect(result.current.bars).toBeNull()
    land('W', 2000)
    expect(result.current.bars?.length).toBe(2000)
  })

  it('C1 CONTROL: a covering page already held at the press paints at once', () => {
    arm('D', true)
    land('D', 2400)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    expect(result.current.bars?.length).toBe(2400)
  })

  it('C2 CONTROL: a default-width view (180 across): the 600-row cover page paints at once', () => {
    arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _chartRef: chartShowing(180) }) })
    land('D', 600)
    expect(result.current.bars?.length).toBe(600)
  })
})
