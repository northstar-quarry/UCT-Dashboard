import { describe, it, expect } from 'vitest'
import { newGapLock, gapLockStep } from './rightGapLock'

describe('right gap pixel lock (Margin arrows style)', () => {
  it('a member zoom out keeps the newest candle the same pixels from the price scale', () => {
    const s = newGapLock()
    expect(gapLockStep(s, 10, 6, false)).toBeNull()   // 60 px gap
    expect(gapLockStep(s, 5, 6, true)).toBe(12)        // bars halve: 12 bars = 60 px
    expect(gapLockStep(s, 5, 12, true)).toBeNull()     // the scroll it caused changes nothing
    expect(s.gapPx).toBe(60)
  })
  it('a zoom in keeps it too', () => {
    const s = newGapLock()
    gapLockStep(s, 10, 6, false)
    expect(gapLockStep(s, 20, 6, true)).toBe(3)
  })
  it('a pan (same spacing) sets the new distance', () => {
    const s = newGapLock()
    gapLockStep(s, 10, 6, false)
    expect(gapLockStep(s, 10, 9, true)).toBeNull()
    expect(s.gapPx).toBe(90)
  })
  it('an unarmed spacing change (symbol switch, reset view) is not fought, only re-read', () => {
    const s = newGapLock()
    gapLockStep(s, 10, 6, false)
    expect(gapLockStep(s, 4, 3, false)).toBeNull()
    expect(s.gapPx).toBe(12)
  })
  it('scrolled back into history (newest off screen): zoom is left alone', () => {
    const s = newGapLock()
    gapLockStep(s, 10, -40, false)
    expect(gapLockStep(s, 5, -40, true)).toBeNull()
  })
})
