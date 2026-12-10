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
// (follow-up of #3380) past the bound, still short with the deep history due, the chart is never the complete history:
//   P1 (red first) expiry while still pending: the rows paint, marked partial (`_historyPartial`); the deep rows clear it
//   P2 the join settles with nothing more coming: the short chart is the truth, the marker clears
//   P3 a covering page (landing in time, or already held) never shows the marker
// (follow-up of #3381, F1) a deep read that FAILED, was SHED or answered PARTIAL (network.deepUnavailable) is not settled:
//   F1 expiry, then the read fails: the busy marker ends, the unavailable note shows the rows held (`_historyUnavailable`)
//   F2 the read fails during the hold: the rows paint at once, with the note
//   F3 the retry's covering rows clear the note · F4 CONTROL: nothing more exists: no note
// (re-review of #3381, b) S1 any first paint (a symbol switch) short while unavailable: the note · S2 CONTROL: settled: none
// (review of #3381, S1) S3 a first paint short while DUE: the loading note ('first') once still due FIRST_NOTE_DELAY_MS after
// the paint; the read then failing: the note · S4 a join landing within the delay: never the loading note · S5 a failure:
// the unavailable note at once
// (follow-up of #3381) A1 a hidden layer's self-ask uses the background rank (no cover fallback) · A2 CONTROL: shown, 'visible'
// All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createElement } from 'react'
import { renderHook, act } from '@testing-library/react'
import { BoardVisibilityContext, createBoardVisibility } from './boardVisibility'
import { useBarSnapshotBars, TF_SWITCH_EMPTY_HOLD_MS, FIRST_NOTE_DELAY_MS } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { viewNeedOfSpan } from './paintLog'
import { noteForcedCommit, clearForcedCommit } from '../../hooks/forcedCommit'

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
  const state = { deep, gone: false }
  vi.spyOn(st, 'deepPending').mockImplementation((k) => k === K && state.deep)
  // (follow-up of #3381) the deep read failed, was shed or answered partial (network.deepUnavailable)
  vi.spyOn(st, 'deepUnavailable').mockImplementation((k) => k === K && !state.deep && state.gone)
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

  // (follow-up of #3380) PAST THE BOUND, STILL SHORT WITH MORE COMING: the held rows paint, never as the complete history
  // (`_historyPartial`: StockChart keeps the pressed timeframe's pending marker on). After the paint the chart has SHOWN the
  // new timeframe (StockChart writes `_shownTfRef`), so the press is no longer a switch: the marker is remembered per key.
  const shownNow = (p, tf) => { p._shownTfRef.current = { sym: 'VSX', tf } }
  it('P1 expiry still short with the deep history due: painted, marked partial; the deep rows landing clear it', async () => {
    vi.useFakeTimers()
    arm('D', true)
    const p = params('D')
    const { result, rerender } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('D', 600)
    expect(result.current._historyPartial, 'marked while still held').toBe(false)
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 200)
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyPartial, 'a short page past the bound read as the complete history').toBe('press')
    shownNow(p, 'D'); rerender({ ...p })
    expect(result.current._historyPartial, 'the marker dropped once the new timeframe painted').toBe('press')
    land('D', 2400)
    expect(result.current._historyPartial, 'still marked after the covering rows landed').toBe(false)
  })
  it('P2 expiry still short, then the join settles with nothing more coming: the short chart is the truth, no marker', async () => {
    vi.useFakeTimers()
    const state = arm('D', true)
    const p = params('D')
    const { result, rerender } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('D', 600)
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 200)
    shownNow(p, 'D'); rerender({ ...p })
    expect(result.current._historyPartial).toBe('press')
    state.deep = false
    act(() => { for (const cb of [...settleCbs]) cb() })
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyPartial, 'marked after the join said nothing more is coming').toBe(false)
  })
  it('P3 a covering page never shows the marker (in time, or already held)', async () => {
    vi.useFakeTimers()
    arm('D', true)
    const p = params('D')
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    const seen = []
    land('D', 600); seen.push(result.current._historyPartial)
    land('D', 2400); seen.push(result.current._historyPartial)
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 200); seen.push(result.current._historyPartial)
    expect(seen).toEqual([false, false, false])
    const q = params('D')
    const held = renderHook((r) => useBarSnapshotBars(r), { initialProps: q })
    expect(held.result.current.bars?.length).toBe(2400)
    expect(held.result.current._historyPartial).toBe(false)
  })

  // (follow-up of #3381, F1) A FAILED DEEP HISTORY IS NOT A SETTLED ONE: the busy marker ends, an honest note stays
  // (`_historyUnavailable`: the rows shown), never a silent short chart and never a forever-busy one
  const fails = (state) => { state.deep = false; state.gone = true; act(() => { for (const cb of [...settleCbs]) cb() }) }
  it('F1 expiry still short, then the deep read fails: not busy, the unavailable note with the rows shown', async () => {
    vi.useFakeTimers()
    const state = arm('D', true)
    const p = params('D')
    const { result, rerender } = renderHook((q) => useBarSnapshotBars(q), { initialProps: p })
    land('D', 600)
    await wait(TF_SWITCH_EMPTY_HOLD_MS + 200)
    shownNow(p, 'D'); rerender({ ...p })
    expect(result.current._historyPartial).toBe('press')
    fails(state)
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyPartial, 'busy forever after the deep read failed').toBe(false)
    expect(result.current._historyUnavailable, 'a failed deep read left a silent short chart').toBe(600)
  })
  it('F2 the deep read fails DURING the hold: the rows paint at once, with the note (never silent)', () => {
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', 600)
    expect(result.current.bars).toBeNull()
    fails(state)
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyUnavailable).toBe(600)
    expect(result.current._historyPartial).toBe(false)
  })
  it('F3 unavailable, then the retry brings covering rows: the note clears', async () => {
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', 600)
    fails(state)
    expect(result.current._historyUnavailable).toBe(600)
    state.gone = false
    land('D', 2400)
    expect(result.current._historyUnavailable).toBe(0)
    expect(result.current._historyPartial).toBe(false)
  })
  it('F4 CONTROL: a settle with nothing more existing shows no note (the short chart is the truth)', () => {
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D') })
    land('D', 600)
    state.deep = false
    act(() => { for (const cb of [...settleCbs]) cb() })
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyUnavailable).toBe(0)
  })

  // ⛔ (re-review of #3381, b) ANY FIRST PAINT, not only a timeframe press: a symbol switch / mount whose D rows are short of
  // the view while the deep history is unavailable shows the note; settled with nothing more existing, it does not
  it('S1 a symbol switch (no timeframe press) painting short while the deep history is unavailable: the note', () => {
    const state = arm('D', true)
    state.deep = false; state.gone = true
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }) }) })
    land('D', 600)
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyUnavailable, 'a short first paint whose deep history failed was silent').toBe(600)
    expect(result.current._historyPartial).toBe(false)
  })
  // ⛔ (review of #3381, S1) a first paint while DUE, short of the view: the loading note ('first': no pressed timeframe to
  // mark); and when the read then FAILS, the unavailable note. Armed only on 'unavailable', it stayed silent.
  it('S3 a symbol switch paints 300 of a 1,000-row view while due, then the full read fails: loading, then the note', async () => {
    vi.useFakeTimers()
    const state = arm('D', true)
    const { result, rerender } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) }) })
    land('D', 300)
    expect(viewNeedOfSpan(600)).toBe(1000)
    expect(result.current.bars?.length).toBe(300)
    // (lead's rule) not at once: only once still due FIRST_NOTE_DELAY_MS after the paint (a fast join never flashes a note)
    expect(result.current._historyPartial, 'the loading note flashed at once').toBe(false)
    await wait(FIRST_NOTE_DELAY_MS + 50)
    expect(result.current._historyPartial, 'a short first paint still due after the delay read as complete').toBe('first')
    rerender(params('D', { _shownTfRef: ref({ sym: 'VSX', tf: 'D' }), _chartRef: chartShowing(600) }))   // (painted: no longer a first paint)
    fails(state)
    expect(result.current._historyPartial).toBe(false)
    expect(result.current._historyUnavailable, 'a due first paint whose read then failed stayed silent').toBe(300)
  })
  it('S4 a first paint short while due whose join lands within the delay (300 ms): never the loading note', async () => {
    vi.useFakeTimers()
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) }) })
    land('D', 300)
    const seen = [result.current._historyPartial]
    await wait(300); seen.push(result.current._historyPartial)
    state.deep = false
    land('D', 2400)                                                    // the join lands at 300 ms
    await wait(FIRST_NOTE_DELAY_MS + 200); seen.push(result.current._historyPartial)
    expect(seen, 'the note flashed on a fast join').toEqual([false, false, false])
  })
  // ⛔⛔ (2026-12-09, review of #4483) a D switch the hand-off's clock forced: no short candles before that clock ends, one clock
  it('FC1 a chain-forced D switch short while due: no candles until its clock ends, then the held rows under the note at once', async () => {
    vi.useFakeTimers()
    arm('D', true)
    noteForcedCommit('VSX', 'D', Date.now() + 3000)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) }) })
    land('D', 300)
    expect(result.current.bars, 'short candles on a forced switch').toBeNull()
    await wait(2900)
    expect(result.current.bars).toBeNull()
    await wait(200)
    expect(result.current.bars?.length, 'waited past its one clock').toBe(300)
    expect(result.current._historyPartial, 'short candles with no note').toBe('first')
    clearForcedCommit('VSX', 'D')
  })
  it('FC2 the same on a HIDDEN layer: never held (nothing of it is on screen)', async () => {
    vi.useFakeTimers()
    arm('D', true)
    noteForcedCommit('VSX', 'D', Date.now() + 3000)
    const vis = createBoardVisibility({ layer: true, current: true })
    vis.state = 'hidden'
    const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: vis }, children)
    const q = params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) })
    const { result } = renderHook((x) => useBarSnapshotBars(x), { initialProps: q, wrapper })
    land('D', 300)
    await wait(2000)   // (a hidden layer's feed re-renders in its own idle task; its clock has 1 s left)
    expect(result.current.bars?.length).toBe(300)
    clearForcedCommit('VSX', 'D')
  })
  it('FC3 CONTROL: a FIRST LOAD is never held, whatever was forced elsewhere', () => {
    arm('D', true)
    noteForcedCommit('VSX', 'D', Date.now() + 3000)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref(null), _chartRef: chartShowing(600) }) })
    land('D', 300)
    expect(result.current.bars?.length).toBe(300)
    clearForcedCommit('VSX', 'D')
  })
  it('S5 a failure right after a short first paint: the unavailable note at once, no delay', () => {
    const state = arm('D', true)
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) }) })
    land('D', 300)
    fails(state)
    expect(result.current._historyUnavailable).toBe(300)
  })
  // ⛔ (follow-up of #3381) THE SELF-ASK'S RANK: a short first paint while due asks its deep read itself; on a HIDDEN layer (the
  // double buffer's shadow, a kept board: boardHiddenNow) at the background rank with no cover fallback wanted, never beside
  // the reads of the charts on screen; on a shown chart at 'visible'
  for (const [label, state, want] of [['A1 a hidden layer', 'hidden', 'background'], ['A2 CONTROL: a shown chart', 'visible', 'visible']]) {
    it(`${label}: the self-ask of a short first paint uses the ${want} rank`, async () => {
      vi.useFakeTimers()
      arm('D', true)
      const st = getBarStore()
      const prime = vi.spyOn(st, 'deepPrime').mockImplementation(() => Promise.resolve(false))
      const once = vi.spyOn(st.network, 'fetchOnce').mockImplementation(() => Promise.resolve({}))
      const vis = createBoardVisibility({ layer: true, current: true })   // (a CURRENT layer: its base feed stays fed)
      vis.state = state
      const wrapper = ({ children }) => createElement(BoardVisibilityContext.Provider, { value: vis }, children)
      renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }), _chartRef: chartShowing(600) }), wrapper })
      land('D', 300)
      await wait(2000)   // (a hidden layer's feed re-renders in its own idle task: boardVisibility)
      expect(prime, 'the short first paint asked no deep read').toHaveBeenCalled()
      expect(prime.mock.calls.at(-1)[1]).toMatchObject({ priority: want, want: state !== 'hidden' })
      const asks = once.mock.calls.filter(([, o]) => (o?.depth || 0) > 600)
      expect(asks.length, 'no full-depth tail ask').toBeGreaterThan(0)
      expect(asks.at(-1)[1].priority).toBe(want)
    })
  }
  it('S2 CONTROL: the same first paint with nothing more existing (settled): no note', () => {
    const state = arm('D', true)
    state.deep = false
    const { result } = renderHook((q) => useBarSnapshotBars(q), { initialProps: params('D', { _shownTfRef: ref({ sym: 'OLD', tf: 'D' }) }) })
    land('D', 600)
    expect(result.current.bars?.length).toBe(600)
    expect(result.current._historyUnavailable).toBe(0)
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
