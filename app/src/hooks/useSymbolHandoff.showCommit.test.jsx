// THE HANDOFF'S SHOW GOES THROUGH hooks/showCommit (2026-12-18): one flushSync from a microtask, the generation checked AGAIN
// inside it (a request left between the show and its microtask never shows: the class the generation exists for).
//   SH1 a show from the watcher hands its update to commitShown, and only that update makes the chart show the symbol
//   SH2 a newer request between the show and its update: the old update shows nothing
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
const handed = []
vi.mock('./showCommit', () => ({ commitShown: (fn) => { handed.push(fn) }, inRun: (fn) => fn() }))
import useSymbolHandoff from './useSymbolHandoff'
import { __resetSwitchInFlightForTests } from '../lib/switchInFlight'

beforeEach(() => { Object.assign(st, { shows: false, join: false, prepares: 0 }); wakes.clear(); handed.length = 0; __resetSwitchInFlightForTests(); vi.useFakeTimers() })
afterEach(() => { __resetSwitchInFlightForTests(); vi.useRealTimers() })

describe('the handoff shows through commitShown', () => {
  it("SH1 the watcher's show hands its update over; that update shows the symbol", async () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, '60'), { initialProps: { s: 'MU' } })
    act(() => { h.rerender({ s: 'GOOGL' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(h.result.current, 'NON-VACUITY: still held').toBe('MU')
    st.shows = true
    act(() => { for (const cb of [...wakes]) cb() })
    expect(handed, 'the show went through commitShown').toHaveLength(1)
    expect(h.result.current, 'nothing set before the handed update runs').toBe('MU')
    act(() => { handed.shift()() })
    expect(h.result.current).toBe('GOOGL')
  })
  it('SH2 a request left between the show and its update never shows', async () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, '60'), { initialProps: { s: 'MU' } })
    act(() => { h.rerender({ s: 'GOOGL' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    st.shows = true
    act(() => { for (const cb of [...wakes]) cb() })
    expect(handed).toHaveLength(1)
    const stale = handed.shift()
    st.shows = false
    act(() => { h.rerender({ s: 'AAPL' }) })     // a newer request: GOOGL is left
    act(() => { stale() })
    expect(h.result.current, 'the left request is never shown').toBe('MU')
  })
})
