// THE HANDOFF'S SWITCH ON SCREEN, FOR THE HIDDEN LAYERS' GATE (lib/switchInFlight, 2026-12-18): begun when the switch starts,
// over the moment it is shown or left (never left to the SWITCH_HOLD_MAX_MS bound).
//   SI1 a held switch is busy; the watcher shows it, and busy() is false at once
//   SI2 a switch left before it was shown (unmount): busy() false at once
//   SI3 over in the task that shows it, before React's commit and its effects (the hidden layers may start in the next task)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
const st = { shows: false, join: false, prepares: 0 }
const wakes = new Set()
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.shows,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => true,
  holdsWholeSeries: () => false,
  viewDrawsNone: () => false,
  nothingOlder: () => false,
  devicePaints: () => false,
  deviceVerdict: () => ({ paints: false, reason: 'held:lake', held: 'lake' }),
  deviceHold: () => null,
  // the device's copy joins the held one synchronously, inside the call (persist.refreshDevice -> DEV.peek)
  prepareForDisplay: () => { st.prepares++; if (st.join) st.shows = true; return new Promise(() => {}) },
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  heldRows: () => 22264,
  onlyNewestUnproven: () => false,
  recheckBehind: () => null,
  recheckTail: async () => null,
  watch: (sym, tf, o, cb) => { wakes.add(cb); return () => wakes.delete(cb) },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff from './useSymbolHandoff'
import { busy, __resetSwitchInFlightForTests } from '../lib/switchInFlight'

beforeEach(() => { Object.assign(st, { shows: false, join: false, prepares: 0 }); wakes.clear(); __resetSwitchInFlightForTests(); vi.useFakeTimers() })
afterEach(() => { __resetSwitchInFlightForTests(); vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '60'), { initialProps: { s: 'MU' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe('a switch on screen holds the hidden layers back while it is on its way (lib/switchInFlight)', () => {
  it('SI1 begun at the switch, over the moment it is shown', async () => {
    const { result } = switchTo('GOOGL')
    expect(st.prepares, 'NON-VACUITY: the switch went through the prepare').toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(result.current, 'NON-VACUITY: still held').toBe('MU')
    expect(busy(), 'on its way').toBe(true)
    st.shows = true
    act(() => { for (const cb of [...wakes]) cb() })
    expect(result.current).toBe('GOOGL')
    expect(busy(), 'shown: over at once, not at the bound').toBe(false)
  })
  it('SI3 over in the very task that shows it, before the commit and its effects', async () => {
    const { result } = switchTo('GOOGL')
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(busy()).toBe(true)
    st.shows = true
    for (const cb of [...wakes]) cb()   // (no act: React has not committed yet, no effect has run)
    expect(busy()).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(result.current, 'NON-VACUITY: it was shown').toBe('GOOGL')
  })
  it('SI2 a switch left before it was shown (unmount) is over too', async () => {
    const h = switchTo('GOOGL')
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(busy()).toBe(true)
    h.unmount()
    expect(busy()).toBe(false)
  })
})
