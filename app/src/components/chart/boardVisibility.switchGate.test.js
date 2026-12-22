// A HIDDEN LAYER'S PASS WAITS FOR A SWITCH THE MEMBER CAN SEE (lib/switchInFlight, 2026-12-18). The slow-PC traces: the device
// worker's replies waited p50 175 ms in the page's queue, behind the hidden layers' passes, while the chart on screen waited
// for that reply. Fake timers, no input in the way (the press is older than HIDDEN_QUIET_MS):
//   G1 a prompt pass (whenInputQuiet) does not run while a switch is on its way (200 ms in)...
//   G2 ...runs once, in a task of its own, right after the switch ends
//   G3 ...and at SWITCH_HOLD_MAX_MS when the switch never ends
//   G4 CONTROL: no switch on its way: the prompt pass runs at once, as before
//   G5-G7 the same three for the aimed layer's press pass (after the input's frame)
//   G8 with no `scheduler` global at all, the same (nothing here leans on it)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, noteBoardInput, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'
import { begin, end, busy, SWITCH_HOLD_MAX_MS, __resetSwitchInFlightForTests } from '../../lib/switchInFlight'

let hadRaf
beforeEach(() => {
  vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests(); __resetSwitchInFlightForTests()
  hadRaf = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (h) => clearTimeout(h)
})
afterEach(() => { [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = hadRaf; __resetSwitchInFlightForTests(); vi.useRealTimers(); vi.unstubAllGlobals() })

const quietPast = () => noteBoardInput(Date.now() - HIDDEN_QUIET_MS - 50)
/** a hidden current layer whose next update takes the prompt path (whenInputQuiet) */
const prompt = () => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.promptUntil = performance.now() + 60_000; return v }
/** ...or the aimed layer's press path (after the input's frame) */
const aimed = () => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.hot = true; v.pressUntil = performance.now() + 60_000; return v }
const feed = (v, notify) => forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify: vi.fn() })

for (const [name, make, first] of [['prompt pass', prompt, 'G1'], ['press pass', aimed, 'G5']]) {
  describe(`the ${name} and a switch on screen`, () => {
    it(`${first} not run while the switch is on its way (200 ms)`, async () => {
      quietPast()
      const v = make(), notify = vi.fn(), f = feed(v, notify)
      begin(1)
      f.cb()
      await vi.advanceTimersByTimeAsync(200)
      expect(busy(), 'NON-VACUITY: still on its way').toBe(true)
      expect(notify).toHaveBeenCalledTimes(0)
      f.stop()
    })
    it('runs once, right after the switch ends', async () => {
      quietPast()
      const v = make(), notify = vi.fn(), f = feed(v, notify)
      begin(1)
      f.cb()
      await vi.advanceTimersByTimeAsync(100)
      expect(notify).toHaveBeenCalledTimes(0)
      end(1)
      expect(notify, 'never in the task that ended the switch').toHaveBeenCalledTimes(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(notify).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(notify).toHaveBeenCalledTimes(1)
      f.stop()
    })
    it(`at SWITCH_HOLD_MAX_MS (${SWITCH_HOLD_MAX_MS}) when the switch never ends`, async () => {
      quietPast()
      const v = make(), notify = vi.fn(), f = feed(v, notify)
      begin(1)
      f.cb()
      await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MAX_MS - 10)
      expect(notify).toHaveBeenCalledTimes(0)
      await vi.advanceTimersByTimeAsync(30)
      expect(notify).toHaveBeenCalledTimes(1)
      expect(busy()).toBe(false)
      f.stop()
    })
    it('CONTROL: no switch on its way, it runs at once (after the frame for a press pass)', async () => {
      quietPast()
      const v = make(), notify = vi.fn(), f = feed(v, notify)
      f.cb()
      await vi.advanceTimersByTimeAsync(20)
      expect(notify).toHaveBeenCalledTimes(1)
      f.stop()
    })
  })
}

describe('G8 no scheduler global', () => {
  it('the hold and its release work the same', async () => {
    vi.stubGlobal('scheduler', undefined)
    quietPast()
    const v = prompt(), notify = vi.fn(), f = feed(v, notify)
    begin('k')
    f.cb()
    await vi.advanceTimersByTimeAsync(100)
    expect(notify).toHaveBeenCalledTimes(0)
    end('k')
    await vi.advanceTimersByTimeAsync(1)
    expect(notify).toHaveBeenCalledTimes(1)
    f.stop()
  })
})
