// ⛔ (2026-12-09, the 12-09 miss ledger: NDII, JUDB, IQEI "committed fast, never painted") A COPY THE VIEW DRAWS NO ROW OF
// IS NOT HANDED TO THE CHART AS ITS BARS. A regular-hours view keeps only regular-session rows (chartDerived.sessionBarsOf ->
// barTime.keepRthBars). A key holding only pre-market rows reached StockChart as `bars` and left it nothing to draw: a
// black frame, no note, no paint. The chart now decides on the switch's own count (barTime.rthRowCount, prefetch
// viewDrawsNone): `bars` null, and with the server's answer in, the honest note (`data.no_data`, 'empty_window').
// Through the real hook over the real store, the wall clock pinned. Synthetic prices only.
//   P1 (red first) 5m, only pre-market rows answered: `bars` null and the no-bars note
//   C1 CONTROL: the same rows in an extended view: all of them are the bars
//   C2 CONTROL: one regular-session row among them: the rows are the bars (the view draws it)
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { useBarSnapshotBars } from './useBarSnapshotBars'
import { getBarStore, _resetBarStoreForTests } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { memClear } from '../../utils/barsMemCache'
import { sessionBarsOf } from './chartDerived'

// Tue 2026-09-22 09:36 ET (EDT): the session just opened
const clock = pinWallClock('2026-09-22T13:36:00Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const b = (t) => ({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
const fiveMin = (fromH, fromM, toH, toM) => {
  const out = []
  for (let t = et(fromH, fromM); t <= et(toH, toM); t += 300) out.push(b(t))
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
    sym: 'NDII', resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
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

const K = keyOf({ sym: 'NDII', tf: '5' })
const land = (rows) => act(() => {
  const st = getBarStore()
  st.registry.dispatch(K, { key: K, gen: st.getSnapshot(K).gen, type: 'rest-full', payload: { ticker: 'NDII', tf: '5', bars: rows } })
})
const PRE = fiveMin(8, 0, 9, 25)     // 08:00-09:25 ET: pre-market only (a debut, or a thin name before its first trade)
const view = (rows) => sessionBarsOf(rows, { intradayLike: true, isIntraday: true, showExtended: false, tf: '5' })

describe('a copy the regular-hours view draws no row of', () => {
  it('P1 only pre-market rows answered: no bars handed to the chart, and its no-bars note', () => {
    expect(view(PRE), 'NON-VACUITY: the chart\'s view of these rows is empty').toEqual([])
    const { result } = renderHook(() => useBarSnapshotBars(params()))
    land(PRE)
    expect(result.current.bars).toBeNull()
    expect(result.current.data?.no_data).toBe(true)
    expect(result.current.data?.reason).toBe('empty_window')
    expect(result.current.data?.dated).toBe(false)
  })

  it('C1 CONTROL: the same rows in an extended view are the bars', () => {
    const { result } = renderHook(() => useBarSnapshotBars(params({ showExtended: true })))
    land(PRE)
    expect(result.current.bars?.length).toBe(PRE.length)
    expect(result.current.data?.no_data).toBeFalsy()
  })

  it('C2 CONTROL: one regular-session row among them: the rows are the bars', () => {
    const rows = [...PRE, b(et(9, 30))]
    expect(view(rows).length, 'NON-VACUITY: the view draws one row').toBe(1)
    const { result } = renderHook(() => useBarSnapshotBars(params()))
    land(rows)
    expect(result.current.bars?.length).toBe(rows.length)
    expect(result.current.data?.no_data).toBeFalsy()
  })
})
