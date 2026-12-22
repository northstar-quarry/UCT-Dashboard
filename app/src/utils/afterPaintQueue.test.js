// @vitest-environment jsdom
/* deferAfterPaint(fn): after the next frame (utils/afterPaint), in the order asked; cancellable; at once where no frame
 * is coming; the kill switch is read per call. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { deferAfterPaint, afterPaintPending, afterPaintEffectsOn, AFTER_PAINT_EFFECTS_OFF_KEY } from './afterPaintQueue'

let frames
const runFrames = () => { const q = frames; frames = []; for (const cb of q) if (cb) cb(0) }
const setHidden = (v) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => v })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
  setHidden(false)
})
afterEach(() => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete document.hidden
  localStorage.removeItem(AFTER_PAINT_EFFECTS_OFF_KEY)
})

describe('deferAfterPaint', () => {
  it('Q1 nothing runs in the asking task nor in the frame; everything runs after it, in the order asked', () => {
    const log = []
    deferAfterPaint(() => log.push('teardown'))
    deferAfterPaint(() => log.push('ask'))
    expect(log).toEqual([])
    expect(afterPaintPending()).toBe(2)
    runFrames()
    expect(log).toEqual([])
    vi.advanceTimersByTime(0)
    expect(log).toEqual(['teardown', 'ask'])
    expect(afterPaintPending()).toBe(0)
  })

  it('Q2 a cancel before the frame stops it for good and says so; after it ran, says no', () => {
    const fn = vi.fn()
    const cancel = deferAfterPaint(fn)
    expect(cancel()).toBe(true)
    runFrames(); vi.advanceTimersByTime(0)
    expect(fn).not.toHaveBeenCalled()
    const fn2 = vi.fn()
    const cancel2 = deferAfterPaint(fn2)
    runFrames(); vi.advanceTimersByTime(0)
    expect(fn2).toHaveBeenCalledTimes(1)
    expect(cancel2()).toBe(false)
  })

  it('Q3 work deferred by a deferred item runs after the NEXT frame, never inside this flush', () => {
    const log = []
    deferAfterPaint(() => { log.push('a'); deferAfterPaint(() => log.push('b')) })
    runFrames(); vi.advanceTimersByTime(0)
    expect(log).toEqual(['a'])
    runFrames(); vi.advanceTimersByTime(0)
    expect(log).toEqual(['a', 'b'])
  })

  it('Q4 one item that throws never stops the rest', () => {
    const log = []
    deferAfterPaint(() => { throw new Error('x') })
    deferAfterPaint(() => log.push('next'))
    runFrames(); vi.advanceTimersByTime(0)
    expect(log).toEqual(['next'])
  })

  it('Q5 a hidden document (no frame coming) runs it at once, as before', () => {
    setHidden(true)
    const fn = vi.fn()
    const cancel = deferAfterPaint(fn)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(cancel()).toBe(false)
  })

  it('Q6 the kill switch is read per call', () => {
    expect(afterPaintEffectsOn()).toBe(true)
    localStorage.setItem(AFTER_PAINT_EFFECTS_OFF_KEY, '1')
    expect(afterPaintEffectsOn()).toBe(false)
    localStorage.setItem(AFTER_PAINT_EFFECTS_OFF_KEY, '0')
    expect(afterPaintEffectsOn()).toBe(true)
  })
})
