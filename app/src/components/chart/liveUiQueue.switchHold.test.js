// ⭐⭐ (2026-12-21, RTH switch profiles) THE LIVE READOUTS WAIT FOR A SWITCH IN FLIGHT ON EVERY DEVICE (liveUiQueue.js +
// lib/switchHold): the queue's flushSync landed inside slow switches.
//   S1 a fast device, a switch in flight: the readout's tell is held, never run before the switch has painted, then once
//   S2 CONTROL: a fast device, no switch: the gate takes nothing (told at once, as before)
//   S3 a slow device: a flush due while a switch is in flight waits for that switch's paint
//   S4 a DATA listener (`liveData`) is never held, switch or not
//   S5 a fast device: a switch that never reports releases the tell at its cap (TICK_HOLD_MAX_MS)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installLiveUiQueue, liveUiGateTake, __resetLiveUiQueueForTests } from './liveUiQueue'
import { setLiveUiGate } from '../../lib/liveUiGate'
import { HIDDEN_QUIET_MS, __resetKeptCatchUpForTests } from './boardVisibility'
import { TICK_HOLD_MAX_MS, switchHoldOpen, switchHoldDone, __resetSwitchHoldForTests } from '../../lib/switchHold'

const SLOW = { on: false }
beforeEach(() => {
  vi.useFakeTimers()
  __resetSwitchHoldForTests(() => Date.now())
  __resetLiveUiQueueForTests()
  __resetKeptCatchUpForTests()
  SLOW.on = false
  installLiveUiQueue(() => SLOW.on)
})
afterEach(() => {
  __resetLiveUiQueueForTests()
  __resetSwitchHoldForTests()
  setLiveUiGate(null)
  vi.useRealTimers()
})

describe('the live readouts wait for a switch in flight', () => {
  it('S1 a fast device: held while the switch is in flight, told once after its paint', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    expect(liveUiGateTake(fn)).toBe(true)
    expect(liveUiGateTake(fn)).toBe(true)
    vi.advanceTimersByTime(TICK_HOLD_MAX_MS - 50)
    expect(fn, 'never in front of the switch').not.toHaveBeenCalled()
    switchHoldDone('g')
    vi.advanceTimersByTime(HIDDEN_QUIET_MS + 10)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('S2 CONTROL: a fast device with no switch in flight: the gate takes nothing', () => {
    const fn = vi.fn()
    expect(liveUiGateTake(fn)).toBe(false)
  })

  it('S3 a slow device: the flush due meanwhile waits for the switch to paint', () => {
    SLOW.on = true
    switchHoldOpen('g')
    const fn = vi.fn()
    expect(liveUiGateTake(fn)).toBe(true)
    vi.advanceTimersByTime(100)
    expect(fn).not.toHaveBeenCalled()
    switchHoldDone('g')
    vi.advanceTimersByTime(HIDDEN_QUIET_MS + 10)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('S4 a DATA listener is never held', () => {
    switchHoldOpen('g')
    const fn = vi.fn(); fn.liveData = true
    expect(liveUiGateTake(fn)).toBe(false)
  })

  it('S5 a switch that never reports releases the tell at its cap', () => {
    switchHoldOpen('g')
    const fn = vi.fn()
    liveUiGateTake(fn)
    vi.advanceTimersByTime(TICK_HOLD_MAX_MS - 1)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(HIDDEN_QUIET_MS + 10)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
