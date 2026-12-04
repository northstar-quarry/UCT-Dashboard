// ⚡ (2026-12-04, the owner's board: a symbol switch's frame carried the Themes widget's warm before its paint) THE NEIGHBOUR
// WARM RUNS AFTER THE FRAME THE SWITCH PAINTS (utils/afterPaint), never in the switch's own task; a selection that moves
// on before that frame drops the warm it left.
//   A1 a selection change warms nothing in its own task, and warms after the frame
//   A2 a selection that moves on before the frame: only the newest warm runs
// Mutation proof: the effect back to warming in its body -> A1 red; the cleanup's cancel removed -> A2 red.
import { renderHook } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../utils/prefetchBars', () => ({
  warmMemFromIDB: vi.fn(),
  prefetchBarsToIDB: vi.fn(),
  prefetchBars: vi.fn(),
  createNeighborHold: () => ({ set: vi.fn(), clear: vi.fn() }),
}))
vi.mock('./livePriceStore', () => ({ registerTickers: vi.fn(() => vi.fn()) }))

import { prefetchBars } from '../utils/prefetchBars'
import { useNeighborWarm } from './useNeighborWarm'

const LIST = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks() })
afterEach(() => { vi.useRealTimers() })
const frame = async () => { await vi.advanceTimersByTimeAsync(40) }

describe('the neighbour warm waits for the frame', () => {
  it('A1 nothing in the selection\'s own task; the warm after the frame', async () => {
    const h = renderHook(({ sel }) => useNeighborWarm(LIST, sel, 'D', { radius: 1 }), { initialProps: { sel: 'C' } })
    await frame()
    vi.clearAllMocks()
    h.rerender({ sel: 'D' })
    expect(prefetchBars, 'not in the switch\'s task').not.toHaveBeenCalled()
    await frame()
    expect(prefetchBars).toHaveBeenCalledTimes(1)
    expect(prefetchBars.mock.calls[0][0]).toEqual(['E', 'C'])
  })
  it('A2 a selection that moves on before the frame: only the newest warm runs', async () => {
    const h = renderHook(({ sel }) => useNeighborWarm(LIST, sel, 'D', { radius: 1 }), { initialProps: { sel: 'C' } })
    await frame()
    vi.clearAllMocks()
    h.rerender({ sel: 'D' })
    h.rerender({ sel: 'E' })
    await frame()
    expect(prefetchBars).toHaveBeenCalledTimes(1)
    expect(prefetchBars.mock.calls[0][0]).toEqual(['F', 'D'])
  })
})
