// ⛔⛔ (re-review of #3381, the lead's ruling) A SYMBOL SWITCH ONTO D/W/M WHOSE DEEP HISTORY IS UNAVAILABLE (the edge failed and
// the full read was shed or failed, or the history answered partial) DOES NOT WAIT: nothing is expected within any bound, so
// holding to the hang guard is only delay before the same short paint. It commits at once, and the chart's first paint says
// so (useBarSnapshotBars `_historyUnavailable`: tfViewShort S1). Only a DUE deep history holds.
//   H1 (D and W) the cut tail held (30 rows, answered), deep history unavailable: committed at once
//   H2 a watcher wake (the shed's settle) changes nothing: committed, never held
//   H3 the same with the deep history DUE: held (the bound decides)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { deep: false, gone: true, rows: 30, answered: true, device: false }
const watchers = new Set()
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => st.deep,
  deepUnavailable: () => st.gone,
  holdsBars: () => true,
  devicePaints: () => st.device,
  heldRows: (sym, tf, opts = {}) => (opts.answered && !st.answered ? 0 : st.rows),
  coverIfCut: () => false,
  watch: (sym, tf, opts, cb) => { watchers.add(cb); return () => watchers.delete(cb) },
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: () => Promise.resolve('current'),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true,
  whenColumnsReady: () => Promise.resolve(true),
  warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))

import useSymbolHandoff from './useSymbolHandoff'
import { HANDOFF_HANG_MS } from './handoffBudget'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(st, { deep: false, gone: true, rows: 30, answered: true, device: false })
  watchers.clear()
})
afterEach(() => { vi.useRealTimers() })

const flip = (tf) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'AAA' } })
  act(() => { h.rerender({ s: 'BBB' }) })
  return h
}
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('a symbol switch onto D/W/M whose deep history is unavailable', () => {
  for (const tf of ['D', 'W']) {
    it(`H1 ${tf}: committed at once (the note is the chart's), never held to the hang guard`, async () => {
      const { result } = flip(tf)
      await wait(50)
      expect(result.current, 'held for a deep history nothing is expected from').toBe('BBB')
    })
  }

  it('H2 the settle wakes the watcher (the shed): committed, never held', async () => {
    const { result } = flip('D')
    act(() => { for (const cb of [...watchers]) cb() })
    await wait(50)
    expect(result.current).toBe('BBB')
  })

  it('H3 CONTROL: the deep history DUE: the cut tail is held', async () => {
    st.deep = true; st.gone = false
    const { result } = flip('D')
    await wait(50)
    expect(result.current).toBe('AAA')
  })
})
