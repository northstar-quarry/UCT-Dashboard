// ⚡ (2026-12-04, the owner's board: a row press prepared the hidden layer, the store's answer added ONE newest bar ~20 ms
// after its report, and the click ~100 ms later was refused 'stale' with that catch-up still waiting for input quiet)
// A HOT HIDDEN LAYER'S SMALL CATCH-UP RUNS AT ONCE, IN A TASK OF ITS OWN (boardVisibility.forwardWhileCurrent
// `smallFromShown`, useBarSnapshot.smallCatchUp).
//   S1 hot + small, right after an input: notified in its own task at once (never in the feed's call, never after quiet)
//   S2 CONTROL hot + NOT small: waits for input quiet, as before
//   S3 CONTROL small + NOT hot: waits for input quiet, as before
//   S4 a small catch-up replaces a rate-limited re-render already waiting out its gap
//   S5 smallCatchUp: same history, same first row, older rows unmoved, at most SMALL_CATCHUP_ROWS added; the SAME bars
//      array (only a status field moved) is not one (review of #3843)
//   S6 (review of #3843) with a transition to render it (`idleNotify`), the small catch-up is that transition, started at
//      once: never a synchronous notify (a minute's close is a small change for every hot layer at once)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, hiddenFeedStats, noteBoardInput, HIDDEN_QUIET_MS, HIDDEN_FEED_HOT_GAP_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'
import { smallCatchUp, SMALL_CATCHUP_ROWS } from '../../data/barStore/useBarSnapshot'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', (fn, o) => setTimeout(fn, o && o.timeout ? o.timeout : 1e9))
  vi.stubGlobal('cancelIdleCallback', (id) => clearTimeout(id))
  __resetHiddenFeedForTests()
  __resetKeptCatchUpForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const hiddenCurrent = (hot) => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); v.hot = hot; return v }

describe('a hot hidden layer\'s small catch-up', () => {
  it('S1 hot + small, right after an input: its own task, at once', async () => {
    const v = hiddenCurrent(true)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => true })
    noteBoardInput()                       // the press
    f.cb()
    expect(notify, 'never in the feed\'s own call').toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'at once, not after input quiet').toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats().small).toBe(1)
    f.stop()
  })

  it('S2 control: hot but not small waits for input quiet', async () => {
    const v = hiddenCurrent(true)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => false })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 50)
    expect(notify, 'NON-VACUITY: it does run once quiet').toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats().small).toBe(0)
    f.stop()
  })

  it('S3 control: small but not hot waits for input quiet', async () => {
    const v = hiddenCurrent(false)
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => true })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 50)
    expect(notify).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('S4 a small catch-up replaces a re-render waiting out its gap', async () => {
    const v = hiddenCurrent(true)
    const notify = vi.fn()
    let small = false
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => small })
    f.cb()                                  // a large change: runs once quiet (nothing pressed yet)
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    f.cb()                                  // another large one: waits out the hot gap
    await vi.advanceTimersByTimeAsync(10)
    expect(notify).toHaveBeenCalledTimes(1)
    small = true
    noteBoardInput()
    f.cb()                                  // the small one: at once, the waiting one replaced
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_HOT_GAP_MS + HIDDEN_QUIET_MS + 50)
    expect(notify, 'the replaced wait never runs as well').toHaveBeenCalledTimes(2)
    f.stop()
  })
})

describe('a small catch-up is interruptible', () => {
  it('S6 with idleNotify: the transition, at once, never a synchronous notify', async () => {
    const v = hiddenCurrent(true)
    const notify = vi.fn()
    const idle = vi.fn()
    const f = forwardWhileCurrent(v, notify, undefined, { smallFromShown: () => true, idleNotify: idle })
    noteBoardInput()
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(idle, 'the transition, in its own task, without waiting for input quiet').toHaveBeenCalledTimes(1)
    expect(notify, 'never the synchronous render').toHaveBeenCalledTimes(0)
    f.stop()
  })
})

describe('smallCatchUp', () => {
  const rows = (n, t0 = 1000) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 300, o: 1, h: 2, l: 0, c: 1, v: 10 }))
  const snap = (bars, extra = {}) => ({ bars, historyRev: 5, cacheKey: 'k', adjBasis: 'a', ...extra })
  it('S5 the newest rows moved, nothing older did', () => {
    const a = snap(rows(100))
    expect(smallCatchUp(a, snap(rows(101)))).toBe(true)                                   // one bar appended
    expect(smallCatchUp(a, snap(rows(100 + SMALL_CATCHUP_ROWS)))).toBe(true)
    expect(smallCatchUp(a, snap(rows(100 + SMALL_CATCHUP_ROWS + 1)))).toBe(false)          // too many
    const restated = rows(100); restated[99] = { ...restated[99], c: 9 }
    expect(smallCatchUp(a, snap(restated))).toBe(true)                                    // the newest row re-stated
    expect(smallCatchUp(a, snap(rows(99)))).toBe(false)                                   // rows dropped
    expect(smallCatchUp(a, snap([...rows(1, 400), ...rows(100)]))).toBe(false)             // a deeper history
    expect(smallCatchUp(a, snap(rows(101), { historyRev: 6 }))).toBe(false)               // another history
    expect(smallCatchUp(a, snap(rows(101), { cacheKey: 'x' }))).toBe(false)
    expect(smallCatchUp(a, snap(rows(101), { adjBasis: 'b' }))).toBe(false)
    const moved = rows(101); moved[98] = { ...moved[98], t: moved[98].t + 1 }
    expect(smallCatchUp(a, snap(moved))).toBe(false)                                      // an older row moved
    expect(smallCatchUp(a, a)).toBe(false)                                                // nothing changed
    expect(smallCatchUp(a, { ...a, tailStatus: 'x' })).toBe(false)                         // the same bars array: no rows moved
    expect(smallCatchUp(null, a)).toBe(false)
  })
})
