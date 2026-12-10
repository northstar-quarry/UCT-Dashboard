// ⛔ (2026-12-09, the 12-09 miss ledger: NDII 5m "commit+7ms rest/held:rest", never painted) THE SWITCH NEVER COMMITS A COPY
// THE CHART'S VIEW DRAWS NO ROW OF. paintsWholeNow read a held-row count of 0 as "a source that cannot count rows" and
// committed at once (route 'now') whenever the lake was not due. But the store counts the rows the view DRAWS (prefetch
// heldRows, barTime.rthRowCount): a key holding only pre-market rows counts 0 too, and the chart's view of it is empty
// (useBarSnapshotBars `_viewDrawsNone`). Now that counted zero (prefetch.viewDrawsNone) is a copy short of the view like
// any other: shown at once only on proof that nothing more is coming (holdsWholeSeries), else prepared.
//   D1 (red first) a held copy the view draws none of, the lake not due, no proof of the whole series: not shown at once,
//      the switch prepares (the old rule committed it in the same tick)
//   D2 ...and commits on the prepare's report (the server's answer is in: the chart shows its own note)
//   C1 CONTROL: a 0 from a source that cannot count (viewDrawsNone false): committed at once, as before
//   C2 CONTROL: the store proves the whole series held: committed at once (the chart says it has no bars yet)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { displayable: true, lake: false, deep: false, held: true, rows: 0, device: false, whole: false, drawsNone: true }
let resolvePrepare = null
const prepareMock = vi.fn(() => new Promise((r) => { resolvePrepare = r }))
const drawsNone = vi.fn(() => st.drawsNone)
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.displayable,
  lakePending: () => st.lake,
  holdsWholeSeries: () => st.whole,
  viewDrawsNone: (...a) => drawsNone(...a),
  deepPending: () => st.deep,
  holdsBars: () => st.held,
  devicePaints: () => st.device,
  heldRows: () => st.rows,
  prepareForDisplay: (...a) => prepareMock(...a),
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
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))

import useSymbolHandoff from './useSymbolHandoff'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(st, { displayable: true, lake: false, deep: false, held: true, rows: 0, device: false, whole: false, drawsNone: true })
  prepareMock.mockClear(); drawsNone.mockClear(); resolvePrepare = null
})
afterEach(() => { vi.useRealTimers() })

const flip = (tf) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'NDII' }) })
  return h
}

describe('the switch never commits a copy the chart draws no row of', () => {
  it('D1 a held copy the view draws none of (5m, the lake not due): not shown at once, prepared', () => {
    const { result } = flip('5')
    expect(drawsNone, 'NON-VACUITY: the switch asked the store\'s rule').toHaveBeenCalled()
    expect(result.current, 'the outgoing chart stays whole').toBe('AAA')
    expect(prepareMock).toHaveBeenCalled()
  })

  it('D2 ...and commits on the prepare\'s report', async () => {
    const { result } = flip('5')
    expect(result.current).toBe('AAA')
    await act(async () => { resolvePrepare('current'); await vi.advanceTimersByTimeAsync(0) })
    expect(result.current).toBe('NDII')
  })

  it('D1 at 1h too (the `rth` key)', () => {
    const { result } = flip('60')
    expect(result.current).toBe('AAA')
    expect(prepareMock).toHaveBeenCalled()
  })

  it('C1 CONTROL: a 0 from a source that cannot count rows: committed at once, as before', () => {
    st.drawsNone = false
    const { result } = flip('5')
    expect(result.current).toBe('NDII')
    expect(prepareMock).not.toHaveBeenCalled()
  })

  it('C2 CONTROL: the whole series held (nothing more is coming): committed at once', () => {
    st.whole = true
    const { result } = flip('5')
    expect(result.current).toBe('NDII')
  })
})
