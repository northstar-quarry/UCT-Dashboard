// A HELD SWITCH LOOKS AGAIN WHILE ITS HOLD STANDS (2026-12-15, the live sweep: AGYS breadth 5m held `behind:unknown` to its
// 4 s hang guard). With the device store on (the member default) the switch is woken by prefetch.watch (a repair, a device
// copy, the answer), never a POLL_MS poll: a rule of the CLOCK that turns with no answer, no frame and no store word
// (recheckBehind null) woke nothing, so the hold ran to its guard. useSymbolHandoff `recheckSoon` now looks again at most
// HOLD_LOOK_MS apart while the hold stands. A look reads the store (`settled`, `releasable`), never asks for anything.
//   W9 (red first) the reason turns with nothing to wake it: shown within HOLD_LOOK_MS, nothing asked
//   W9c CONTROL the reason never turns: held to the hang guard, and the looks asked nothing
// (The same case in useSymbolHandoff.nothingOlder runs with the device store OFF, whose POLL_MS poll already looks every
// 25 ms: it cannot fail there, so it lives here.)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS, REPORTED_HOLD_MAX_MS, HOLD_LOOK_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
const st = { why: 'proof-short', asks: [], watched: 0 }
const wakes = new Set()
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => false,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  holdsWholeSeries: () => false,
  viewDrawsNone: () => false,
  nothingOlder: () => false,
  olderWindowEmpty: () => false,
  devicePaints: () => false,
  deviceVerdict: () => ({ paints: false, reason: 'held:rest', held: 'rest' }),
  deviceHold: () => null,
  prepareForDisplay: () => Promise.resolve('authoritative'),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  heldRows: () => 5,                                       // this page's answer, short of the view: the tail ask cannot cover it
  onlyNewestUnproven: () => false,
  newestBarWhy: () => st.why,
  recheckBehind: () => null,                               // no store word: nothing names an instant
  recheckTail: (...a) => { st.asks.push(a); return Promise.resolve(null) },
  watch: (sym, tf, o, cb) => { st.watched++; wakes.add(cb); return () => wakes.delete(cb) },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
import useSymbolHandoff from './useSymbolHandoff'

beforeEach(() => { Object.assign(st, { why: 'proof-short', asks: [], watched: 0 }); wakes.clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const switchTo = (to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, '5'), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('a held switch looks again while its hold stands (device store on: no poll)', () => {
  it('W9 a hold whose reason turns with nothing to wake it is looked at again: shown within HOLD_LOOK_MS, nothing asked', async () => {
    const { result } = switchTo('AGYS')
    await wait(REPORTED_HOLD_MAX_MS + 500)                 // the release's bound passed while the rule still refused
    expect(st.watched, 'NON-VACUITY: woken by the store watch, not a poll').toBeGreaterThan(0)
    expect(result.current, 'NON-VACUITY: held past the release bound').toBe('A')
    st.why = null                                          // the rule turns: no answer, no frame, no wake
    await wait(HOLD_LOOK_MS + 50)
    expect(result.current, 'stranded until the 4 s hang guard').toBe('AGYS')
    expect(st.asks.length, 'a look is a read, never a request').toBe(0)
  })
  it('W9c CONTROL the reason never turns: held to the hang guard; the looks asked nothing', async () => {
    const { result } = switchTo('AGYS')
    await wait(HANDOFF_HANG_MS - 200)
    expect(result.current).toBe('A')
    expect(st.asks.length).toBe(0)
    await wait(400)
    expect(result.current, 'the hang guard still bounds it').toBe('AGYS')
  })
})
