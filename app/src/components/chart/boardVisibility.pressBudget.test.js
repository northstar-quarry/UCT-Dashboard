// ⭐⭐ (2026-12-13, the low-end rig: the pointerdown's hidden pre-render ran as one 127-269 ms task and the click waited behind
// it) THE PRESS'S HIDDEN PRE-RENDER HAS A BUDGET (boardVisibility PRESS_RENDER_BUDGET_MS):
//   B1 CONTROL (fast PC): draws under the budget change nothing: every press draws, an aimed layer's change runs after the frame
//   B2a over budget: a press draws nothing (`pressPreRenderAllowed` false)
//   B2b ...and an aimed layer's change is NOT drawn at the frame after the press: it takes the input-quiet rules (and still
//      runs: nothing is lost)
//   B3 an over-budget page draws at one press per PRESS_RENDER_REPROBE_MS, and a fast sample brings it back
//   B4 the median decides: one slow draw among fast ones changes nothing; fewer than PRESS_RENDER_MIN_SAMPLES decide nothing;
//      a draw that drew nothing (< PRESS_RENDER_NOOP_MS) is no sample
//   B5 `timePressRender` times its function (and returns its result), and the stats are on the page (window.__uctPressRender)
// Mutation proof (remote runs): `pressPreRenderAllowed` always true -> B2a, B3 red; the budget check in forwardWhileCurrent
// removed -> B2b red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createBoardVisibility, forwardWhileCurrent, noteBoardInput, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests,
  PRESS_RENDER_BUDGET_MS, PRESS_RENDER_SAMPLES, PRESS_RENDER_MIN_SAMPLES, PRESS_RENDER_REPROBE_MS, PRESS_RENDER_NOOP_MS,
  notePressRenderCost, pressRenderOverBudget, pressPreRenderAllowed, timePressRender, pressRenderStats, __resetPressRenderForTests,
} from './boardVisibility'

let hadRaf
beforeEach(() => {
  vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests(); __resetPressRenderForTests()
  hadRaf = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16)
  globalThis.cancelAnimationFrame = (h) => clearTimeout(h)
})
afterEach(() => { [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = hadRaf; vi.useRealTimers(); __resetPressRenderForTests() })
const FRAME = 20
const aimed = (ms) => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.hot = true; v.pressUntil = performance.now() + ms; return v }
const samples = (...ms) => { for (const m of ms) notePressRenderCost(m) }
const fast = () => samples(...Array.from({ length: PRESS_RENDER_SAMPLES }, () => 30))
const slow = () => samples(...Array.from({ length: PRESS_RENDER_SAMPLES }, () => 180))

describe('the press pre-render budget', () => {
  it('B1 control (fast PC): under the budget every press draws, and an aimed change runs after the frame', async () => {
    fast()
    expect(pressRenderOverBudget()).toBe(false)
    for (let k = 0; k < 4; k++) expect(pressPreRenderAllowed()).toBe(true)
    const v = aimed(1500)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify: vi.fn() })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(FRAME)
    expect(notify, 'drawn after the press frame, as before').toHaveBeenCalledTimes(1)
    expect(pressRenderStats().dropped).toBe(0)
    f.stop()
  })

  it('B2a over budget: a press draws nothing', () => {
    slow()
    expect(pressRenderOverBudget()).toBe(true)
    expect(pressPreRenderAllowed(), 'a press drew on an over-budget page').toBe(false)
    expect(pressRenderStats().skipped).toBe(1)
  })

  it('B2b over budget: an aimed change waits for input quiet (then still runs)', async () => {
    slow()
    const v = aimed(1500)
    const notify = vi.fn()
    const idleNotify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(FRAME)
    expect(notify, 'the aimed layer drew at the frame after the press (the click waits behind it)').toHaveBeenCalledTimes(0)
    expect(idleNotify).toHaveBeenCalledTimes(0)
    expect(pressRenderStats().dropped).toBe(1)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 300)
    // (the hot layer's rate-limited path: an interruptible transition, `idleNotify`, once input is quiet)
    expect(notify.mock.calls.length + idleNotify.mock.calls.length, 'NON-VACUITY: nothing is lost, it runs once input is quiet').toBe(1)
    f.stop()
  })

  it('B3 one press per PRESS_RENDER_REPROBE_MS draws again, and a fast page comes back', () => {
    slow()
    const t = 1_000_000
    expect(pressPreRenderAllowed(t), 'the first press of an over-budget page probes (none ran before)').toBe(true)
    expect(pressPreRenderAllowed(t + 50)).toBe(false)
    expect(pressPreRenderAllowed(t + PRESS_RENDER_REPROBE_MS - 1)).toBe(false)
    expect(pressPreRenderAllowed(t + PRESS_RENDER_REPROBE_MS), 'the re-probe').toBe(true)
    expect(pressPreRenderAllowed(t + PRESS_RENDER_REPROBE_MS + 1)).toBe(false)
    fast()
    expect(pressRenderOverBudget()).toBe(false)
    expect(pressPreRenderAllowed(t + PRESS_RENDER_REPROBE_MS + 2)).toBe(true)
  })

  it('B4 the median decides; too few samples decide nothing; a no-op draw is no sample', () => {
    samples(...Array.from({ length: PRESS_RENDER_MIN_SAMPLES - 1 }, () => 500))
    expect(pressRenderOverBudget(), 'decided on too few samples').toBe(false)
    __resetPressRenderForTests()
    samples(30, 30, 30, 30, 900)
    expect(pressRenderOverBudget(), 'one slow draw tripped it').toBe(false)
    samples(PRESS_RENDER_BUDGET_MS + 50, PRESS_RENDER_BUDGET_MS + 50)
    expect(pressRenderOverBudget(), 'the median is now over').toBe(true)
    __resetPressRenderForTests()
    samples(...Array.from({ length: 10 }, () => PRESS_RENDER_NOOP_MS - 1))
    expect(pressRenderStats().samples).toEqual([])
  })

  it('B5 timePressRender times its function and returns its result; the stats are on the page', () => {
    let t = 100
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => t)
    try {
      expect(timePressRender(() => { t += 140; return 'drawn' })).toBe('drawn')
      expect(pressRenderStats().samples).toEqual([140])
      expect(() => timePressRender(() => { t += 150; throw new Error('x') })).toThrow('x')
      expect(pressRenderStats().samples, 'a draw that threw is still timed').toEqual([140, 150])
    } finally { spy.mockRestore() }
    expect(window.__uctPressRender).toBeTruthy()
    expect(Array.isArray(window.__uctPressRender.samples)).toBe(true)
  })
})
