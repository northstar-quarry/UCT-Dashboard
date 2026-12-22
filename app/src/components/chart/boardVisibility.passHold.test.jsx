// ⭐⭐ (2026-12-22, the slow-PC rig, off hours: every arrow press refused 'stale' had a hidden re-render waiting, its layer
// having reported ONCE since it was set to the row) A HIDDEN LAYER'S PASS THAT STARTED IS FINISHED BEFORE ITS NEXT RE-RENDER
// IS ASKED (boardVisibility HIDDEN_PASS_WAIT_MS). A pass with new bars that finds a split applying cancels it, reports
// nothing and starts a full pass again (StockChart `_endSplit`), so the re-render a store change asks for waits until no
// pass of the layer is applying.
//   P0 CONTROL no pass applying: the re-render is asked in a task of its own, as before
//   P1 a pass applying: nothing is asked while it applies, nor in the task that ends it; then it is, once
//   P2 a pass that never ends holds it HIDDEN_PASS_WAIT_MS at most
//   P3 a newer pass begun in the task that ended the last one: still held
//   P4 nothing is lost: a press's flush and the show run the held re-render at once, and the pass's end runs nothing more
//   P5 CONTROL a layer a press just aimed is not held (the click is ~100 ms away)
//   P6 the first pass of a re-targeted layer (prompt) and a hot layer's small change are held too
//   P7 a change inside the gap, a pass applying when the gap ends: held then too
//   P8 whenPassApplied: its cancel, before and after it started
//   P9 through the real store (useBarSnapshot): the hidden layer's hook renders nothing while a pass applies, then the
//      store's snapshot of NOW (every change since); P9b CONTROL with no pass applying it renders in its own task
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import {
  BoardVisibilityContext, addPendingCurrent, createBoardVisibility, forwardWhileCurrent, flushCurrentNow, hasPendingCurrent, hiddenFeedStats,
  passApplying, whenPassApplied, pendingCurrentDetail, noteTransitionStarved, HIDDEN_PASS_WAIT_MS, HIDDEN_FEED_MIN_GAP_MS, TRANSITION_STARVE_ON_COUNT,
  __resetHiddenFeedForTests, __resetKeptCatchUpForTests, __resetTransitionStarveForTests,
} from './boardVisibility'
import { useBarSnapshot } from '../../data/barStore/useBarSnapshot'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeStream, fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'

beforeEach(() => { vi.useFakeTimers(); __resetHiddenFeedForTests(); __resetKeptCatchUpForTests(); __resetTransitionStarveForTests() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete document.hidden; __resetTransitionStarveForTests() })

const hiddenCurrent = () => { const v = createBoardVisibility({ layer: true, current: true }); v.set('hidden'); return v }
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('a hidden layer\'s re-render waits for a pass of that layer still applying', () => {
  it('P0 CONTROL no pass applying: asked in a task of its own, as before', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    expect(passApplying(v)).toBe(false)
    f.cb()
    expect(notify).toHaveBeenCalledTimes(0)
    await tick(0)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats().passHeld).toBe(0)
    f.stop()
  })

  it('P1 a pass applying: nothing asked while it applies, nor in the task that ends it; then once', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    const off = addPendingCurrent(v, () => {})
    expect(passApplying(v)).toBe(true)
    f.cb()
    await tick(400)
    f.cb()                                             // a second change folds into the one waiting
    await tick(100)
    expect(notify, 'asked while the pass was applying').toHaveBeenCalledTimes(0)
    expect(hasPendingCurrent(v), 'the flip can see the layer is behind').toBe(true)
    expect(pendingCurrentDetail(v).map((x) => x.kind).sort()).toEqual(['feed', 'work'])
    off()                                              // the pass's last step: its report is made in this same task
    expect(notify, 'asked inside the task that ended the pass').toHaveBeenCalledTimes(0)
    expect(passApplying(v)).toBe(false)
    await tick(1)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(hasPendingCurrent(v)).toBe(false)
    expect(hiddenFeedStats()).toMatchObject({ passHeld: 1, passCapped: 0 })
    expect(hiddenFeedStats().passHeldMs).toBeGreaterThanOrEqual(500)
    await tick(HIDDEN_PASS_WAIT_MS * 2)
    expect(notify, 'the cap\'s timer ran it again').toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('P2 a pass that never ends holds it HIDDEN_PASS_WAIT_MS at most', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    addPendingCurrent(v, () => {})
    f.cb()
    await tick(HIDDEN_PASS_WAIT_MS - 5)
    expect(notify).toHaveBeenCalledTimes(0)
    await tick(10)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats()).toMatchObject({ passHeld: 1, passCapped: 1 })
    f.stop()
  })

  it('P3 a newer pass begun in the task that ended the last one: still held', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    const off1 = addPendingCurrent(v, () => {})
    f.cb()
    await tick(50)
    off1()
    const off2 = addPendingCurrent(v, () => {})     // (a newer pass cancelled the split and began its own, in one task)
    await tick(200)
    expect(notify, 'asked while the newer pass applies').toHaveBeenCalledTimes(0)
    off2()
    await tick(1)
    expect(notify).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('P4 nothing is lost: a press\'s flush and the show run it at once; the pass\'s end then runs nothing more', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn(), catchUp = vi.fn()
    const f = forwardWhileCurrent(v, notify, catchUp)
    let off = addPendingCurrent(v, () => {})
    f.cb()
    await tick(20)
    expect(flushCurrentNow(v)).toBe(2)               // the feed's re-render and the pass's own flush
    expect(notify).toHaveBeenCalledTimes(1)
    off()
    await tick(HIDDEN_PASS_WAIT_MS * 2)
    expect(notify, 'the held re-render ran again after the flush').toHaveBeenCalledTimes(1)
    // ...and the show
    off = addPendingCurrent(v, () => {})
    await tick(HIDDEN_FEED_MIN_GAP_MS)
    f.cb()
    await tick(20)
    v.set('visible')
    expect(catchUp, 'caught up in the show, before its first paint').toHaveBeenCalledTimes(1)
    off()
    await tick(HIDDEN_PASS_WAIT_MS * 2)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(catchUp).toHaveBeenCalledTimes(1)
    f.stop()
  })

  it('P5 CONTROL a layer a press just aimed is not held', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })   // (no frames: the press path takes a task)
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    addPendingCurrent(v, () => {})
    v.pressUntil = performance.now() + 1500
    f.cb()
    await tick(0)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats()).toMatchObject({ press: 1, passHeld: 0 })
    f.stop()
  })

  it('P6 the first pass of a re-targeted layer and a hot layer\'s small change are held too', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    let off = addPendingCurrent(v, () => {})
    v.promptUntil = performance.now() + 8000
    f.cb()
    await tick(300)
    expect(notify).toHaveBeenCalledTimes(0)
    off()
    await tick(1)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats()).toMatchObject({ prompt: 1, passHeld: 1 })
    f.stop()

    const w = hiddenCurrent()
    const idleNotify = vi.fn()
    const g = forwardWhileCurrent(w, vi.fn(), undefined, { idleNotify, smallFromShown: () => true })
    w.hot = true
    off = addPendingCurrent(w, () => {})
    g.cb()
    await tick(300)
    expect(idleNotify).toHaveBeenCalledTimes(0)
    off()
    await tick(1)
    expect(idleNotify).toHaveBeenCalledTimes(1)
    expect(hiddenFeedStats()).toMatchObject({ small: 1, passHeld: 2 })
    g.stop()
  })

  it('P7 a change inside the gap, a pass applying when the gap ends: held then too', async () => {
    const v = hiddenCurrent()
    const notify = vi.fn()
    const f = forwardWhileCurrent(v, notify)
    f.cb()
    await tick(0)
    expect(notify).toHaveBeenCalledTimes(1)
    f.cb()                                             // inside the gap
    await tick(HIDDEN_FEED_MIN_GAP_MS - 100)
    const off = addPendingCurrent(v, () => {})       // the first re-render's pass is still applying at the gap's end
    await tick(300)
    expect(notify).toHaveBeenCalledTimes(1)
    off()
    await tick(1)
    expect(notify).toHaveBeenCalledTimes(2)
    f.stop()
  })

  it('P8 whenPassApplied: at once with no pass; its cancel before and after it started', async () => {
    const v = hiddenCurrent()
    const inner = vi.fn()
    const start = vi.fn(() => inner)
    whenPassApplied(v, start)()
    expect(start, 'no pass: started at once').toHaveBeenCalledTimes(1)
    expect(inner, 'cancelled after it started: its own cancel').toHaveBeenCalledTimes(1)
    const off = addPendingCurrent(v, () => {})
    const start2 = vi.fn(() => inner)
    const cancel = whenPassApplied(v, start2)
    cancel()
    off()
    await tick(HIDDEN_PASS_WAIT_MS * 2)
    expect(start2, 'cancelled while it waited: never started').toHaveBeenCalledTimes(0)
    expect(hiddenFeedStats().passHeld).toBe(0)
  })
})

describe('through the real store: the hidden layer\'s hook waits for the pass, then renders the snapshot of now', () => {
  const K = keyOf({ sym: 'AAA', tf: '5' })
  const LIVE = (t, c) => ({ sym: 'AAA', tf: '5', t_s: t, bar: { t: t * 1000, o: c, h: c, l: c, c, v: 1 }, rev: t })
  function store() {
    const io = { memPeekEntry: () => null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
    return createBarStore({ request: vi.fn(() => new Promise(() => {})), io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
  }

  it('P9 no render while a pass applies; then ONE render of every change since', async () => {
    // (a page whose transitions starve commits a hidden catch-up plainly: the render is this task's, not React's own time)
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')
    const s = store()
    const vis = createBoardVisibility({ layer: true, current: true })
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    let renders = 0
    const view = renderHook(() => { renders += 1; return useBarSnapshot(K, { store: s, wake: 'base' }) }, { wrapper })
    await act(async () => { await tick(0) })
    act(() => { s.applyLive(K, LIVE(1762786800, 1)) })
    act(() => { vis.set('hidden') })
    const drawn = view.result.current
    expect(drawn).toBe(s.getBaseSnapshot(K))
    const off = addPendingCurrent(vis, () => {})     // the layer's chart is applying its pass of `drawn`
    const r0 = renders
    await act(async () => { s.applyLive(K, LIVE(1762787100, 2)); await tick(300) })
    await act(async () => { s.applyLive(K, LIVE(1762787400, 3)); await tick(300) })
    expect(s.getBaseSnapshot(K), 'NON-VACUITY: the store moved').not.toBe(drawn)
    expect(renders, 'the hook rendered while the pass applied').toBe(r0)
    expect(view.result.current).toBe(drawn)
    expect(hasPendingCurrent(vis)).toBe(true)
    await act(async () => { off(); await tick(1) })
    await act(async () => { await tick(50) })
    expect(view.result.current, 'the snapshot of now, both changes').toBe(s.getBaseSnapshot(K))
    expect(renders - r0, 'NON-VACUITY: the hook rendered after the pass').toBeGreaterThanOrEqual(1)
    expect(passApplying(vis)).toBe(false)
    expect(hiddenFeedStats().passHeld).toBe(1)
    view.unmount()
  })

  it('P9b CONTROL no pass applying: the hook renders the change in its own task', async () => {
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')
    const s = store()
    const vis = createBoardVisibility({ layer: true, current: true })
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const view = renderHook(() => useBarSnapshot(K, { store: s, wake: 'base' }), { wrapper })
    await act(async () => { await tick(0) })
    act(() => { s.applyLive(K, LIVE(1762786800, 1)) })
    act(() => { vis.set('hidden') })
    const drawn = view.result.current
    await act(async () => { s.applyLive(K, LIVE(1762787100, 2)); await tick(50) })
    expect(view.result.current).not.toBe(drawn)
    expect(view.result.current).toBe(s.getBaseSnapshot(K))
    expect(hiddenFeedStats().passHeld).toBe(0)
    view.unmount()
  })
})
