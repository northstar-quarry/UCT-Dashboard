// (2026-12-10) The switch shows a thin name's rows when its prepare reports them 'settled' (prefetch _settleShort: asked in
// full twice, nothing older, the lake not due), instead of at the 4 s hang guard (GEMQ, MUNJ, XVNV in the 250-switch sweep).
//   T1 (red first) 'settled' commits the short copy at once
//   T2 CONTROL 'current' on the same rows still holds to the hang guard: the proof rule (paintsWholeNow) is untouched
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  holdsWholeSeries: () => false,
  viewDrawsNone: () => false,
  devicePaints: () => false,
  deviceVerdict: () => ({ paints: false, reason: 'held:rest', held: 'rest' }),
  prepareForDisplay: () => (st.prepared ? Promise.resolve(st.prepared) : new Promise(() => {})),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  heldRows: () => 4,
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff from './useSymbolHandoff'

beforeEach(() => { st.prepared = null; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '1'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe('a thin intraday name shows on a settled prepare', () => {
  it('T1 settled: shown at once', async () => {
    st.prepared = 'settled'
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(result.current).toBe('THIN')
  })
  it('T2 CONTROL: current on rows short of the view and unproved: held to the hang guard', async () => {
    st.prepared = 'current'
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 100) })
    expect(result.current).toBe('A')
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(result.current).toBe('THIN')
  })
})
