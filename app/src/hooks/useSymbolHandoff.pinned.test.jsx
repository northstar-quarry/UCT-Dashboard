// (2026-12-10: 1h charts shown as one candle) THE COPY A SWITCH DECIDED ON STAYS HELD UNTIL IT IS SHOWN (prefetch pinForSwitch).
// A chart ready at once still waits for its panes' columns and its linked group.
//   S1 (red first) ready at once, its panes' columns not in: held from the press until it is shown, then let go
//   S2 (red first) left for another ticker first: let go then, and the next one held
//   S3 unmounted while it waits: let go
//   S5 (red first) held while the hidden layer finishes drawing it
//   S4 a source without the pin: the switch is as before
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = vi.hoisted(() => ({ pins: [], live: new Set(), columns: null, pinning: true, soon: false, report: null }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, lakePending: () => false, deepPending: () => false, holdsBars: () => true, holdsWholeSeries: () => true,
  viewDrawsNone: () => false, nothingOlder: () => true, devicePaints: () => false, deviceVerdict: () => ({ paints: false, reason: 'held:rest', held: 'rest' }),
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {}, heldRows: () => 1000,
  pinForSwitch: (sym, tf) => { if (!st.pinning) return null; const id = `${sym}_${tf}`; st.pins.push(id); st.live.add(id); return () => st.live.delete(id) },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => !st.columns, whenColumnsReady: () => st.columns.p, warmColumnsFor: () => {},
}))
vi.mock('../components/chart/flipReady', async (orig) => ({ ...(await orig()), flipReadyFor: () => false, flipSoonFor: () => st.soon, whenFlipReport: (_m, cb) => { st.report = cb; return () => {} } }))
import useSymbolHandoff, { __resetGroupRoundsForTests } from './useSymbolHandoff'

beforeEach(() => {
  vi.useFakeTimers(); __resetGroupRoundsForTests?.()
  let land; const p = new Promise((r) => { land = r })
  Object.assign(st, { pins: [], live: new Set(), columns: { p, land }, pinning: true, soon: false, report: null })
})
afterEach(() => { vi.useRealTimers() })
const start = () => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '60'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: 'NVDA' }) })
  return h
}

describe('the copy a switch is about to show', () => {
  it('S1 held from the press until shown', async () => {
    const h = start()
    expect(h.result.current, 'NON-VACUITY: it waits for its columns').toBe('A')
    expect([...st.live]).toEqual(['NVDA_60'])
    await act(async () => { st.columns.land(true); await vi.advanceTimersByTimeAsync(20) })
    expect(h.result.current).toBe('NVDA')
    expect([...st.live]).toEqual([])
    expect(st.pins, 'once').toEqual(['NVDA_60'])
  })
  it('S2 left first: let go', () => {
    const h = start()
    act(() => { h.rerender({ s: 'AMD' }) })
    expect([...st.live]).toEqual(['AMD_60'])
  })
  it('S3 unmounted while it waits: let go', () => {
    const h = start()
    h.unmount()
    expect(st.pins).toEqual(['NVDA_60'])
    expect([...st.live]).toEqual([])
  })
  it('S5 held while the hidden layer finishes drawing it', async () => {
    st.columns = null; st.soon = true
    const member = {}
    const h = renderHook(({ s }) => useSymbolHandoff(s, '60', { member }), { initialProps: { s: 'A' } })
    await act(async () => { h.rerender({ s: 'NVDA' }) })
    expect([h.result.current, typeof st.report], 'NON-VACUITY: it waits for the layer').toEqual(['A', 'function'])
    expect([...st.live]).toEqual(['NVDA_60'])
    await act(async () => { st.report() })
    expect(h.result.current).toBe('NVDA')
    expect([...st.live]).toEqual([])
  })
  it('S4 without the pin, as before', async () => {
    st.pinning = false
    const h = start()
    await act(async () => { st.columns.land(true); await vi.advanceTimersByTimeAsync(20) })
    expect(h.result.current).toBe('NVDA')
  })
})
