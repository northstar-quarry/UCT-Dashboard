// lib/switchHold.js: a live paint waits while a switch is in flight, and runs in the task after the switch's frame.
//   H1 no switch in flight: nothing is held (the caller paints at once, as before)
//   H2 a press holds a paint; the press's end releases it in the NEXT task, never inside the end's own call (the stamp runs in
//      the frame's callbacks: the paint follows them)
//   H3 a paint held twice runs once
//   H4 a press that never reports stops holding TICK_HOLD_MAX_MS after it opened (the held paint runs then)
//   H5 a newer press keeps holding after an older one ends
//   H6 presses one after another never hold a paint longer than TICK_HOLD_STARVE_MS
//   H7 a cancelled paint never runs
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  TICK_HOLD_MAX_MS, TICK_HOLD_STARVE_MS, afterSwitchPaint, cancelAfterSwitchPaint, switchHeld, switchHoldOpen, switchHoldDone,
  switchHoldStats, __resetSwitchHoldForTests,
} from './switchHold'

let now = 1000
beforeEach(() => { vi.useFakeTimers(); now = 1000; __resetSwitchHoldForTests(() => now) })
afterEach(() => { __resetSwitchHoldForTests(); vi.useRealTimers() })
const advance = (ms) => { now += ms; vi.advanceTimersByTime(ms) }

describe('the live paints wait for a switch in flight', () => {
  it('H1 no switch in flight: nothing is held', () => {
    const fn = vi.fn()
    expect(switchHeld()).toBe(false)
    expect(afterSwitchPaint(fn)).toBe(false)
    advance(TICK_HOLD_STARVE_MS)
    expect(fn).not.toHaveBeenCalled()
  })

  it('H2 held while the press is in flight; released in the task after its end', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    expect(switchHeld()).toBe(true)
    expect(afterSwitchPaint(fn)).toBe(true)
    advance(50)
    expect(fn).not.toHaveBeenCalled()
    switchHoldDone('g')
    expect(fn, 'never inside the stamp itself').not.toHaveBeenCalled()
    expect(switchHeld()).toBe(false)
    advance(0)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(switchHoldStats()).toMatchObject({ held: 1, released: 1, capped: 0, waiting: 0 })
  })

  it('H3 a paint held twice runs once', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    afterSwitchPaint(fn); afterSwitchPaint(fn)
    switchHoldDone('g'); advance(0)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('H4 a press that never reports holds at most TICK_HOLD_MAX_MS', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    afterSwitchPaint(fn)
    advance(TICK_HOLD_MAX_MS - 1)
    expect(fn).not.toHaveBeenCalled()
    advance(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(switchHeld(), 'the expired press holds nothing more').toBe(false)
    expect(afterSwitchPaint(vi.fn())).toBe(false)
  })

  it('H5 a newer press keeps holding after an older one ends', () => {
    switchHoldOpen('a')
    const fn = vi.fn()
    afterSwitchPaint(fn)
    advance(30)
    switchHoldOpen('b')
    switchHoldDone('a'); advance(0)
    expect(fn).not.toHaveBeenCalled()
    advance(20)
    switchHoldDone('b'); advance(0)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('H6 presses one after another hold a paint at most TICK_HOLD_STARVE_MS', () => {
    const fn = vi.fn()
    switchHoldOpen('p0')
    afterSwitchPaint(fn)
    let i = 0
    while (now - 1000 < TICK_HOLD_STARVE_MS - 100) { advance(100); switchHoldOpen(`p${++i}`) }
    expect(fn).not.toHaveBeenCalled()
    advance(100)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(switchHoldStats().capped).toBe(1)
  })

  it('H7 a cancelled paint never runs', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    afterSwitchPaint(fn)
    cancelAfterSwitchPaint(fn)
    switchHoldDone('g'); advance(TICK_HOLD_MAX_MS)
    expect(fn).not.toHaveBeenCalled()
  })
})
