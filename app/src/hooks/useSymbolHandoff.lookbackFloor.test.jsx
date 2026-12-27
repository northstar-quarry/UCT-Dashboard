// ⭐ (2026-12-26, the rig's R5 "short join": `hold prep:short:561/600:whole=no`, ~100 switches of 200-1,200 ms on 60m panes
// 65 bars across) THE 600-ROW FLOOR IS LIFTED ONLY FOR A CHART THAT SAYS WHAT IT READS. viewNeed asks a view's width plus
// VIEW_LOOKBACK_ROWS (400) and never fewer than COVER_ROWS (600). A narrow intraday view whose chart reads at most 400 rows back
// of its left edge (paintLog noteMemberLookback, written by the shown chart from chart/historyLookback) needs its width plus
// 400 (and two whole sessions back of the newest row): the held 561 rows cover it, and the switch shows them in its own task,
// with no wait on the lake's join for rows left of the view. Everything else keeps the floor:
//   L1 (red first) 60m, 65 across, lookback 252: 561 rows paint at once (route 'now', no prepare)
//   L2 CONTROL lookback unknown (never written / null): 561 rows wait (the prepare), as before
//   L3 CONTROL lookback 401 (over VIEW_LOOKBACK_ROWS): waits
//   L4 CONTROL rows one short of width + 400 (464): wait, and the prepare is handed that need (465)
//   L5 CONTROL D (not intraday): 561 rows wait for the daily set, as before
//   L6 CONTROL at a member date (a dated view reads a window sized on the need): the floor
//   L7 CONTROL 1m: two whole days is above the floor, so the floor (600) stands; 5m asks two 24-hour days (576)
//   L8 (review of #6576 R2, F-A) the switch does not know its target is a coin (an equity -> BTC switch): it counts the
//      24-hour day, so a narrow 5m pane never shows a copy short of the whole day before the newest (its previous-day
//      lines): 561 rows wait and the prepare is handed 576; 576 rows show at once
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { displayable: true, lake: true, deep: true, held: true, rows: 0, answered: true, device: false, whole: false }
const prepareMock = vi.fn(() => new Promise(() => {}))
const dailyMock = vi.fn(() => new Promise(() => {}))
const heldRows = vi.fn((sym, tf, opts = {}) => (opts.answered && !st.answered ? 0 : Math.min(st.rows, opts.upTo ?? Infinity)))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.displayable,
  lakePending: () => st.lake,
  holdsWholeSeries: () => st.whole,
  deepPending: () => st.deep,
  holdsBars: () => st.held,
  devicePaints: () => st.device,
  heldRows: (...a) => heldRows(...a),
  prepareForDisplay: (...a) => prepareMock(...a),
  prepareDailyForDisplay: (...a) => dailyMock(...a),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true,
  whenColumnsReady: () => Promise.resolve(true),
  warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))

import useSymbolHandoff, { COVER_ROWS, VIEW_LOOKBACK_ROWS, viewNeed } from './useSymbolHandoff'
import { noteMemberView, noteMemberLookback } from '../components/chart/paintLog'
import { noteMemberDate } from '../components/chart/viewDate'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(st, { displayable: true, lake: true, deep: true, held: true, rows: 0, answered: true, device: false, whole: false })
  prepareMock.mockClear(); dailyMock.mockClear(); heldRows.mockClear()
})
afterEach(() => { vi.useRealTimers() })

const flip = (tf, member) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf, { member }), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'BBB' }) })
  return h
}
/** a member whose shown chart draws `tf`, `span` bars across, reading `lookback` rows back of its left edge */
const memberOf = (tf, span, lookback) => {
  const m = {}
  noteMemberView(m, span, { tf })
  noteMemberLookback(m, lookback)
  return m
}

describe("a narrow intraday view's floor is lifted only on a known lookback", () => {
  it('L1 (red first) 60m, 65 across, lookback 252: the 561 rows held paint at once, no prepare', () => {
    const m = memberOf('60', 65, 252)
    expect(viewNeed(m, '60')).toBe(65 + VIEW_LOOKBACK_ROWS)
    st.rows = 561
    const { result } = flip('60', m)
    expect(result.current, 'a covering copy waited on the join').toBe('BBB')
    expect(prepareMock).not.toHaveBeenCalled()
  })

  it('L2 CONTROL lookback unknown: the floor, 561 rows wait (the prepare)', () => {
    const m = memberOf('60', 65, null)
    expect(viewNeed(m, '60')).toBe(COVER_ROWS)
    st.rows = 561
    expect(flip('60', m).result.current).toBe('AAA')
    expect(prepareMock).toHaveBeenCalled()
    const never = {}
    noteMemberView(never, 65, { tf: '60' })   // (a chart that never wrote one)
    expect(viewNeed(never, '60')).toBe(COVER_ROWS)
  })

  it('L3 CONTROL lookback 401 (over VIEW_LOOKBACK_ROWS): the floor', () => {
    const m = memberOf('60', 65, VIEW_LOOKBACK_ROWS + 1)
    expect(viewNeed(m, '60')).toBe(COVER_ROWS)
    st.rows = 561
    expect(flip('60', m).result.current).toBe('AAA')
  })

  it("L4 CONTROL one row short of width + 400: waits, and the prepare is handed that need", () => {
    const m = memberOf('60', 65, 252)
    st.rows = 65 + VIEW_LOOKBACK_ROWS - 1
    expect(flip('60', m).result.current).toBe('AAA')
    expect(prepareMock.mock.calls[0][2]).toMatchObject({ need: 65 + VIEW_LOOKBACK_ROWS })
  })

  it('L5 CONTROL D: the daily view keeps the floor (561 rows wait)', () => {
    const m = memberOf('D', 65, 252)
    expect(viewNeed(m, 'D')).toBe(COVER_ROWS)
    st.rows = 561
    expect(flip('D', m).result.current).toBe('AAA')
  })

  it('L6 CONTROL a view at a member date keeps the floor', () => {
    const m = memberOf('60', 65, 252)
    noteMemberDate(m, { rightMs: Date.UTC(2025, 5, 2), width: 65, tf: '60' })
    expect(viewNeed(m, '60')).toBe(COVER_ROWS)
  })

  it('L7 CONTROL 1m: two whole days are over the floor, so the floor stands', () => {
    const m = memberOf('1', 65, 252)
    expect(viewNeed(m, '1')).toBe(COVER_ROWS)
    const m5 = memberOf('5', 65, 252)
    expect(viewNeed(m5, '5'), '5m: two 24-hour days (576), over width + 400').toBe(576)
    expect(viewNeed(memberOf('5', 200, 252), '5m'), '5m wide: width + 400').toBe(600)
  })

  it('L8 an equity -> coin 5m switch, 65 across: 561 rows (the day before the newest partly held) wait for 576', () => {
    const m = memberOf('5', 65, 252)
    st.rows = 561
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5', { member: m }), { initialProps: { s: 'AAPL' } })
    act(() => { h.rerender({ s: 'BTCUSD' }) })
    expect(h.result.current, 'a coin copy short of two whole days was shown').toBe('AAPL')
    expect(prepareMock.mock.calls[0][2]).toMatchObject({ need: 576 })
    prepareMock.mockClear()
    st.rows = 576
    const h2 = renderHook(({ s }) => useSymbolHandoff(s, '5', { member: m }), { initialProps: { s: 'AAPL' } })
    act(() => { h2.rerender({ s: 'BTCUSD' }) })
    expect(h2.result.current, 'NON-VACUITY: two whole coin days show at once').toBe('BTCUSD')
  })

  it('a wide view is unchanged: width + 400 whatever the lookback', () => {
    expect(viewNeed(memberOf('60', 425, 252), '60')).toBe(425 + VIEW_LOOKBACK_ROWS)
    expect(viewNeed(memberOf('60', 425, null), '60')).toBe(425 + VIEW_LOOKBACK_ROWS)
  })

  it('...and the switch stays on the same rule once the chart says the lookback is unknown again', async () => {
    const m = memberOf('60', 65, 252)
    noteMemberLookback(m, null)
    st.rows = 561
    expect(flip('60', m).result.current).toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
  })
})
