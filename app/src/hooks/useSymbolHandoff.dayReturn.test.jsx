// A DAILY CHART THE SERVER ANSWERED BEFORE THE LAST CLOSE IS NOT A HELD SET (2026-12-30, pressSwitch `dayReturn`; prefetch.dayAnswerBehind).
// Its rows cover the view and read as answered, so the switch showed it at once, with the candle of the hour it was read. Now the
// chart on screen stays until the server has answered again. (The rule: prefetch.dayReturn.test.js; the real chart: StockChart.dayReturn.test.jsx)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
const st = { behind: true, deep: false }
const wakes = new Set()
const P = vi.hoisted(() => ({ report: null, settle: null }))
const dailyMock = vi.fn(() => new Promise((r) => { P.report = r }))
const askMock = vi.fn(() => new Promise((r) => { P.settle = r }))
const releaseMock = vi.fn()
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true, peekBars: () => null, holdsBars: () => true, lakePending: () => false,
  deepPending: () => st.deep,
  heldRows: () => 5819,                                                      // the server's own rows, more than any view draws
  dayAnswerBehind: (sym, tf) => st.behind && sym !== 'AAA' && ['D', 'W', 'M'].includes(tf),
  dailyCopyRefused: (sym, tf) => st.behind && sym !== 'AAA' && ['D', 'W', 'M'].includes(tf),
  devicePaints: () => false, deviceVerdict: () => ({ paints: false, reason: 'answered', held: 'rest' }), deviceHold: () => null,
  prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: (...a) => dailyMock(...a), prefetchBarsToIDB: () => {},
  askForDisplay: (...a) => askMock(...a), releaseRefusedCopy: (...a) => releaseMock(...a),
  watch: (sym, tf, o, cb) => { wakes.add(cb); return () => wakes.delete(cb) },
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))

import useSymbolHandoff, { DAILY_HOLD_MAX_MS, HANDOFF_HANG_MS } from './useSymbolHandoff'

const wake = () => act(() => { for (const cb of [...wakes]) cb() })
const flip = (tf = 'D') => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'BBB' }) })
  return h
}
beforeEach(() => { vi.useFakeTimers(); Object.assign(st, { behind: true, deep: false }); wakes.clear(); for (const f of [dailyMock, askMock, releaseMock]) f.mockClear() })
afterEach(() => { vi.useRealTimers() })

describe('a D / W / M answer from before the last close', () => {
  it.each([['D', false], ['W', false], ['M', false], ['D', true], ['W', true]])('%s, its older history still due: %s: the chart on screen stays until the server answered again', async (tf, deep) => {
    st.deep = deep
    const { result } = flip(tf)
    expect(result.current).toBe('AAA')
    expect(askMock.mock.calls.map((c) => [c[0], c[1]]), 'the switch asks').toEqual([['BBB', tf]])
    wake()
    await act(async () => { P.report('current'); await Promise.resolve() })    // the prepare's word is about the old answer
    await act(async () => { await vi.advanceTimersByTimeAsync(DAILY_HOLD_MAX_MS + 50) })
    expect(result.current, 'its rows cover the view, and are still the old ones').toBe('AAA')
    st.behind = false
    wake()
    expect(result.current).toBe('BBB')
    expect(askMock).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: one from after it is shown at once, and nothing is asked', () => {
    for (const deep of [false, true]) {
      Object.assign(st, { behind: false, deep })
      const h = flip()
      expect(h.result.current).toBe('BBB')
      h.unmount()
    }
    expect([dailyMock.mock.calls.length, askMock.mock.calls.length]).toEqual([0, 0])
  })

  it('no answer never means no chart: past the switch\'s own bound the copy is shown, and named as released', async () => {
    const { result } = flip()
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 100) })
    expect(result.current).toBe('AAA')
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(result.current).toBe('BBB')
    expect(releaseMock).toHaveBeenCalledWith('BBB', 'D')
  })
})
