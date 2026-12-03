// ⛔ (review of #3744: a STALE CANDLE from #3753, live in production) A proved flip DEFERS its catch-up when the store's
// base moved to a new revision of the same data (bars equal by value, every compared field equal: a tail answer
// restating the rows). The chart keeps rendering the base it drew; the developing channel took only a flush of THAT base
// (`baseRev`), so every developing tick from the press until the deferred catch-up ran (after the paint and input quiet,
// up to 2 s) was dropped and the newest candle stood still.
//   DD1 (red on master) base change with equal bars while hidden, then a flip, then developing ticks: the shown candle
//       takes every tick while the catch-up is still deferred
//   DD2 control: a base change whose bars DIFFER is not taken by the channel (the render that brings it paints it)
//   DD3 drawsSameBase: the same snapshot; equal bars and fields; different bars; a different compared field
//   DD4 devFlushTakes: the base rendered; the store's base drawing the same; not when it draws other bars, when the
//       flush is of a base the store has already left, or before the first answer
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { legacyBars } from '../../data/barStore/adapter'
import { memClear } from '../../utils/barsMemCache'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'

const { useBarSnapshotBars, drawsSameBase, devFlushTakes } = await import('./useBarSnapshotBars')

// Tue 2026-09-22 13:17 ET (EDT): mid-session
const clock = pinWallClock('2026-09-22T17:17:00Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const b = (t, c = 10.5) => ({ t, o: 10, h: 11, l: 9, c, v: 100 })
const fiveMin = (fromH, fromM, toH, toM, c) => {
  const out = []
  for (let t = et(fromH, fromM); t <= et(toH, toM); t += 300) out.push(b(t, c))
  return out
}
const K = keyOf({ sym: 'SIMX', tf: '5' })
const dispatch = (action) => {
  const st = getBarStore()
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, ...action })
}
const push = (tMin, { h, l, c, v }, rev) => dispatch({
  type: 'push-bar', event: { sym: 'SIMX', bar: { t: tMin * 1000, o: 10, h, l, c, v }, rev },
})
const FAKE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame']

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'SIMX', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers() })

/** A CURRENT layer (the double buffer's), shown, on a 5m key with a developing bar; then hidden. */
function mountHidden() {
  const vis = createBoardVisibility({ layer: true, current: true })
  const painted = []
  const devRef = { current: null }
  const paintRef = { current: vi.fn(() => painted.push(devRef.current)) }
  const p = params({ _storeDevRef: devRef, _storeDevPaintRef: paintRef })
  dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: fiveMin(9, 30, 13, 15) } })
  const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
  const view = renderHook(() => useBarSnapshotBars(p), { wrapper })
  push(et(13, 20), { h: 10.2, l: 10.1, c: 10.15, v: 5 }, Date.now())   // a new bucket: the developing bar
  view.rerender()
  act(() => { vis.set('hidden') })
  return { vis, view, painted, devRef }
}
/** the double buffer's flip (useDoubleBuffer's commit): the bars proved, the layer shown */
const flipIn = (vis) => { vis.showsCurrent = true; try { vis.set('visible') } finally { vis.showsCurrent = false } }
/** one developing tick, delivered in the channel's microtask (the clock is moved past its per-frame coalescing BETWEEN
 *  ticks only, and never to the deferred catch-up's frame: two ticks stay inside its first 16 ms) */
const tick = async (c, rev) => {
  if (rev > 1) await act(async () => { await vi.advanceTimersByTimeAsync(9) })
  push(et(13, 20), { h: 12, l: 9, c, v: 200 + rev }, Date.now() + rev)
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('a deferred catch-up never stops the developing bar', () => {
  it('DD1 equal bars in a new base, a flip, then ticks: the shown candle takes every tick', async () => {
    vi.useFakeTimers({ toFake: FAKE })
    const { vis, view, painted } = mountHidden()
    const st = getBarStore()
    const drawn = view.result.current.bars
    const base0 = st.getBaseSnapshot(K)
    // the same rows restated under a newer series revision (equal by value): a new base revision of the same data
    dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: fiveMin(9, 30, 13, 15), series_rev: 7 } })
    const base1 = st.getBaseSnapshot(K)
    expect(base1.baseRev, 'NON-VACUITY: a new base revision').not.toBe(base0.baseRev)
    expect(drawsSameBase(base0, base1), 'NON-VACUITY: the same data').toBe(true)
    act(() => { flipIn(vis) })
    expect(view.result.current.bars, 'NON-VACUITY: the catch-up is deferred (the chart still renders the base it drew)').toBe(drawn)
    const before = painted.length
    await tick(11.1, 1)
    await tick(11.3, 2)
    expect(view.result.current.bars, 'NON-VACUITY: still deferred at the last tick').toBe(drawn)
    expect(painted.length - before, 'the shown candle missed ticks while the catch-up was deferred').toBe(2)
    expect(painted.at(-1), 'the shown candle is not the newest tick').toMatchObject({ c: 11.3 })
    view.unmount()
  })

  it('DD2 control: a base whose bars differ is not taken by the channel', async () => {
    vi.useFakeTimers({ toFake: FAKE })
    const { vis, view, painted } = mountHidden()
    const st = getBarStore()
    const base0 = st.getBaseSnapshot(K)
    dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: fiveMin(9, 30, 13, 15, 10.9) } })
    expect(drawsSameBase(base0, st.getBaseSnapshot(K)), 'NON-VACUITY: other bars').toBe(false)
    const rendered = { current: view.result.current.bars }
    const before = painted.length
    // shown without the flip's proof: the catch-up renders the new base in the show's task; a tick then is the new base's
    act(() => { vis.set('visible') })
    expect(view.result.current.bars, 'NON-VACUITY: the show rendered the new base').not.toBe(rendered.current)
    await tick(11.1, 1)
    expect(painted.length - before).toBeGreaterThanOrEqual(1)
    expect(painted.at(-1)).toMatchObject({ c: 11.1 })
    view.unmount()
  })

  it('DD3 drawsSameBase', () => {
    const bars = [b(1), b(2)]
    const s = (o = {}) => Object.freeze({ key: K, sym: 'SIMX', tf: '5', status: 'current', bars, baseRev: 1, developing: null, ...o })
    const a = s()
    expect(drawsSameBase(a, a)).toBe(true)
    expect(drawsSameBase(a, s({ baseRev: 2, bars: [b(1), b(2)] })), 'equal bars, equal fields').toBe(true)
    expect(drawsSameBase(a, s({ baseRev: 2, bars: [b(1), b(2, 11)] })), 'a bar differs').toBe(false)
    expect(drawsSameBase(a, s({ baseRev: 2, bars: [b(1), b(2)], status: 'provisional' })), 'a compared field differs').toBe(false)
    expect(drawsSameBase(a, null)).toBe(false)
    expect(legacyBars).toBeTypeOf('function')
  })

  it('DD4 devFlushTakes', () => {
    const s = (o = {}) => Object.freeze({ key: K, sym: 'SIMX', tf: '5', status: 'current', bars: [b(1), b(2)], baseRev: 1, developing: null, restSeen: true, ...o })
    const base = s()
    const storeOf = (nb) => ({ getBaseSnapshot: () => nb })
    const same = s({ baseRev: 2, bars: [b(1), b(2)] })
    const other = s({ baseRev: 2, bars: [b(1), b(2, 11)] })
    expect(devFlushTakes(base, s({ devRev: 3 }), K, storeOf(base)), 'the base it rendered').toBe(true)
    expect(devFlushTakes(base, s({ baseRev: 2 }), K, storeOf(same)), 'the store base draws the same').toBe(true)
    expect(devFlushTakes(base, s({ baseRev: 2 }), K, storeOf(other)), 'the store base draws other bars').toBe(false)
    expect(devFlushTakes(base, s({ baseRev: 2 }), K, storeOf(s({ baseRev: 3, bars: [b(1), b(2)] }))), 'a flush of a base the store left').toBe(false)
    expect(devFlushTakes(base, s({ baseRev: 2, restSeen: false }), K, storeOf(same)), 'before the first answer').toBe(false)
    expect(devFlushTakes(base, s({ baseRev: 2 }), K, null), 'no store').toBe(false)
  })
})
