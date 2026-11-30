// ⛔⛔ (re-review of #3381, b) A SYMBOL SWITCH ONTO D/W/M WHOSE DEEP HISTORY FAILED IS NOT ONE WHOSE HISTORY SETTLED. The edge
// failed and the full read was shed (or failed, or the history answered partial): deepPending reads false and the settle
// wakes the switch's watcher at once. Read as "nothing more is coming", the switch committed the 30-row cut tail at once and
// silently. Now deepUnavailable counts as still due here (useSymbolHandoff deepDueOrUnavailable): the hold runs its bound.
//   H1 (red first) the cut tail held (30 rows, answered), deep history unavailable: no commit before the hang guard, then
//      the guard commits (the chart shows its own honest state: useBarSnapshotBars cut short / the unavailable note)
//   H2 the same through a watcher wake (the settle's subscribers fire on the shed): still no commit before the bound
//   H3 CONTROL: the join settled with nothing more existing (not unavailable): the held set is the whole chart, at once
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
    it(`H1 ${tf}: the cut tail is not committed before the hang guard; the guard then commits`, async () => {
      const { result } = flip(tf)
      expect(result.current, 'the cut tail committed at once').toBe('AAA')
      await wait(HANDOFF_HANG_MS - 200)
      expect(result.current, 'committed before the bound').toBe('AAA')
      await wait(400)
      expect(result.current, 'the hang guard never let the member move on').toBe('BBB')
    })
  }

  it('H2 the settle wakes the watcher (the shed): still no commit before the bound', async () => {
    const { result } = flip('D')
    await wait(50)
    act(() => { for (const cb of [...watchers]) cb() })
    await wait(50)
    expect(result.current, 'the wake committed the cut tail').toBe('AAA')
  })

  it('H3 CONTROL: nothing more exists (settled, not unavailable): the held set commits at once', async () => {
    st.gone = false
    const { result } = flip('D')
    await wait(50)
    expect(result.current).toBe('BBB')
  })
})
