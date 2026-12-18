// THE ROLL HOLD THAT WAITED FOR NOTHING (2026-12-11, the market-hours sweep on production: 15 typed 60m presses between 09:40
// and 10:29 ET held 75-209 ms, GOOGL 174 ms, IONQ 116, LYB 106, `wait=roll pre=held:lake`). The prepare's synchronous start
// (its urgent device read, prefetch `_deviceRead`) joined a fresh device copy holding today's 09:30 bar from the device's
// recently-read cache BEFORE the switch's watcher subscribed, so no change came after it: nothing looked again until the
// switch's own request answered.
//   J1 (red first) the entry turns paintable inside the prepare's synchronous start: shown at once, no wake, no answer
//   J2 CONTROL it does not: held; the watcher still shows it on the change that makes it paintable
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

beforeEach(() => { Object.assign(st, { shows: false, join: false, prepares: 0 }); wakes.clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '60'), { initialProps: { s: 'MU' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

describe("a copy made paintable by the prepare's own synchronous start", () => {
  it('J1 is shown at once: no wake, no answer', async () => {
    st.join = true
    const { result } = switchTo('GOOGL')
    expect(st.prepares, 'NON-VACUITY: the switch went through the prepare').toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5) })
    expect(result.current, 'held until the switch\'s own answer (the roll hold)').toBe('GOOGL')
  })
  it('J2 CONTROL a copy still not paintable is held; the watcher shows it when it becomes so', async () => {
    const { result } = switchTo('GOOGL')
    expect(st.prepares).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current).toBe('MU')
    st.shows = true
    await act(async () => { for (const cb of [...wakes]) cb() })
    expect(result.current).toBe('GOOGL')
  })
})
