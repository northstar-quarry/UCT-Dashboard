// (2026-12-10) The switch shows a thin name's short rows once its prepare has reported and neither the server nor the lake
// has an older one (prefetch nothingOlder), instead of at the 4 s hang guard (GEMQ, MUNJ, XVNV in the 250-switch sweep).
//   T1 (red first) reported, nothing older: shown at once
//   T2 CONTROL reported, older rows may come: held to the hang guard; the proof rule (paintsWholeNow) is untouched
//   T3 CONTROL nothing older, the prepare not reported (its closed-bar rules): held
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null, older: false }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  holdsWholeSeries: () => false,
  viewDrawsNone: () => false,
  nothingOlder: () => st.older,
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

beforeEach(() => { st.prepared = null; st.older = false; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '1'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe('a thin intraday name shows when nothing older is coming', () => {
  it('T1 reported, nothing older: shown at once', async () => {
    st.prepared = 'current'
    st.older = true
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(result.current).toBe('THIN')
  })
  it('T2 CONTROL: older rows may come: held to the hang guard', async () => {
    st.prepared = 'current'
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 100) })
    expect(result.current).toBe('A')
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(result.current).toBe('THIN')
  })
  it('T3 CONTROL: the prepare has not reported: held', async () => {
    st.older = true
    const { result } = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current).toBe('A')
  })
})
