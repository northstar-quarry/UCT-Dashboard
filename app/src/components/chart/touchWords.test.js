import { describe, it, expect } from 'vitest'
import { isCoarsePointer, isTouchPointerEvent, pressVerb, chartPickHint } from './touchWords'

// ROUND-3 #7 (lane CH): a finger taps, a mouse clicks. The phone chart's armed-mode hints and the Compare panel read
// these, so a word here is a word on an iPhone.
const win = (coarse) => ({ matchMedia: (q) => ({ matches: q === '(pointer: coarse)' ? coarse : false }) })

describe('touchWords', () => {
  it('reads the PRIMARY pointer, and never throws without matchMedia', () => {
    expect(isCoarsePointer(win(true))).toBe(true)
    expect(isCoarsePointer(win(false))).toBe(false)
    expect(isCoarsePointer({})).toBe(false)
    expect(isCoarsePointer({ matchMedia: () => { throw new Error('x') } })).toBe(false)
  })

  it('a finger or a pen is touch; a mouse or a missing pointerType is not', () => {
    expect(isTouchPointerEvent({ pointerType: 'touch' })).toBe(true)
    expect(isTouchPointerEvent({ pointerType: 'pen' })).toBe(true)
    expect(isTouchPointerEvent({ pointerType: 'mouse' })).toBe(false)
    expect(isTouchPointerEvent({})).toBe(false)
  })

  it('the verb follows the device', () => {
    expect(pressVerb(true)).toBe('tap')
    expect(pressVerb(false, true)).toBe('Click')
  })

  it('the armed hints never say "click" on touch, and the period hint names the two taps', () => {
    expect(chartPickHint('replay', true)).toBe('Tap the chart where price should cut off')
    expect(chartPickHint('replay', false)).toBe('Click the chart where price should cut off')
    expect(chartPickHint('period', true)).toBe('Tap where the period starts, then tap where it ends')
    expect(chartPickHint('period', false)).toBe('Click, hold, and drag across the chart')
    for (const k of ['replay', 'period']) expect(chartPickHint(k, true)).not.toMatch(/click|hover|drag/i)
  })
})
