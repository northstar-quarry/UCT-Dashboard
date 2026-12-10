// (2026-12-10) The switch shows a thin name's short rows once its prepare has reported and neither the server nor the lake
// has an older one (prefetch nothingOlder), instead of at the 4 s hang guard (GEMQ, MUNJ, XVNV in the 250-switch sweep).
//   T1 (red first) reported, nothing older: shown at once
//   T2 CONTROL reported, older rows may come: held to the hang guard; the proof rule (paintsWholeNow) is untouched
//   T3 CONTROL nothing older, the prepare not reported (its closed-bar rules): held
// (2026-12-10, the extended-hours sweep) ...and a quiet name's answer that reads a bar behind the clock (peekDisplayable false)
//   Q1 (red first) reported, it covers the view, only its newest closed bar unproved: shown at once
//   Q2 CONTROL more than that bar unproved · Q3 CONTROL short of the view · Q4 CONTROL not reported · Q5 not the server's
//      answer: each held
//   Q6 the server's answer landing AFTER the report (a saved copy reported first): shown on it
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null, older: false, shows: true, rows: 4, newest: false, answered: true, wake: null }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.shows,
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
  heldRows: (s, t, o = {}) => (o.answered && !st.answered ? 0 : st.rows),
  onlyNewestUnproven: () => st.newest,
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff from './useSymbolHandoff'

beforeEach(() => { Object.assign(st, { prepared: null, older: false, shows: true, rows: 4, newest: false, answered: true }); vi.useFakeTimers() })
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

describe('a quiet name just after a bar closed (the server proves "no trade" 30 s late)', () => {
  const quiet = (over = {}) => Object.assign(st, { prepared: 'updating', shows: false, rows: 1005, newest: true, ...over })
  const after = async (ms = 20) => {
    const h = switchTo('FTI')
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    return h.result
  }
  it('Q1 reported, the answer covers the view, only its newest bar unproved: shown at once', async () => {
    quiet()
    expect((await after()).current, 'held to the 4 s hang guard').toBe('FTI')
  })
  it('Q2 CONTROL more than the newest bar unproved: held', async () => {
    quiet({ newest: false })
    expect((await after(1000)).current).toBe('A')
  })
  it('Q3 CONTROL short of the view: held', async () => {
    quiet({ rows: 468 })
    expect((await after(1000)).current).toBe('A')
  })
  it('Q4 CONTROL the prepare has not reported (its roll hold still runs): held', async () => {
    quiet({ prepared: null })
    expect((await after(1000)).current).toBe('A')
  })
  it("Q5 / Q6 not the server's answer: held; shown when it lands", async () => {
    quiet({ answered: false })
    const result = await after(1000)
    expect(result.current).toBe('A')
    st.answered = true
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(result.current).toBe('FTI')
  })
})
