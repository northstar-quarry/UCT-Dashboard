// ⭐ (2026-12-15) THE LIVE READOUTS' SLOW-DEVICE PROBE that pressBoard.js installs (liveUiQueue.js `installLiveUiQueue`):
//   S1 slow on a measured slow device (pressBoard.slowPressDevice) or while the page starves transitions
//      (boardVisibility.transitionsStarve); unmeasured and CONTROL a fast PC: not slow (the readouts told at once, as before)
// Mutation proof (remote run): the `installLiveUiQueue(liveUiSlowDevice)` line removed -> S1 red; the probe without
// `transitionsStarve()` -> S1 red.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  notePressRenderCost, __resetPressRenderForTests, PRESS_RENDER_SAMPLES, noteTransitionStarved, __resetTransitionStarveForTests,
  TRANSITION_STARVE_ON_COUNT,
} from './boardVisibility'
import { PRESS_RENDER_SLOW_MS, liveUiSlowDevice } from './pressBoard'
import { liveUiSlowNow as liveUiSlow } from './liveUiQueue'

const samples = (ms) => { for (let i = 0; i < PRESS_RENDER_SAMPLES; i++) notePressRenderCost(ms) }
beforeEach(() => { __resetPressRenderForTests(); __resetTransitionStarveForTests() })
afterEach(() => { __resetPressRenderForTests(); __resetTransitionStarveForTests() })

describe('the live readouts\' slow-device probe (installed by pressBoard.js)', () => {
  it('S1 slow on a measured slow device or a page starving transitions; unmeasured and a fast PC are not', () => {
    expect(liveUiSlow(), 'decided before anything was measured').toBe(false)
    samples(30)
    expect(liveUiSlow(), 'CONTROL: a fast PC').toBe(false)
    __resetPressRenderForTests()
    samples(PRESS_RENDER_SLOW_MS + 30)
    expect(liveUiSlow(), 'a measured slow device').toBe(true)
    __resetPressRenderForTests()
    expect(liveUiSlow()).toBe(false)
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('retarget')
    expect(liveUiSlow(), 'a page starving transitions').toBe(true)
    expect(liveUiSlowDevice()).toBe(true)
  })
})
