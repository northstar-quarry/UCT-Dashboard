// ⚡ (2026-11-30, the smoothness sweep: a hidden current layer's idle re-render ran as ONE 210-233 ms task) the IDLE path
// of forwardWhileCurrent calls `idleNotify` (useBarSnapshot: a startTransition state bump, interruptible); everything that
// must land now stays synchronous.
//   TR1 the idle path calls idleNotify, never the synchronous notify
//   TR2 flushCurrentNow runs a pending idle re-render synchronously (notify), and the idle task never runs after it
//   TR3 the show runs the catch-up synchronously in its own task, and the pending idle task never runs after it
//   TR4 useBarSnapshot: a flip that lands while the hidden layer's transition is pending renders the CURRENT snapshot
//   TR5 (review of #3482, F1; no act: React's own scheduling) the idle task has fired and its transition has NOT
//       committed: the show, or a flushCurrentNow inside flushSync, renders the current snapshot synchronously; with no
//       flip it commits in React's own time and only then is nothing pending
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { BoardVisibilityContext, createBoardVisibility, forwardWhileCurrent, flushCurrentNow, hasPendingCurrent, hiddenFeedStats } from './boardVisibility'
import { useBarSnapshot } from '../../data/barStore/useBarSnapshot'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeStream, fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'

afterEach(() => { vi.useRealTimers() })

function store() {
  const io = { memPeekEntry: () => null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
  return createBarStore({ request: vi.fn(() => new Promise(() => {})), io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
}
const K = keyOf({ sym: 'AAA', tf: '5' })
const LIVE = (t, c) => ({ sym: 'AAA', tf: '5', t_s: t, bar: { t: t * 1000, o: c, h: c, l: c, c, v: 1 }, rev: t })

function hiddenCurrent() {
  const vis = createBoardVisibility({ layer: true, current: true })
  vis.set('hidden')
  return vis
}

describe('a hidden current layer re-renders in idle time as a transition', () => {
  it('TR1 the idle path calls idleNotify, never the synchronous notify', async () => {
    vi.useFakeTimers()
    const vis = hiddenCurrent()
    const notify = vi.fn(), idleNotify = vi.fn()
    const f = forwardWhileCurrent(vis, notify, undefined, { idleNotify })
    f.cb(); f.cb()
    await vi.advanceTimersByTimeAsync(600)
    expect(idleNotify).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
    f.stop()
  })

  it('TR2 flushCurrentNow runs a pending re-render synchronously; the idle task never runs after it', async () => {
    vi.useFakeTimers()
    const vis = hiddenCurrent()
    const notify = vi.fn(), idleNotify = vi.fn()
    const f = forwardWhileCurrent(vis, notify, undefined, { idleNotify })
    f.cb()
    expect(flushCurrentNow(vis)).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(600)
    expect(idleNotify).not.toHaveBeenCalled()
    f.stop()
  })

  it('TR3 the show catches up synchronously; the pending idle task never runs after it', async () => {
    vi.useFakeTimers()
    const vis = hiddenCurrent()
    const notify = vi.fn(), idleNotify = vi.fn()
    const f = forwardWhileCurrent(vis, notify, undefined, { idleNotify })
    f.cb()
    vis.set('visible')
    expect(notify, 'the show did not catch up in its own task').toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(600)
    expect(idleNotify).not.toHaveBeenCalled()
    f.stop()
  })

  it('TR4 a flip landing while the transition is pending renders the current snapshot', async () => {
    vi.useFakeTimers()
    const s = store()
    const vis = createBoardVisibility({ layer: true, current: true })
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const view = renderHook(() => useBarSnapshot(K, { store: s, wake: 'base' }), { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => { s.applyLive(K, LIVE(1762786800, 1)) })
    act(() => { vis.set('hidden') })
    act(() => { s.applyLive(K, LIVE(1762787100, 2)) })
    // the idle task fires (the transition is scheduled), then, before anything else, the layer is flipped in and the
    // store moves again: the shown frame is the newest snapshot
    let before = null
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
      before = s.getBaseSnapshot(K)
      s.applyLive(K, LIVE(1762787400, 3))
      vis.set('visible')
    })
    expect(view.result.current).toBe(s.getBaseSnapshot(K))
    expect(s.getBaseSnapshot(K), 'NON-VACUITY: the store moved after the idle task').not.toBe(before)
    view.unmount()
  })

  it('TR6 (review of #3744: THE FACT) a tick inside the bucket is no base change: a hidden layer schedules nothing for it; a new bucket is one', async () => {
    const s = store()
    const vis = createBoardVisibility({ layer: true, current: true })
    const h = renderHook(() => useBarSnapshot(K, { store: s, wake: 'base' }), { wrapper: ({ children }) => createElement(BoardVisibilityContext.Provider, { value: vis }, children) })
    act(() => { s.applyLive(K, LIVE(1762786800, 1)) })
    act(() => { vis.set('hidden') })
    const before = hiddenFeedStats()
    for (let c = 2; c < 52; c++) s.applyLive(K, { ...LIVE(1762786800, c), rev: 1762786800 + c })
    const mid = hiddenFeedStats()
    expect(mid.scheduled + mid.coalesced + mid.prompt, '50 ticks in one bucket').toBe(before.scheduled + before.coalesced + before.prompt)
    expect(hasPendingCurrent(vis)).toBe(false)
    s.applyLive(K, LIVE(1762787100, 60))   // the next 5-minute bucket opens
    const after = hiddenFeedStats()
    expect(after.scheduled + after.coalesced, 'NON-VACUITY: a new bucket is a base change').toBeGreaterThan(mid.scheduled + mid.coalesced)
    expect(hasPendingCurrent(vis)).toBe(true)
    h.unmount()
  })

  it('TR5 the idle transition has not committed: a show or a flush renders the current snapshot synchronously', async () => {
    for (const via of ['show', 'flush', 'settle']) {
      const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
      globalThis.IS_REACT_ACT_ENVIRONMENT = false
      const el = document.createElement('div')
      document.body.appendChild(el)
      const root = createRoot(el)
      try {
        const s = store()
        const vis = createBoardVisibility({ layer: true, current: true })
        const seen = { snap: null }
        const C = () => { seen.snap = useBarSnapshot(K, { store: s, wake: 'base' }); return null }
        flushSync(() => { root.render(createElement(BoardVisibilityContext.Provider, { value: vis }, createElement(C))) })
        await new Promise((r) => setTimeout(r, 0))
        s.applyLive(K, LIVE(1762786800, 1))
        await new Promise((r) => setTimeout(r, 0))
        vis.set('hidden')
        // the hidden task is held here and run by hand below, so nothing of React's runs between it and the flip
        const realSetTimeout = globalThis.setTimeout
        const held = []
        globalThis.setTimeout = (fn) => { held.push(fn); return 0 }
        try {
          s.applyLive(K, LIVE(1762787100, 2))
          s.applyLive(K, LIVE(1762787400, 3))
        } finally { globalThis.setTimeout = realSetTimeout }
        const before = hiddenFeedStats()
        expect(hasPendingCurrent(vis), `${via}: NON-VACUITY: a hidden re-render was scheduled`).toBe(true)
        const want = s.getBaseSnapshot(K)
        expect(seen.snap, `${via}: NON-VACUITY: the layer shows an older frame`).not.toBe(want)
        // the hidden task runs (2026-12-02: an input-quiet task, never an idle callback): its transition is SCHEDULED,
        // not rendered (React's own task has not run yet)
        for (const fn of held.splice(0)) fn()
        expect(hiddenFeedStats().ran, `${via}: NON-VACUITY: the hidden task ran`).toBe(before.ran + 1)
        expect(seen.snap, `${via}: NON-VACUITY: the transition has not committed`).not.toBe(want)
        expect(hasPendingCurrent(vis), `${via}: the scheduled transition is not pending`).toBe(true)
        if (via === 'show') vis.set('visible')
        else if (via === 'flush') flushSync(() => { flushCurrentNow(vis) })
        else {
          // no flip: the transition commits in React's own time, and only then is nothing pending
          for (let k = 0; k < 20 && hasPendingCurrent(vis); k++) await new Promise((r) => setTimeout(r, 5))
          expect(hasPendingCurrent(vis), 'the committed transition is still pending').toBe(false)
        }
        await Promise.resolve(); await Promise.resolve()
        expect(seen.snap, `${via}: the flip showed the hidden layer's stale frame`).toBe(want)
      } finally {
        root.unmount()
        el.remove()
        globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
      }
    }
  })
})
