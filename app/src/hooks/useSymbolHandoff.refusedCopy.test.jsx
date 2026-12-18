// A SAVED DAILY COPY THE CHART REFUSES IS NOT A HELD SET (2026-12-09, the 8-chart sweep: the daily chart of a linked
// group drew 180 ms after the other seven). A copy saved on an earlier day, its deep history joined, read as whole: the
// switch showed the new symbol at once and the chart, by its own daily paint authority, drew nothing until the server
// answered. prefetch.dailyCopyRefused is the chart's rule; the switch holds the old chart until that copy is answered.
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
const st = { refused: true, answered: false, device: false }
let report = null
const wakes = new Set()
const dailyMock = vi.fn(() => new Promise((r) => { report = r }))
let settleAsk = null
const releaseMock = vi.fn()
const askMock = vi.fn(() => new Promise((r) => { settleAsk = r }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, peekBars: () => null, holdsBars: () => true, lakePending: () => false,
  deepPending: () => false,                                                  // the deep history joined on an earlier visit
  heldRows: (sym, tf, o = {}) => (o.answered && !st.answered ? 0 : 5819),
  dailyCopyRefused: (sym, tf) => st.refused && !st.answered && sym !== 'AAA' && tf === 'D',
  devicePaints: () => st.device, deviceVerdict: () => ({ paints: false, reason: 'held:idb', held: 'idb' }), deviceHold: () => null,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: (...a) => dailyMock(...a), prefetchBarsToIDB: () => {},
  askForDisplay: (...a) => askMock(...a),
  releaseRefusedCopy: (...a) => releaseMock(...a),
  watch: (sym, tf, o, cb) => { wakes.add(cb); return () => wakes.delete(cb) },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

import useSymbolHandoff, { DAILY_HOLD_MAX_MS, HANDOFF_HANG_MS } from './useSymbolHandoff'
import { CHAIN_MIN_OWN_MS } from './handoffBudget'

// (hooks/showCommit: a watcher's show renders from a microtask in its task: await it)
const wake = () => act(async () => { for (const cb of [...wakes]) cb() })
const flip = (tf = 'D') => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'BBB' }) })
  return h
}
beforeEach(() => { vi.useFakeTimers(); Object.assign(st, { refused: true, answered: false, device: false }); report = null; wakes.clear(); dailyMock.mockClear(); askMock.mockClear(); settleAsk = null })
afterEach(() => { vi.useRealTimers() })

describe('a saved daily copy the chart refuses', () => {
  it('is held: the old chart stays through the report and the bound, and the answer shows the new one', async () => {
    const { result } = flip()
    expect(result.current).toBe('AAA')
    expect(dailyMock).toHaveBeenCalledTimes(1)
    expect(askMock.mock.calls.map((c) => [c[0], c[1]]), 'the prepare asks nothing for a held copy: the switch asks').toEqual([['BBB', 'D']])
    await act(async () => { report('current'); await Promise.resolve() })     // reported on the refused copy itself
    expect(result.current).toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(DAILY_HOLD_MAX_MS + 50) })
    expect(result.current, 'a chart with nothing to draw is never shown').toBe('AAA')
    st.answered = true
    await wake()
    expect(result.current).toBe('BBB')
  })

  it('a device copy the chart refuses does not land either', async () => {
    st.device = true
    const { result } = flip()
    await wake()
    expect(result.current).toBe('AAA')
    st.refused = false
    await wake()
    expect(result.current).toBe('BBB')
  })

  it('CONTROL: a copy the chart paints is shown at once, with no prepare', () => {
    st.refused = false
    expect(flip().result.current).toBe('BBB')
    expect(dailyMock).not.toHaveBeenCalled()
    expect(askMock).not.toHaveBeenCalled()
  })

  it('W and M are not asked this rule', () => {
    expect(flip('W').result.current).toBe('BBB')
  })

  it('the answer itself shows it, and one that settled with no answer shows it as a failure would', async () => {
    const a = flip()
    st.answered = true
    await act(async () => { settleAsk({}); await Promise.resolve() })
    expect(a.result.current).toBe('BBB')
    a.unmount()
    st.answered = false
    const b = flip()
    expect(b.result.current).toBe('AAA')
    await act(async () => { settleAsk(null); await Promise.resolve() })
    expect(b.result.current).toBe('BBB')
  })

  it('a newer pick gives the request up', () => {
    const { rerender } = flip()
    const signal = askMock.mock.calls[0][2].signal
    expect(signal.aborted).toBe(false)
    act(() => { rerender({ s: 'CCC' }) })
    expect(signal.aborted).toBe(true)
  })

  it('a run of fast clicks forces the last one young (a chain): shown, and the copy stays refused', async () => {
    const { result, rerender } = flip()
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 500) })
    releaseMock.mockClear()
    act(() => { rerender({ s: 'CCC' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(CHAIN_MIN_OWN_MS - 50) })
    expect(result.current, 'NON-VACUITY: held').toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(result.current, 'NON-VACUITY: forced by the run, long before its own 4 s').toBe('CCC')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS * 2) })
    expect(releaseMock).not.toHaveBeenCalled()
  })

  it('a failed prepare still shows the new symbol, and so does the hang guard', async () => {
    const a = flip()
    await act(async () => { report('error'); await Promise.resolve() })
    expect(a.result.current).toBe('BBB')
    a.unmount()
    const b = flip()
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 50) })
    expect(b.result.current).toBe('AAA')
    releaseMock.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(b.result.current).toBe('BBB')
    expect(releaseMock.mock.calls, 'the chart is told to show the copy it was waiting past').toEqual([['BBB', 'D']])
  })
})
