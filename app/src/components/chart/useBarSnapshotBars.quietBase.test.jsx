// ⚡ (2026-12-21) A BASE CHANGE THAT REDRAWS NOTHING RENDERS AS A TRANSITION (data/barStore/useBarSnapshot redrawsNothing),
// through the chart's own hook and the real store. Synthetic symbols and prices only.
//   QB1 the switch's case: the chart shows a local copy, the stream's finals restate its rows (the reducer re-sources
//       each: a new bars array per final). None renders at once; the chart then holds the store's bars of now, the same
//       candles bar for bar. Control: a final whose volume differs renders at once and the chart draws it
//   QB2 the developing bar never stands still behind that transition: a tick that lands before it commits is painted
//       (red without devFlushTakes' second clause: the flush was left to a render the page had not reached)
//   QB3 devFlushTakes: the store's base redraws nothing of the base rendered, or only joins older rows in front of it
//       -> taken; a closed row differs, or the developing bar is of another bucket -> not
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { legacyBars } from '../../data/barStore/adapter'
import { olderRowsStats, redrawsNothing } from '../../data/barStore/useBarSnapshot'
import { memClear } from '../../utils/barsMemCache'
import { barsContentEqual } from './doubleBuffer'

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
const K = keyOf({ sym: 'SIMQ', tf: '5' })
const dispatch = (action) => {
  const st = getBarStore()
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, ...action })
}
const push = (tMin, { h, l, c, v }, rev) => dispatch({
  type: 'push-bar', event: { sym: 'SIMQ', bar: { t: tMin * 1000, o: 10, h, l, c, v }, rev },
})
/** a stream final of the bucket at `t` (the connect burst's: the subscription began after it closed) */
const final = (t, v = 100) => dispatch({
  type: 'push-final', since: Date.now(),
  event: { sym: 'SIMQ', tf: '5', t_s: t, bar: { t: t * 1000, o: 10, h: 11, l: 9, c: 10.5, v, final: true }, rev: Date.now() + 7 },
})
const FAKE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame']

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'SIMQ', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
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
/** the chart's hook on K, shown (no layer), with the developing channel's paint recorded */
function mount() {
  const painted = []
  const devRef = { current: null }
  const paintRef = { current: vi.fn(() => painted.push(devRef.current)) }
  const view = renderHook(() => useBarSnapshotBars(params({ _storeDevRef: devRef, _storeDevPaintRef: paintRef })))
  return { view, painted }
}
/** without act, as the feed's own tasks run (the test decides when React's scheduled work is flushed) */
async function outsideAct(fn) {
  const prev = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try { return await fn() } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = prev }
}

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => { vi.useRealTimers() })

describe('a base change that redraws nothing is not rendered in the frame’s task', () => {
  it('QB1 the finals a switch brings over a local copy: no render at once, the same candles after', async () => {
    dispatch({ type: 'idb-hit', payload: { bars: fiveMin(9, 30, 13, 10) } })
    const { view } = mount()
    const st = getBarStore()
    const drawn = view.result.current.bars
    expect(drawn?.length, 'NON-VACUITY: the local copy is drawn').toBe(fiveMin(9, 30, 13, 10).length)
    const base0 = st.getBaseSnapshot(K)
    const q0 = olderRowsStats().quiet
    const k0 = olderRowsStats().skipped
    await act(async () => { final(et(13, 0)); final(et(13, 5)); final(et(13, 10)) })
    const base1 = st.getBaseSnapshot(K)
    expect(base1.bars, 'NON-VACUITY: each final re-sourced its row').not.toBe(base0.bars)
    expect(base1.bars.filter((x) => x.src === 'final').length).toBe(3)
    // ⚡⚡ (2026-12-23, R1) no developing bar moved either: each final DRAWS NOTHING new (useBarSnapshot drawnEqual), so it
    // renders nothing at all (it was a transition; before that a synchronous render each)
    expect(olderRowsStats().skipped - k0, 'each change skipped: no render').toBe(3)
    expect(olderRowsStats().quiet - q0, 'and never scheduled as a transition').toBe(0)
    const now = view.result.current.bars
    expect(now, 'the chart keeps the bars it drew').toBe(drawn)
    expect(barsContentEqual(legacyBars(base1), drawn), 'which are the store’s candles of now, bar for bar').toBe(true)
    view.unmount()
  })

  it('QB1 control: a final whose volume differs renders at once and is drawn', () => {
    dispatch({ type: 'idb-hit', payload: { bars: fiveMin(9, 30, 13, 10) } })
    const { view } = mount()
    const q0 = olderRowsStats().quiet
    act(() => { final(et(13, 5), 4321) })
    expect(olderRowsStats().quiet - q0).toBe(0)
    expect(view.result.current.bars.find((x) => x.t === et(13, 5)).v).toBe(4321)
    view.unmount()
  })

  it('QB2 a tick that lands before the transition commits is painted', async () => {
    vi.useFakeTimers({ toFake: FAKE })
    dispatch({ type: 'rest-full', payload: { ticker: 'SIMQ', tf: '5', bars: fiveMin(9, 30, 13, 10) } })
    const { view, painted } = mount()
    const st = getBarStore()
    // a new bucket (the developing bar): a base change, rendered at once
    act(() => { push(et(13, 15), { h: 10.2, l: 10.1, c: 10.15, v: 5 }, Date.now()) })
    const drawn = view.result.current.bars
    const base0 = st.getBaseSnapshot(K)
    expect(base0.developing?.t, 'NON-VACUITY: the chart rendered the forming bucket').toBe(et(13, 15))
    // it ticks (the channel's own change: no base change, no render)
    await act(async () => { await vi.advanceTimersByTimeAsync(9); push(et(13, 15), { h: 10.6, l: 10.1, c: 10.6, v: 9 }, Date.now() + 1); await Promise.resolve(); await Promise.resolve() })
    expect(st.getBaseSnapshot(K), 'NON-VACUITY: a tick is no base change').toBe(base0)
    const q0 = olderRowsStats().quiet
    const before = painted.length
    await outsideAct(async () => {
      // the same rows restated under a newer series revision: a new base of the same candles, the forming bar as it ticked
      dispatch({ type: 'rest-full', payload: { ticker: 'SIMQ', tf: '5', bars: fiveMin(9, 30, 13, 10), series_rev: 7 } })
      const base1 = st.getBaseSnapshot(K)
      expect(base1, 'NON-VACUITY: a new base').not.toBe(base0)
      expect(drawsSameBase(base0, base1), 'NON-VACUITY: not the flip’s proof (the forming bar moved since)').toBe(false)
      expect(redrawsNothing(base0, base1), 'NON-VACUITY: nothing to redraw').toBe(true)
      expect(olderRowsStats().quiet - q0).toBe(1)
      await vi.advanceTimersByTimeAsync(9)
      push(et(13, 15), { h: 10.9, l: 10.1, c: 10.9, v: 12 }, Date.now() + 2)
      await Promise.resolve(); await Promise.resolve()
      expect(view.result.current.bars, 'NON-VACUITY: the transition has not committed').toBe(drawn)
      expect(painted.length - before, 'the tick was left to a render the page had not reached').toBe(1)
      expect(painted.at(-1)).toMatchObject({ t: et(13, 15), c: 10.9 })
    })
    await act(async () => { await Promise.resolve() })
    expect(view.result.current.bars, 'then the transition renders the store’s bars of now').not.toBe(drawn)
    view.unmount()
  })

  it('QB3 devFlushTakes', () => {
    const bars = [b(1), b(2)]
    const d = (t, c) => ({ t, o: 10, h: 11, l: 9, c, v: 5, src: 'push' })
    const s = (o = {}) => Object.freeze({ key: K, sym: 'SIMQ', tf: '5', status: 'current', bars, baseRev: 1, devRev: 1, developing: d(3, 10.1), restSeen: true, ...o })
    const base = s()
    const storeOf = (nb) => ({ getBaseSnapshot: () => nb })
    const resourced = [b(1), { ...b(2), src: 'final', rev: 9 }]
    const quiet = s({ baseRev: 2, bars: resourced, developing: d(3, 10.4) })
    expect(drawsSameBase(base, quiet), 'NON-VACUITY: the forming bar differs by value').toBe(false)
    expect(devFlushTakes(base, s({ baseRev: 2, devRev: 5, bars: resourced, developing: d(3, 10.5) }), K, storeOf(quiet)), 'the store base redraws nothing').toBe(true)
    const rowMoved = s({ baseRev: 2, bars: [b(1), b(2, 11)], developing: d(3, 10.4) })
    expect(devFlushTakes(base, s({ baseRev: 2, devRev: 5 }), K, storeOf(rowMoved)), 'a closed row differs').toBe(false)
    const rolled = s({ baseRev: 2, bars: resourced, developing: d(4, 10.4) })
    expect(devFlushTakes(base, s({ baseRev: 2, devRev: 5 }), K, storeOf(rolled)), 'another bucket').toBe(false)
    // (2026-12-21) ...or joins older rows in front of the rows rendered (olderRowsOnly), the forming bar as it ticked
    const older = s({ baseRev: 2, bars: [b(0), ...bars], developing: d(3, 10.4) })
    expect(devFlushTakes(base, s({ baseRev: 2, devRev: 5 }), K, storeOf(older)), 'older rows joined in front').toBe(true)
    const olderMoved = s({ baseRev: 2, bars: [b(0), b(1), b(2, 11)], developing: d(3, 10.4) })
    expect(devFlushTakes(base, s({ baseRev: 2, devRev: 5 }), K, storeOf(olderMoved)), 'older rows, and the newest row moved').toBe(false)
  })
})
