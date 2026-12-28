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
// ⭐ (2026-12-13, the normal-PC sweep: 117-439 ms of pre-render in front of clicks on 2-8 chart boards, the median never over)
//   B6 BIG BOARD (pressBoard.pressPreRenderFits): a press that would draw more than PRESS_RENDER_MAX_CHARTS charts draws nothing
//   B7 BUSY PAGE: a long frame that ended within PRESS_BUSY_WINDOW_MS: a press draws nothing; an older one changes nothing
//   B8 BUSY PAGE: an aimed layer's change takes the input-quiet rules (then still runs)
//   B9 pressChartsFor counts the registered charts on a symbol (a hidden one, null, is none), and unregisters
//   B10 Watchlists' row press asks with its board's count
//   B11 (diagnostics) a show that catches a hidden layer up in its own task is counted (`showSync`); a deferred one is not
// Mutation proof (remote runs): the `charts` check removed -> B6 red; the `pageBusyNow` check in pressPreRenderFits removed ->
// B7 red; the busy probe dropped from forwardWhileCurrent's press check -> B8 red.
// ⭐⭐ (2026-12-14, the low-end rig: the budget tripped and the row was never prepared) A MEASURED SLOW DEVICE (pressBoard
// slowPressDevice, Watchlists' still rest):
//   B12 slow once the median is over PRESS_RENDER_SLOW_MS, which is under the budget (a page can be slow and still draw at its
//       presses); never before PRESS_RENDER_MIN_SAMPLES; CONTROL: a fast PC's draws (~20-35 ms) are not slow
// Mutation proof (remote runs): slowPressDevice reading the budget (pressRenderOverBudget) -> B12 red; its `>` made `>=`
// (the line itself slow) -> B12 red.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createBoardVisibility, forwardWhileCurrent, noteBoardInput, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests,
  PRESS_RENDER_BUDGET_MS, PRESS_RENDER_SAMPLES, PRESS_RENDER_MIN_SAMPLES, PRESS_RENDER_REPROBE_MS, PRESS_RENDER_NOOP_MS,
  notePressRenderCost, pressRenderOverBudget, pressPreRenderAllowed, timePressRender, pressRenderStats, __resetPressRenderForTests,
  hiddenFeedStats, pressRenderMedian,
} from './boardVisibility'
import {
  PRESS_RENDER_MAX_CHARTS, PRESS_BUSY_WINDOW_MS, noteLongFrame, pageBusyNow, registerPressChart, pressChartsFor, pressPreRenderFits,
  pressBoardStats, __resetPressBoardForTests, PRESS_RENDER_SLOW_MS, slowPressDevice,
} from './pressBoard'

let hadRaf
beforeEach(() => {
  vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests(); __resetPressRenderForTests(); __resetPressBoardForTests()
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

  it('B6 a press that would draw more than PRESS_RENDER_MAX_CHARTS charts draws nothing, and leaves the median re-probe alone', () => {
    const t = 2_000_000
    expect(PRESS_RENDER_MAX_CHARTS).toBe(3)
    expect(pressPreRenderFits({ charts: PRESS_RENDER_MAX_CHARTS, now: t }), 'CONTROL: a board of 3 draws').toBe(true)
    expect(pressPreRenderFits({ charts: 4, now: t }), 'a linked board of 4 drew at the press').toBe(false)
    expect(pressPreRenderFits({ charts: 8, now: t }), 'a linked board of 8 drew at the press').toBe(false)
    expect(pressBoardStats().big).toBe(2)
    expect(pressPreRenderFits({ now: t }), 'one chart (a timeframe button) draws').toBe(true)
    expect(pressRenderStats().ran, 'the median budget is not asked').toBe(0)
  })

  it('B7 a long frame that just ended makes the page busy: a press draws nothing; an older one changes nothing', () => {
    const t = 3_000_000
    expect(pageBusyNow(t), 'no long frame yet').toBe(false)
    noteLongFrame(t - PRESS_BUSY_WINDOW_MS - 1)
    expect(pressPreRenderFits({ now: t }), 'CONTROL: a long frame older than the window').toBe(true)
    noteLongFrame(t - 10)
    expect(pageBusyNow(t)).toBe(true)
    expect(pressPreRenderFits({ now: t }), 'a press drew right after a long frame').toBe(false)
    expect(pressBoardStats().busy).toBe(1)
    expect(pressPreRenderFits({ now: t - 10 + PRESS_BUSY_WINDOW_MS }), 'the page is quiet again').toBe(true)
    // (only a later end moves the clock)
    noteLongFrame(t - 5000)
    expect(pressBoardStats().longEnd).toBe(t - 10)
  })

  it('B8 on a busy page an aimed change is not drawn at the frame after the press: it waits for input quiet (then runs)', async () => {
    fast()
    const v = aimed(1500)
    const notify = vi.fn()
    const idleNotify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify })
    noteBoardInput()
    noteLongFrame(performance.now())
    f.cb()
    await vi.advanceTimersByTimeAsync(FRAME)
    expect(notify, 'the aimed layer drew right after a long frame (the click waits behind it)').toHaveBeenCalledTimes(0)
    expect(pressRenderStats().dropped).toBe(1)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 300)
    expect(notify.mock.calls.length + idleNotify.mock.calls.length, 'NON-VACUITY: nothing is lost').toBe(1)
    f.stop()
  })

  // ⭐ (2026-12-17, the slow-PC typed sweeps: a named typed layer reported 700-1300 ms after its re-target, past Enter) a DECIDED
  // typed name's layer (useDoubleBuffer `typedAimUntil`) draws its change after the frame on a busy page too: the only press
  // left is Enter, and it flips onto this draw. Over the budget it still takes the input-quiet rules (CONTROL).
  // Mutation proof (remote runs): the `!typedAim` exemption removed -> B13 red.
  it("B13 a decided typed name's layer draws on a busy page after the frame; CONTROL: over budget it waits", async () => {
    fast()
    const v = aimed(1500)
    v.typedAimUntil = performance.now() + 1500
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify: vi.fn() })
    noteBoardInput()
    noteLongFrame(performance.now())
    f.cb()
    await vi.advanceTimersByTimeAsync(FRAME)
    expect(notify, 'the decided typed layer waited for input quiet on a busy page').toHaveBeenCalledTimes(1)
    expect(pressRenderStats().dropped).toBe(0)
    f.stop()
    __resetPressRenderForTests()
    slow()
    const o = aimed(1500)
    o.typedAimUntil = performance.now() + 1500
    const n2 = vi.fn()
    const f2 = forwardWhileCurrent(o, n2, undefined, { smallFromShown: () => false, idleNotify: vi.fn() })
    noteBoardInput()
    f2.cb()
    await vi.advanceTimersByTimeAsync(FRAME)
    expect(n2, 'CONTROL: over the budget it is not drawn after the frame').toHaveBeenCalledTimes(0)
    f2.stop()
  })

  it('B9 pressChartsFor counts the registered charts showing a symbol, and a chart unregisters', () => {
    let third = 'nvda'
    const offs = [registerPressChart(() => 'NVDA'), registerPressChart(() => 'NVDA'), registerPressChart(() => third), registerPressChart(() => 'AAPL'), registerPressChart(() => null)]
    try {
      expect(pressChartsFor('NVDA')).toBe(3)
      expect(pressChartsFor('aapl')).toBe(1)
      expect(pressChartsFor(), 'every shown one').toBe(4)
      third = null
      expect(pressChartsFor('NVDA'), 'a chart on a hidden board').toBe(2)
      offs[0]()
      expect(pressChartsFor('NVDA')).toBe(1)
    } finally { for (const off of offs) off() }
    expect(pressChartsFor()).toBe(0)
  })

  it("B10 a list's row press asks with the count of charts the press would draw", () => {
    // (2026-12-28) the row press every list calls (Watchlists, the Themes widget, the screener's Results)
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/chart/useRowPress.js'), 'utf8').replace(/\r\n/g, '\n')
    const i = src.indexOf('const onRowPress = useCallback(')
    expect(i, 'NON-VACUITY: the row press').toBeGreaterThan(0)
    const body = src.slice(i, src.indexOf('}, [])', i))
    expect(body).toMatch(/if \(!pressPreRenderFits\(\{ charts: pressChartsFor\(cur\) \}\) \|\| !pressPreRenderAllowed\(\)\) return/)
  })

  it('B11 a show that catches a hidden layer up in its own task is counted (showSync), a proved one is not', async () => {
    const run = async (proved) => {
      const v = createBoardVisibility({ layer: true, current: true })
      v.set('hidden')
      const notify = vi.fn()
      const f = forwardWhileCurrent(v, notify, undefined, { sameAsShown: () => true, idleNotify: vi.fn() })
      f.cb()
      if (proved) v.showsCurrent = true
      v.set('visible')
      v.showsCurrent = false
      const n = notify.mock.calls.length
      f.stop()
      return n
    }
    const at = hiddenFeedStats().showSync
    expect(await run(false), 'NON-VACUITY: the catch-up ran in the show').toBe(1)
    expect(hiddenFeedStats().showSync).toBe(at + 1)
    expect(await run(true), 'a proved show defers its catch-up').toBe(0)
    expect(hiddenFeedStats().showSync).toBe(at + 1)
  })
})

describe('a measured slow device (pressBoard.slowPressDevice)', () => {
  it('B12 slow over PRESS_RENDER_SLOW_MS (under the budget); never unmeasured; CONTROL: a fast PC is not', () => {
    expect(PRESS_RENDER_SLOW_MS).toBeLessThan(PRESS_RENDER_BUDGET_MS)
    expect(pressRenderMedian()).toBe(null)
    samples(...Array.from({ length: PRESS_RENDER_MIN_SAMPLES - 1 }, () => 500))
    expect(slowPressDevice(), 'decided on too few samples').toBe(false)
    __resetPressRenderForTests()
    samples(20, 35, 28, 31, 24)
    expect(slowPressDevice(), 'CONTROL: a fast PC').toBe(false)
    __resetPressRenderForTests()
    samples(...Array.from({ length: PRESS_RENDER_SAMPLES }, () => PRESS_RENDER_SLOW_MS))
    expect(slowPressDevice(), 'at the line is not over it').toBe(false)
    __resetPressRenderForTests()
    const mid = Math.round((PRESS_RENDER_SLOW_MS + PRESS_RENDER_BUDGET_MS) / 2)
    samples(...Array.from({ length: PRESS_RENDER_SAMPLES }, () => mid))
    expect(pressRenderMedian()).toBe(mid)
    expect(slowPressDevice(), 'slow, under the budget').toBe(true)
    expect(pressRenderOverBudget(), 'NON-VACUITY: the budget has not tripped').toBe(false)
    slow()
    expect(slowPressDevice()).toBe(true)
    expect(pressRenderOverBudget()).toBe(true)
  })
})
