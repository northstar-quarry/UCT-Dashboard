// ⛔⛔ (2026-11-28, cloud A/B 46156650194 B runs 7-8: VISIBLE_CHANGE on 12 dated typed D switches, a -3,208-bar time shift
// 96 ms after shown) A DATED D/W/M SWITCH NEEDS THE ROWS BACK THROUGH THE DATE. At a member date (chart/viewDate) the plain
// D key is read; its first paint must already hold every row from the newest back through the date's frame, or the chart
// frames the cover page's earliest bars and jumps to the date when the deep history lands.
//   N1 viewNeed at a date: the weekdays since the date + the view's span + the lookback (D), weeks (W), months (M)
//   N2 a dated D switch holding a cover page (1,100 rows, answered) with the deep history still due HOLDS; it shows when
//      the deep join settles with the rows (never the cover page framed at its earliest)
//   N3 CONTROL: no member date: the same cover page shows at once (the view's need is met)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { rows: 1100, deep: true }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => st.deep,
  holdsBars: () => true,
  devicePaints: () => false,
  heldRows: () => st.rows,
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true,
  whenColumnsReady: () => Promise.resolve(true),
  warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))

import useSymbolHandoff from './useSymbolHandoff'
import { noteMemberView, viewNeed, VIEW_LOOKBACK_ROWS } from '../components/chart/paintLog'
import { noteMemberDate } from '../components/chart/viewDate'
import { COVER_ROWS } from '../data/barStore/coverRows'

const NOW = Date.parse('2026-11-27T21:00:00Z')
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); Object.assign(st, { rows: 1100, deep: true }) })
afterEach(() => { vi.useRealTimers() })

const at2006 = (span = 131) => {
  const m = {}
  noteMemberView(m, span)
  noteMemberDate(m, { rightMs: Date.parse('2006-01-03T12:00:00Z'), offset: 0.5, width: span, tf: 'D' })
  return m
}
const flip = (tf, member) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf, { member }), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'BBB' }) })
  return h
}

describe('a dated D/W/M switch needs the rows back through the date', () => {
  it('N1 viewNeed at a date counts the bars since it, plus the span and the lookback', () => {
    const m = at2006(131)
    const d = viewNeed(m, 'D', NOW)
    // 2006-01-03 -> 2026-11-27: ~20.9 years of weekdays (about 5,450), never fewer
    expect(d).toBeGreaterThan(5400 + 131 + VIEW_LOOKBACK_ROWS)
    expect(d).toBeLessThan(5500 + 131 + VIEW_LOOKBACK_ROWS)
    expect(viewNeed(m, 'W', NOW)).toBeGreaterThan(1080 + 131)
    expect(viewNeed(m, 'M', NOW)).toBeGreaterThan(250 + 131)
    expect(viewNeed(m, '15', NOW), 'intraday reads a window at the date: the base need').toBe(Math.max(COVER_ROWS, 131 + VIEW_LOOKBACK_ROWS))
    expect(viewNeed(m), 'no timeframe: the base need').toBe(Math.max(COVER_ROWS, 131 + VIEW_LOOKBACK_ROWS))
  })

  it('N2 a dated D switch on a cover page with the deep history due holds; it shows when the deep rows land', async () => {
    const { result } = flip('D', at2006())
    expect(result.current, 'the cover page does not reach 2006').toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })   // past DAILY_HOLD_MAX_MS
    expect(result.current).toBe('AAA')
    st.rows = 7922; st.deep = false                                      // the deep join lands: back through 2006
    await act(async () => { await vi.advanceTimersByTimeAsync(60) })
    expect(result.current).toBe('BBB')
  })

  it('N3 CONTROL: no member date: the same cover page shows at once', () => {
    const m = {}
    noteMemberView(m, 131)
    expect(flip('D', m).result.current).toBe('BBB')
  })

  // (review of #3081) A YOUNG LISTING AT A DATE (listed after it): its whole history is short of any dated need
  it('N4 a young listing at a date (300 rows), its deep join settled: shows at once', () => {
    st.rows = 300; st.deep = false
    expect(flip('D', at2006()).result.current).toBe('BBB')
  })
  it('N5 ...its deep history still due: holds, and shows the moment the join settles (nothing more coming)', async () => {
    st.rows = 300; st.deep = true
    const { result } = flip('D', at2006())
    expect(result.current).toBe('AAA')
    st.deep = false
    await act(async () => { await vi.advanceTimersByTimeAsync(30) })
    expect(result.current).toBe('BBB')
  })
})

