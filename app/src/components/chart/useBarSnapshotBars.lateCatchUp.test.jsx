// ⚡⚡ (2026-12-28, the press profile, design A, part 2: 19 of 52 click swaps re-rendered the layer they showed inside the
// press, handler p50 11.4 ms against 3.8) THE SWAP'S CATCH-UP AFTER THE PAINT. A flip that proved the shown layer's bars
// the store's of now catches that layer up in the show's own task whenever the snapshot it drew differs from the store's
// in ANY compared field. A server answer that restates the same rows moves two stamps and nothing a chart draws from
// (data/barStore/useBarSnapshot ANSWER_STAMP_FIELDS: verifiedThrough, completeThrough): with chart/pressSwitch
// `pressLateCatchUpOn`, that catch-up waits for the paint. On the real store and the real hook:
//   L1 (red without it) a restated answer moved only verifiedThrough while the layer was hidden; the proved flip: the
//      chart still renders the base it drew (no render in the show), counted `late`, not `showSync`
//   L2 the switch off: the same flip catches up in the show's task, as before, and says which field kept it there
//   L3 the developing bar keeps moving while that catch-up waits (the channel asks the same proof: drawsSameBase)
//   L4 after the paint and input quiet the catch-up runs: the chart renders the store's base, the new stamp in its `data`
//   L5 a field a chart DRAWS from moved with the stamp (the tail status, the forming flag): caught up in the show's task,
//      switch on or off; the reason is counted
//   L6 a flip that did not prove the bars catches up in the show's task whatever moved (`showSyncWhy.bars`)
//   L7 drawsSameBase follows the same proof: stamps apart, the same base with the switch on, another with it off
//   L8 (the review of #6671, finding 1; red without the fix) A LOCAL COPY'S PROOF CHOOSES ITS ROWS. A saved copy with no
//      server answer, the session closed, its proof short of the close: the chart draws the stale context (the copy less
//      its last candle). The same rows join with a proof through the close while the layer is hidden: the store's
//      edgeSettled now says closed and the chart would draw the whole copy. The proved flip must catch up IN the show,
//      switch on or off: the rows right after the show are the rows after the paint (never one candle more, later)
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { edgeSettled } from '../../data/barStore/prefetch'
import { sameNonBarFields, sameDrawnFields } from '../../data/barStore/useBarSnapshot'
import { memClear } from '../../utils/barsMemCache'
import { BoardVisibilityContext, createBoardVisibility, hiddenFeedStats, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'
import { __setPressLateCatchUpForTests } from './pressSwitch'

const { useBarSnapshotBars, drawsSameBase } = await import('./useBarSnapshotBars')

// Tue 2026-09-22 13:17 ET (EDT): mid-session
const MID_SESSION = '2026-09-22T17:17:00Z'
const clock = pinWallClock(MID_SESSION)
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
const ROWS = () => fiveMin(9, 30, 13, 15)
/** the server's answer for the key: the same rows each time, vouched for through `v` */
const answer = (v, extra = {}) => dispatch({ type: 'rest-full', payload: { ticker: 'SIMX', tf: '5', bars: ROWS(), tail_status: 'verified', verified_through: v, ...extra } })
const V0 = et(13, 10), V1 = et(13, 15)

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
  __resetHiddenFeedForTests(); __resetKeptCatchUpForTests()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  vi.useFakeTimers({ toFake: FAKE })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); __setPressLateCatchUpForTests(null); clock.retarget(MID_SESSION) })

/** A CURRENT layer (the double buffer's) that drew the key's answer (vouched through V0) and a developing bar; hidden. */
function mountHidden() {
  const vis = createBoardVisibility({ layer: true, current: true })
  const painted = []
  const devRef = { current: null }
  const paintRef = { current: vi.fn(() => painted.push(devRef.current)) }
  const p = params({ _storeDevRef: devRef, _storeDevPaintRef: paintRef })
  answer(V0)
  const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
  const view = renderHook(() => useBarSnapshotBars(p), { wrapper })
  push(et(13, 20), { h: 10.2, l: 10.1, c: 10.15, v: 5 }, Date.now())   // a new bucket: the developing bar
  view.rerender()
  act(() => { vis.set('hidden') })
  return { vis, view, painted, devRef }
}
/** the double buffer's flip (useDoubleBuffer's commit, or its swap): the bars proved, the layer shown */
const flipIn = (vis, proved = true) => { vis.showsCurrent = proved; try { vis.set('visible') } finally { vis.showsCurrent = false } }
const tick = async (c, rev) => {
  if (rev > 1) await act(async () => { await vi.advanceTimersByTimeAsync(9) })
  push(et(13, 20), { h: 12, l: 9, c, v: 200 + rev }, Date.now() + rev)
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
/** The answer restated while the layer is hidden, only its stamp moved; returns the two bases. */
function restamp(extra = {}) {
  const st = getBarStore()
  const base0 = st.getBaseSnapshot(K)
  answer(V1, extra)
  const base1 = st.getBaseSnapshot(K)
  return { base0, base1 }
}
const onlyTheStamp = ({ base0, base1 }) => {
  expect(base1, 'NON-VACUITY: a new base').not.toBe(base0)
  expect(base1.verifiedThrough, 'NON-VACUITY: the stamp moved').toBe(V1)
  expect(base0.verifiedThrough).toBe(V0)
  expect(sameNonBarFields(base0, base1), 'NON-VACUITY: a compared field moved').toBe(false)
  expect(sameDrawnFields(base0, base1), 'NON-VACUITY: nothing a chart draws from moved').toBe(true)
}

describe('a swap whose shown layer is behind only in the answer stamps catches it up after the paint', () => {
  it('L1 only the stamp moved, the flip proved the bars: no render in the show; counted late', () => {
    __setPressLateCatchUpForTests(true)
    const { vis, view } = mountHidden()
    const drawn = view.result.current.bars
    expect(drawn?.length, 'NON-VACUITY: the layer drew the rows').toBeGreaterThan(10)
    onlyTheStamp(restamp())
    act(() => { flipIn(vis) })
    // (the stamp the chart reads says which base it renders: the rows are the same rows either way)
    expect(view.result.current.data?.verified_through, 'the show re-rendered the layer inside the press').toBe(V0)
    expect(view.result.current.bars).toBe(drawn)
    expect(hiddenFeedStats().late).toBe(1)
    expect(hiddenFeedStats().showSync).toBe(0)
    expect(hiddenFeedStats().showSyncWhy).toEqual({})
    view.unmount()
  })

  it('L2 the switch off: the same flip catches up in the show task, and says why', () => {
    __setPressLateCatchUpForTests(false)
    const { vis, view } = mountHidden()
    const drawn = view.result.current.bars
    onlyTheStamp(restamp())
    act(() => { flipIn(vis) })
    expect(drawn?.length, 'NON-VACUITY: the layer drew the rows').toBeGreaterThan(10)
    expect(view.result.current.data?.verified_through, 'the catch-up waited with the switch off').toBe(V1)
    expect(hiddenFeedStats().showSync).toBe(1)
    expect(hiddenFeedStats().late).toBe(0)
    expect(hiddenFeedStats().showSyncWhy).toEqual({ verifiedThrough: 1 })
    view.unmount()
  })

  it('L3 the developing bar keeps moving while the catch-up waits', async () => {
    __setPressLateCatchUpForTests(true)
    const { vis, view, painted } = mountHidden()
    const drawn = view.result.current.bars
    const bases = restamp()
    onlyTheStamp(bases)
    expect(drawsSameBase(bases.base0, bases.base1), 'the developing channel does not take the store base as the one drawn').toBe(true)
    act(() => { flipIn(vis) })
    const before = painted.length
    await tick(11.1, 1)
    await tick(11.3, 2)
    expect(view.result.current.data?.verified_through, 'NON-VACUITY: still waiting at the last tick').toBe(V0)
    expect(view.result.current.bars).toBe(drawn)
    expect(painted.length - before, 'the shown candle missed ticks while the catch-up waited').toBe(2)
    expect(painted.at(-1)).toMatchObject({ c: 11.3 })
    view.unmount()
  })

  it('L4 after the paint and input quiet the catch-up runs: the store base, the new stamp', async () => {
    __setPressLateCatchUpForTests(true)
    const { vis, view } = mountHidden()
    const drawn = view.result.current.bars
    onlyTheStamp(restamp())
    act(() => { flipIn(vis) })
    expect(view.result.current.data?.verified_through, 'NON-VACUITY: waiting right after the show').toBe(V0)
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(view.result.current.data?.verified_through, 'the deferred catch-up never ran').toBe(V1)
    expect(view.result.current.bars?.length).toBe(drawn.length)
    expect(hiddenFeedStats().showSync, 'the late catch-up was counted as one made in the show').toBe(0)
    view.unmount()
  })

  for (const [name, extra, field] of [
    ['the tail status', { tail_status: 'provisional' }, 'tailStatus'],
    ['the forming flag', { newest_bar_is_forming: true }, 'newestForming'],
  ]) {
    for (const on of [true, false]) {
      it(`L5 ${name} moved with the stamp: caught up in the show task (switch ${on ? 'on' : 'off'})`, () => {
        __setPressLateCatchUpForTests(on)
        const { vis, view } = mountHidden()
        const drawn = view.result.current.bars
        const { base0, base1 } = restamp(extra)
        expect(sameDrawnFields(base0, base1), 'NON-VACUITY: a drawn field moved').toBe(false)
        act(() => { flipIn(vis) })
        expect(drawn?.length, 'NON-VACUITY: the layer drew the rows').toBeGreaterThan(10)
        expect(view.result.current.data?.verified_through, 'a drawn change waited for the paint').toBe(V1)
        expect(hiddenFeedStats().showSync).toBe(1)
        expect(hiddenFeedStats().late).toBe(0)
        // (with the switch off the stamp is the first compared field that moved; with it on, the drawn one)
        const first = Object.keys(hiddenFeedStats().showSyncWhy)
        expect(first.length).toBe(1)
        if (on) expect(first[0], 'the reason names a stamp with the switch on').toBe(field)
        view.unmount()
      })
    }
  }

  it('L6 a flip that did not prove the bars catches up in the show task whatever moved', () => {
    __setPressLateCatchUpForTests(true)
    const { vis, view } = mountHidden()
    const drawn = view.result.current.bars
    onlyTheStamp(restamp())
    act(() => { flipIn(vis, false) })
    expect(drawn?.length, 'NON-VACUITY: the layer drew the rows').toBeGreaterThan(10)
    expect(view.result.current.data?.verified_through, 'an unproved show waited for the paint').toBe(V1)
    expect(hiddenFeedStats().showSync).toBe(1)
    expect(hiddenFeedStats().late).toBe(0)
    expect(hiddenFeedStats().showSyncWhy).toEqual({ bars: 1 })
    view.unmount()
  })

  it('L7 drawsSameBase asks the same proof', () => {
    const bars = [b(1), b(2)]
    const s = (o = {}) => Object.freeze({ key: K, sym: 'SIMX', tf: '5', status: 'current', restSeen: true, bars, baseRev: 1, developing: null, verifiedThrough: 5, completeThrough: 2, ...o })
    __setPressLateCatchUpForTests(true)
    expect(drawsSameBase(s(), s({ baseRev: 2, bars: [b(1), b(2)], verifiedThrough: 6, completeThrough: 3 })), 'on: the stamps apart').toBe(true)
    // (finding 1 of the review) a copy with no server answer: its proof chooses its rows, so the stamp is a difference
    expect(drawsSameBase(s({ restSeen: false }), s({ restSeen: false, baseRev: 2, bars: [b(1), b(2)], verifiedThrough: 6 })), 'on: a local copy had its stamp released').toBe(false)
    expect(drawsSameBase(s(), s({ baseRev: 2, bars: [b(1), b(2)], verifiedThrough: 6, status: 'updating' })), 'on: a drawn field apart').toBe(false)
    expect(drawsSameBase(s(), s({ baseRev: 2, bars: [b(1), b(2, 11)], verifiedThrough: 6 })), 'on: a bar apart').toBe(false)
    __setPressLateCatchUpForTests(false)
    // (another pair: the answer is remembered per base)
    expect(drawsSameBase(s(), s({ baseRev: 2, bars: [b(1), b(2)], verifiedThrough: 6 })), 'off: a stamp is a difference, as before').toBe(false)
    expect(drawsSameBase(s(), s({ baseRev: 2, bars: [b(1), b(2)] })), 'off: nothing apart').toBe(true)
  })

  // Sat 2026-09-26 11:00 ET: no session. Friday's 5m rows, the last print 15:40 (short of the 16:00 close).
  const fri = (h, m) => Math.floor(Date.UTC(2026, 8, 25, h + 4, m) / 1000)
  const FRI_CLOSE = fri(16, 0)
  const friRows = () => { const out = []; for (let t = fri(9, 30); t <= fri(15, 40); t += 300) out.push(b(t)); return out }
  /** a saved copy joins (no server answer): the same rows each time, the proof it carries through `v` */
  const savedCopy = (v) => dispatch({ type: 'mem-hit', payload: { bars: friRows(), verified_through: v } })
  /** The scenario, with the switch `on` or off: the rows the chart draws right after the proved show and after the paint. */
  async function localProofMoves(on) {
    _resetBarStoreForTests(); memClear(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests()
    __setPressLateCatchUpForTests(on)
    clock.retarget('2026-09-26T15:00:00Z')
    const N = friRows().length
    const st = getBarStore()
    const vis = createBoardVisibility({ layer: true, current: true })
    const p = params({ _storeDevRef: { current: null }, _storeDevPaintRef: { current: vi.fn() } })
    savedCopy(fri(15, 45))                                  // a proof short of the close
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const view = renderHook(() => useBarSnapshotBars(p), { wrapper })
    const base0 = st.getBaseSnapshot(K)
    expect(base0.restSeen, 'NON-VACUITY: a copy with no server answer').toBe(false)
    expect(base0.status, 'NON-VACUITY: the copy is provisional').toBe('provisional')
    expect(edgeSettled(K, { showExtended: false }), 'NON-VACUITY: not proved through the close yet').not.toBe('closed')
    expect(view.result.current.bars?.length, 'NON-VACUITY: the stale context, the copy less its last candle').toBe(N - 1)
    act(() => { vis.set('hidden') })
    savedCopy(FRI_CLOSE + 60)                               // the same rows, proved through the close
    const base1 = st.getBaseSnapshot(K)
    expect(base1, 'NON-VACUITY: a new base').not.toBe(base0)
    expect(base1.verifiedThrough, 'NON-VACUITY: the proof moved').toBe(FRI_CLOSE + 60)
    expect(base1.status, 'NON-VACUITY: the status did not move with it').toBe('provisional')
    expect(base1.bars?.length, 'NON-VACUITY: the same rows').toBe(N)
    expect(sameDrawnFields(base0, base1), 'NON-VACUITY: only a stamp moved').toBe(true)
    expect(sameNonBarFields(base0, base1)).toBe(false)
    expect(edgeSettled(K, { showExtended: false }), 'NON-VACUITY: the store now calls the copy settled through the close').toBe('closed')
    expect(view.result.current.bars?.length, 'NON-VACUITY: the hidden layer has not re-rendered').toBe(N - 1)
    act(() => { flipIn(vis) })
    const afterShow = view.result.current.bars?.length
    const feed = hiddenFeedStats()
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
    const afterPaint = view.result.current.bars?.length
    view.unmount()
    return { N, afterShow, afterPaint, late: feed.late, showSync: feed.showSync, why: feed.showSyncWhy }
  }

  it('L8 a local copy whose proof moved: the rows drawn in the show are the rows drawn after the paint, switch on or off', async () => {
    const off = await localProofMoves(false)
    expect(off.afterShow, 'CONTROL (switch off): the show itself draws the whole copy').toBe(off.N)
    expect(off.afterPaint).toBe(off.N)
    const on = await localProofMoves(true)
    expect(on.afterShow, 'the swap showed the stale context and the catch-up after the paint drew one candle more: a second picture').toBe(on.N)
    expect(on.afterPaint, 'the rows changed after the paint').toBe(on.afterShow)
    expect(on.afterShow, 'the rows differ with the catch-up in the press and after the paint').toBe(off.afterShow)
    expect(on.late, 'a local copy had its catch-up moved after the paint').toBe(0)
    expect(on.showSync).toBe(1)
    expect(on.why).toEqual({ verifiedThrough: 1 })
  })
})
