// ⚡ (2026-12-31) A single chart's press shows its hidden chart in the press itself (useSoloSwitch `showNow`, hooks/useSymbolHandoff `swapInPress`),
// asking first what a linked chart's press asks. The real switch and its rules; the hidden chart is a stand-in that says it holds the ticker.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const st = vi.hoisted(() => ({ ready: true, columns: true, asked: [], told: [] }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => false }))
vi.mock('../../data/barStore/prefetch', () => ({
  peekDisplayable: (s) => s === 'AAA' || st.ready, lakePending: () => false, deepPending: () => false, holdsBars: () => true, heldRows: () => 900,
  prepareForDisplay: (s) => { st.asked.push(s); return new Promise(() => {}) }, prepareDailyForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
  warmTypedSymbol: () => {}, warmTypedCandidates: () => {}, prepareTypedDaily: () => null, deviceWarm: () => Promise.resolve(false), tailAhead: () => {}, typedBeside: () => {}, tfsAhead: () => {}, switchedTo: (s) => { st.told.push(s) },
}))
vi.mock('./engine/serverCompute', () => ({ columnsReadyFor: () => st.columns, whenColumnsReady: () => new Promise(() => {}), warmColumnsFor: () => {} }))

import useSoloSwitch from './useSoloSwitch'
import { setFlipSwap } from './flipReady'
import { __setGridOwnFrameForTests } from './pressSwitch'

let swaps, drawn
const chart = () => {
  const h = renderHook(({ s }) => useSoloSwitch(s, '5', { current: false }), { initialProps: { s: 'AAA' } })
  setFlipSwap(h.result.current.member, { can: (s) => s === drawn, apply: (s) => { if (s !== drawn) return false; swaps.push(s); return true } })
  return h
}
beforeEach(() => { swaps = []; drawn = 'BBB'; Object.assign(st, { ready: true, columns: true, asked: [], told: [] }); __setGridOwnFrameForTests(true) })
afterEach(() => __setGridOwnFrameForTests(null))

describe('the press shows the hidden chart itself', () => {
  it('N1 the ticker it holds: shown, and the host\'s write is taken in the render it arrives in, with nothing to prepare', () => {
    const { result, rerender } = chart(), seen = []
    st.ready = true
    expect(result.current.showNow('BBB')).toBe(true)
    expect([swaps, result.current.sym]).toEqual([['BBB'], 'AAA'])
    st.ready = false   // (whatever the store says of it from here on: it is on screen)
    rerender({ s: 'BBB' }); seen.push(result.current.sym)
    expect([seen, st.asked]).toEqual([['BBB'], []])
    expect(st.told, 'the live stream lets the tickers not chosen go (prefetch switchedTo): told by the press, once').toEqual(['BBB'])
  })
  it('N2 a ticker it does not hold, the switch off, and no ticker: nothing is touched', () => {
    const { result } = chart()
    expect([result.current.showNow('CCC'), result.current.showNow(null)]).toEqual([false, false])
    __setGridOwnFrameForTests(false)
    expect([result.current.showNow('BBB'), swaps, st.told]).toEqual([false, [], []])
  })
  it('N3 a linked chart\'s press would not show it now (its panes\' columns are not in, or its bars are behind): neither does this one', () => {
    const { result } = chart()
    st.columns = false
    expect(result.current.showNow('BBB')).toBe(false)
    Object.assign(st, { columns: true, ready: false })
    expect([result.current.showNow('BBB'), swaps, st.told]).toEqual([false, [], []])
  })
  it('N4 what was shown once stands for that one write: a later press of the same ticker is asked anew', () => {
    const { result, rerender } = chart()
    expect(result.current.showNow('BBB')).toBe(true)
    rerender({ s: 'BBB' })
    rerender({ s: 'AAA' })
    expect(result.current.sym).toBe('AAA')
    st.ready = false
    act(() => rerender({ s: 'BBB' }))
    expect([result.current.sym, st.asked], 'held on the old chart while it is prepared').toEqual(['AAA', ['BBB']])
  })
})
