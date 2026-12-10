// (2026-12-10) The switch shows a thin name's rows once they are 'settled' (prefetch settleShort: asked in full once more,
// nothing older, the lake not due), instead of at the 4 s hang guard (GEMQ, MUNJ, XVNV in the 250-switch sweep).
//   T1 (red first) the prepare reports 'current', short and unproved, and the settle says 'settled': shown at once
//   T2 CONTROL the settle says no: held to the hang guard; the proof rule (paintsWholeNow) is untouched
//   T3 CONTROL the member moved on before it settled: the row left never shows
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null, settle: null }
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
  settleShort: () => Promise.resolve(st.settle?.() ?? null),
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff from './useSymbolHandoff'

beforeEach(() => { st.prepared = null; st.settle = null; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '1'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe('a thin intraday name shows on a settled prepare', () => {
  it('T1 settled: shown at once', async () => {
    st.prepared = 'current'
    st.settle = () => 'settled'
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
  it('T3 CONTROL: the member moved on before it settled: the row left never shows', async () => {
    st.prepared = 'current'
    st.settle = () => new Promise((resolve) => setTimeout(() => resolve('settled'), 600))
    const h = switchTo('THIN')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    st.settle = () => new Promise(() => {})
    act(() => { h.rerender({ s: 'NEXT' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(h.result.current).toBe('A')
  })
})
