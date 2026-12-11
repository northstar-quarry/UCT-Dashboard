// ⭐⭐ (2026-12-02, the owner's board at rest: idle 1% of the time, long frames 761 ms of every second) A HIDDEN CURRENT
// LAYER'S RE-RENDER IS RATE LIMITED AND NEVER IDLE-DRIVEN (boardVisibility.forwardWhileCurrent, HIDDEN_FEED_MIN_GAP_MS).
// Before: every base-feed update of a hidden layer asked an idle callback with a 500 ms timeout; a board that is never
// idle ran it at the timeout, for every hidden layer.
//   G1 THE COUNT: a board with 3 hidden layers, an update every 250 ms for 10 s, never idle: at most one re-render per
//      layer per gap (the old code ran one per timeout: 20 a layer)
//   G2 the first update after a gap runs at once (its own task, input-quiet): a member who rests finds the layer current
//   G3 FRESHNESS: while a re-render waits for its gap it is PENDING: a press runs it in its own task (flushCurrentNow),
//      and the show catches it up synchronously; neither waits for the gap
//   G4 a press holds the waiting re-render back (never in front of a press), and it runs once the page is quiet
//   G5 inside the prompt window nothing is rate limited; and a layer re-targeted while a slow re-render waits is prompt
//   G6 CONTROL: the visible layer's feed is forwarded in the feed's own call, every time
//   G7 no idle callback is ever asked for it
//   G8 (review of #3744, F1 + F2) a HOT layer (`vis.hot`: the double buffer's first targets) keeps the short gap
//      (HIDDEN_FEED_HOT_GAP_MS), and a layer that turns hot while it waits out the long gap takes the short one
//   G9 (F3) a prompt run and a press's flush do not start a gap: the next update runs at once
//   G10 (2026-12-11) `promptChange` (useBarSnapshot: a saved copy turned the device's) runs a change inside the gap at the next
//       quiet moment, and replaces a rate-limited re-render already waiting; without it the same change waits out the gap
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBoardVisibility, forwardWhileCurrent, flushCurrentNow, hasPendingCurrent, hiddenFeedStats, noteBoardInput, HIDDEN_FEED_MIN_GAP_MS, HIDDEN_FEED_HOT_GAP_MS, HIDDEN_QUIET_MS, __resetHiddenFeedForTests, __resetKeptCatchUpForTests } from './boardVisibility'

let idleAsked
beforeEach(() => {
  vi.useFakeTimers()
  idleAsked = 0
  // a board that is never idle: the browser runs an idle callback only at its timeout
  vi.stubGlobal('requestIdleCallback', (fn, o) => { idleAsked += 1; return setTimeout(fn, o && o.timeout ? o.timeout : 1e9) })
  vi.stubGlobal('cancelIdleCallback', (id) => clearTimeout(id))
  __resetHiddenFeedForTests()
  __resetKeptCatchUpForTests()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const hiddenCurrent = () => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); return v }

describe('forwardWhileCurrent: a hidden layer is rate limited, never idle-driven', () => {
  it('G1 + G7 the count: 3 hidden layers, 40 updates each over 10 s on a board that is never idle', async () => {
    const layers = [0, 1, 2].map(() => { const v = hiddenCurrent(); const notify = vi.fn(); return { v, notify, f: forwardWhileCurrent(v, notify) } })
    for (let k = 0; k < 40; k++) {
      for (const l of layers) l.f.cb()
      await vi.advanceTimersByTimeAsync(250)
    }
    const bound = Math.ceil(10_000 / HIDDEN_FEED_MIN_GAP_MS) + 1
    for (const l of layers) {
      expect(l.notify.mock.calls.length, 'NON-VACUITY: the layer does re-render').toBeGreaterThan(0)
      expect(l.notify.mock.calls.length, 'at most one re-render per gap').toBeLessThanOrEqual(bound)
    }
    expect(idleAsked, 'no idle callback').toBe(0)
    expect(hiddenFeedStats().coalesced).toBeGreaterThan(90)
    for (const l of layers) l.f.stop()
  })

  it('G2 the first update after a gap runs at once, in a task of its own', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    f.cb()
    expect(notify, 'never in the feed\'s own call').toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    // inside the gap: waits for its end
    f.cb()
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS - 50)
    expect(notify).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60)
    expect(notify).toHaveBeenCalledTimes(2)
    // rested past the gap: at once again
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS + 10)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(3)
    f.stop()
  })

  it('G3 freshness: a re-render waiting for its gap is pending: a press runs it now, the show catches it up', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const catchUp = vi.fn()
    const f = forwardWhileCurrent(v, notify, catchUp)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    f.cb()                                           // inside the gap: waiting
    expect(hasPendingCurrent(v), 'the flip can see the layer is behind').toBe(true)
    expect(flushCurrentNow(v), 'the press runs it in its own task').toBe(1)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(hasPendingCurrent(v)).toBe(false)
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS * 2)
    expect(notify, 'the flushed re-render does not run again').toHaveBeenCalledTimes(2)
    // ...and the show
    f.cb()
    expect(hasPendingCurrent(v)).toBe(true)
    v.set('visible')
    expect(catchUp, 'caught up in the show, before its first paint').toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS * 2)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(catchUp).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('G4 never in front of a press: held while the page is not input-quiet, run once it is', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    noteBoardInput(Date.now())
    f.cb()
    await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS - 30)
    expect(notify).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(60)
    expect(notify).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('G5 the prompt window is not rate limited, and a re-target while a slow re-render waits makes it prompt', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    v.promptUntil = performance.now() + 5000
    for (let k = 0; k < 4; k++) { f.cb(); await vi.advanceTimersByTimeAsync(100) }
    expect(notify, 'every update of a layer still preparing is drawn').toHaveBeenCalledTimes(4)
    v.promptUntil = 0
    f.cb()                                           // the first rate-limited one: at once, and it starts a gap
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(5)
    f.cb()                                           // inside the gap: waiting
    await vi.advanceTimersByTimeAsync(100)
    expect(notify).toHaveBeenCalledTimes(5)
    v.promptUntil = performance.now() + 5000         // the layer is re-targeted
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'not left waiting for the gap').toHaveBeenCalledTimes(6)
    f.stop()
  })

  it('G8 a hot layer keeps the short gap; one that turns hot while waiting takes it', async () => {
    const v = hiddenCurrent()
    v.hot = true
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    f.cb()
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_HOT_GAP_MS - 20)
    expect(notify, 'still rate limited').toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(40)
    expect(notify, 'the short gap, not the long one').toHaveBeenCalledTimes(2)
    // a cold layer waiting out the long gap turns hot (the double buffer re-planned)
    v.hot = false
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS + 10)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(3)
    f.cb()
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_HOT_GAP_MS + 50)
    expect(notify, 'CONTROL: cold: the long gap').toHaveBeenCalledTimes(3)
    v.hot = true
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'hot now: its short gap has already passed').toHaveBeenCalledTimes(4)
    f.stop()
  })

  it('G9 a prompt run and a flush start no gap: the next update runs at once', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    v.promptUntil = performance.now() + 1000
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify).toHaveBeenCalledTimes(1)
    v.promptUntil = 0                                // its chart reported
    await vi.advanceTimersByTimeAsync(50)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'after a prompt run').toHaveBeenCalledTimes(2)
    // ...and after a press's flush
    await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS + 10)
    f.cb()
    expect(flushCurrentNow(v)).toBe(1)
    expect(notify).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(50)
    f.cb()
    await vi.advanceTimersByTimeAsync(0)
    expect(notify, 'after a flush').toHaveBeenCalledTimes(4)
    f.stop()
  })

  it('G10 a change `promptChange` names runs at the next quiet moment inside the gap; without it, after the gap', async () => {
    for (const named of [true, false]) {
      const v = hiddenCurrent()
      const notify = vi.fn()
      let joined = false
      const f = forwardWhileCurrent(v, notify, undefined, { promptChange: () => joined })
      f.cb()
      await vi.advanceTimersByTimeAsync(0)
      expect(notify, 'NON-VACUITY: a rate-limited run started the gap').toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(50)
      f.cb()                                         // a change inside the gap: waits for its end
      await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 10)
      expect(notify, 'NON-VACUITY: waiting out the gap').toHaveBeenCalledTimes(1)
      joined = named                                 // the device's copy joins
      f.cb()
      await vi.advanceTimersByTimeAsync(HIDDEN_QUIET_MS + 10)
      expect(notify, named ? 'the join is drawn at the next quiet moment' : 'CONTROL: the gap').toHaveBeenCalledTimes(named ? 2 : 1)
      await vi.advanceTimersByTimeAsync(HIDDEN_FEED_MIN_GAP_MS)
      expect(notify, 'drawn once, never twice').toHaveBeenCalledTimes(2)
      f.stop()
    }
  })

  it('G6 CONTROL: the visible layer is forwarded in the feed\'s own call, every time', () => {
    const v = createBoardVisibility({ layer: true, current: true })
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    for (let k = 0; k < 25; k++) f.cb(k)
    expect(notify).toHaveBeenCalledTimes(25)
    expect(notify).toHaveBeenLastCalledWith(24)
    expect(hiddenFeedStats().scheduled).toBe(0)
    f.stop()
  })
})
