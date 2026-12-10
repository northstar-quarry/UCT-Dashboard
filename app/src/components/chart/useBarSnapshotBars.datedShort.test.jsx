// ⛔⛔ (review of #3081, the owner's decision, as #3034's cut short) A DATED D CHART SHORT OF ITS DATE IS NEVER PAINTED AS
// COMPLETE, AND A YOUNG LISTING AT A DATE PAINTS AS SOON AS NOTHING MORE IS COMING.
//   S1 the date box at 1/3/2006 on a series held from 2022 with the deep history due: loading (no bars, no error); the
//      honest note (error.historyShort) at CUT_SHORT_GIVE_UP_MS; the deep rows landing paint at once
//   S2 a young listing (~300 rows from 2025) at that date, nothing more coming: paints at once
//   S3 the same young listing with its deep history still due: loading, then paints the moment the join settles
//   S4 CONTROL: no date: the same rows paint at once
// (the original header below, for the shared fixture)
// ⛔⛔ (review of #3034, the owner's decision: a short chart must be impossible) A CUT SHORT IS NEVER PAINTED. A D/W/M key
// whose tail was cut to EDGE_TAIL_BARS while its deep history and its cover page are still out (network.cutShort) shows the
// chart's loading state (no bars, no error), never its 30 rows; it paints the moment the rows land; still short
// CUT_SHORT_GIVE_UP_MS later the chart says so honestly (`error.historyShort`), and a retry waits its own bound again.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshotBars, CUT_SHORT_GIVE_UP_MS } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'

const day = 86400
const rows = (n) => {
  const end = Math.floor(Date.UTC(2026, 10, 25) / 1000)
  return Array.from({ length: n }, (_, i) => ({ t: end - (n - 1 - i) * day, o: 10, h: 11, l: 9, c: 10.5, v: 100 }))
}

beforeEach(() => {
  _resetBarStoreForTests()
  memClear()
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})

function params(over = {}) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: 'CUTX', resolvedTf: 'D', _barsTf: 'D', _econId: null, showExtended: false, isIntraday: false,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: true, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600,
    axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('D'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => true, _intradaySmoothSwitchEnabled: () => false,
    ...over,
  }
}
const K = keyOf({ sym: 'CUTX', tf: 'D' })
const END = Math.floor(Date.UTC(2026, 10, 25) / 1000)
const land = (n) => act(() => {
  const st = getBarStore()
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: 'CUTX', tf: 'D', bars: rows(n) } })
})
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('a dated D chart and the rows it holds', () => {
  const settleCbs = new Set()
  const arm = (deep) => {
    const st = getBarStore()
    vi.spyOn(st, 'cutShort').mockReturnValue(false)
    const state = { deep }
    vi.spyOn(st, 'deepPending').mockImplementation((k) => k === K && state.deep)
    vi.spyOn(st.network, 'subscribeSettled').mockImplementation((k, cb) => { settleCbs.add(cb); return () => settleCbs.delete(cb) })
    return state
  }
  const dated = (over = {}) => params({ anchorDate: '2006-01-03', anchorWidth: 131, ...over })
  it('S1 short of its date with the deep history due: loading, the honest note at the bound, and the deep rows paint', async () => {
    vi.useFakeTimers()
    const state = arm(true)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: dated() })
    land(1100)                                                        // from 2022: not back to 2006
    expect(result.current.bars, 'a dated chart painted short of its date').toBeNull()
    expect(result.current.error).toBeUndefined()
    await wait(CUT_SHORT_GIVE_UP_MS + 50)
    expect(result.current.error?.historyShort).toBe(true)
    state.deep = false
    land(7922)                                                        // the deep join: back to 1995
    expect(result.current.bars?.length).toBe(7922)
    vi.useRealTimers()
  })
  // ⛔ (re-review of #3081, finding 1) THE DATE IS THE RIGHT EDGE: the frame reaches `width` bars to its left plus the
  // indicators' lookback (paintLog viewNeed's rule). A held page that reaches the date but not that far left paints short
  // on the left and shifts when the deep rows land
  it('S1b the date just inside the held page (100 rows at or before it): short of width + lookback, loading', () => {
    arm(true)
    const first = END - 1099 * 86400                                   // rows(1100): one per day back from END
    const date = new Date((first + 100 * 86400) * 1000).toISOString().slice(0, 10)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: dated({ anchorDate: date, anchorWidth: 131 }) })
    land(1100)
    expect(result.current.bars, `painted with ~100 rows left of the date ${date}`).toBeNull()
  })
  it('S1c CONTROL: the date far inside the held page (900 rows before it): paints', () => {
    arm(true)
    const first = END - 1099 * 86400
    const date = new Date((first + 900 * 86400) * 1000).toISOString().slice(0, 10)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: dated({ anchorDate: date, anchorWidth: 131 }) })
    land(1100)
    expect(result.current.bars?.length).toBe(1100)
  })
  it('S2 a young listing at that date, nothing more coming: paints at once', () => {
    arm(false)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: dated() })
    land(300)
    expect(result.current.bars?.length).toBe(300)
  })
  it('S3 the young listing with its deep history still due: loading, then paints the moment the join settles', () => {
    const state = arm(true)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: dated() })
    land(300)
    expect(result.current.bars).toBeNull()
    state.deep = false
    act(() => { for (const cb of [...settleCbs]) cb() })              // the join settles adding nothing (the entry did not move)
    expect(result.current.bars?.length).toBe(300)
  })
  it('S4 CONTROL: no date: the same rows paint at once', () => {
    arm(true)
    const { result } = renderHook((p) => useBarSnapshotBars(p), { initialProps: params() })
    land(1100)
    expect(result.current.bars?.length).toBe(1100)
  })
})

// ⭐⭐ (2026-12-10, the ticker sweep: 494 to 1,152 candles in a 2,100 to 7,000-bar view, for good) AN INTRADAY CHART AT A DATE
// READS A WINDOW ONCE, so it asks for the rows its view draws (the width and the averages' lookback), not the first-paint
// count; and not the 32,000 an Origin press leaves wanted.
describe('an intraday chart at a date asks for the rows its view draws', () => {
  const asked = (over) => {
    const sub = vi.spyOn(getBarStore(), 'subscribe')
    renderHook((p) => useBarSnapshotBars(p), { initialProps: params({ resolvedTf: '5', _barsTf: '5', isIntraday: true, ...over }) })
    const [key, , opts] = sub.mock.calls[0]
    return { key, depth: opts.depth }
  }
  const at = { anchorDate: '2024-05-28', anchorWidth: 7019, viewWindow: { to: Date.UTC(2024, 4, 28, 12) / 1000 } }
  it('a 7,019-bar view: its 7,419 regular-hours rows, as rows of the whole day, whatever the chart wanted before', () => {
    expect(asked({ ...at, barCount: 600 })).toEqual({ key: 'CUTX_5@to=1716897600', depth: 19000 })
  })
  it('after Origin (32,000 wanted): the same', () => { expect(asked({ ...at, barCount: 32000 }).depth).toBe(19000) })
  it('CONTROL an ordinary view, which the first page draws whole: no deeper than before', () => { expect(asked({ ...at, anchorWidth: 200, barCount: 600 }).depth).toBe(1000) })
  it('extended hours: every row is drawn', () => { expect(asked({ ...at, barCount: 600, showExtended: true }).depth).toBe(8000) })
  it('a window already answered with fewer rows: never more than it holds (they are painted; a deeper read would fill in after)', () => {
    const key = 'CUTX_5@to=1716897600'
    const st = getBarStore()
    const five = Array.from({ length: 2900 }, (_, i) => ({ t: 1716897600 - (2899 - i) * 300, o: 10, h: 11, l: 9, c: 10.5, v: 100 }))
    act(() => { st.registry.dispatch(key, { key, gen: st.getSnapshot(key).gen, type: 'rest-full', payload: { ticker: 'CUTX', tf: '5', bars: five } }) })
    expect(st.peek(key)?.restSeen, 'NON-VACUITY: answered').toBe(true)
    const held = st.peek(key).bars.length
    expect(held, 'NON-VACUITY: more than a step, short of the view').toBeGreaterThan(1000)
    const { depth } = asked({ ...at, barCount: 600 })
    expect(depth).toBe(Math.floor(held / 1000) * 1000)
    expect(depth).toBeLessThanOrEqual(held)
  })
  it('CONTROL no date: the chart own count', () => { expect(asked({ barCount: 1152 })).toEqual({ key: 'CUTX_5', depth: 1152 }) })
})
