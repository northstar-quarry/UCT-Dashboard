// (2026-12-11) A TYPED NAME CARRIES WHETHER THE TEXT IS IT (neighborFrames.publishTypedNext `exact`)
//   E1 a completion (exact false) is held (typedCompletionHeld); an exact name, the default, a withdrawn one, and one
//      past TYPED_NEXT_MS are not
//   E2 confirmTypedExact (the text reached it) releases it once and tells the subscribers; another text or an exact name
//      changes nothing
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as nf from './neighborFrames'

beforeEach(() => { vi.useFakeTimers(); nf.__setNeighborFramesForTests(true); nf.__resetScanForTests() })
afterEach(() => { vi.useRealTimers(); nf.__setNeighborFramesForTests(null); nf.__resetScanForTests() })

describe('the typed name and its text', () => {
  it('E1 a completion is held; exact, the default, withdrawn or expired are not', () => {
    nf.publishTypedNext('AAA', 'XLC', { exact: false })
    expect(nf.typedNextFor('AAA'), 'NON-VACUITY: it stands').toBe('XLC')
    expect(nf.typedCompletionHeld('XLC')).toBe(true)
    expect(nf.typedCompletionHeld('xlc'), 'any case').toBe(true)
    expect(nf.typedCompletionHeld('XLK')).toBe(false)
    nf.publishTypedNext('AAA', 'XLC')
    expect(nf.typedCompletionHeld('XLC'), 'the default is exact').toBe(false)
    nf.publishTypedNext('AAA', 'XLC', { exact: false })
    nf.publishTypedNext('AAA', null)
    expect(nf.typedCompletionHeld('XLC'), 'withdrawn').toBe(false)
    nf.publishTypedNext('AAA', 'XLC', { exact: false })
    vi.advanceTimersByTime(nf.TYPED_NEXT_MS + 1)
    expect(nf.typedCompletionHeld('XLC'), 'expired').toBe(false)
  })
  it('E2 the text reaching it releases it once and tells the subscribers', () => {
    const told = vi.fn()
    nf.subscribeScanNeighbors(told)
    nf.publishTypedNext('AAA', 'XLC', { exact: false })
    told.mockClear()
    expect(nf.confirmTypedExact('AAA', 'XL'), 'another text').toBe(false)
    expect(nf.confirmTypedExact('BBB', 'XLC'), 'another centre').toBe(false)
    expect(told).not.toHaveBeenCalled()
    expect(nf.confirmTypedExact('AAA', 'xlc')).toBe(true)
    expect(nf.typedCompletionHeld('XLC')).toBe(false)
    expect(told).toHaveBeenCalledWith('AAA')
    expect(nf.confirmTypedExact('AAA', 'XLC'), 'already exact').toBe(false)
    expect(nf.typedNextFor('AAA'), 'the name still stands').toBe('XLC')
  })
})
