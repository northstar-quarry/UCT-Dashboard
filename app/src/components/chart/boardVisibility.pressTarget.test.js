// ⚡ (2026-12-04, the owner's board: a click's 5m layer refused 'stale': the server's answer re-stated middle rows of the copy
// it drew, and the catch-up waited for input quiet behind the press) THE LAYER A PRESS / REST / TYPED NAME JUST AIMED
// (useDoubleBuffer `pressUntil`, PRESS_TARGET_MS) applies ANY store change at once, in a task of its own.
//   T1 aimed, right after an input, a change that is NOT small: notified at once in its own task (never in the feed's call)
//   T2 CONTROL the window over: the old rules (waits for input quiet)
//   T3 the window wins over the prompt path's input-quiet wait (a retargeted layer whose bars land before the click)
// Mutation proof: the press branch removed -> T1, T3 red; the window check always true -> T2 red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, hiddenFeedStats, noteBoardInput, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'

beforeEach(() => { vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests() })
afterEach(() => { vi.useRealTimers() })
const aimed = (ms) => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.hot = true; v.pressUntil = performance.now() + ms; return v }

describe('the aimed hidden layer', () => {
  it('T1 any change, right after an input: its own task, at once', async () => {
    const v = aimed(1500)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false, idleNotify: vi.fn() })
    noteBoardInput()
    f.cb()
    expect(notify).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'at once, synchronously').toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats().press).toBe(1)
    f.stop()
  })
  it('T2 control: the window over, the old rules', async () => {
    const v = aimed(-1)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 300)
    expect(notify, 'NON-VACUITY: it does run later').toHaveBeenCalledTimes(1)
    f.stop()
  })
  it('T3 the window wins over the prompt path\'s input-quiet wait', async () => {
    const v = aimed(1500)
    v.promptUntil = performance.now() + 5000
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    f.stop()
  })
})
