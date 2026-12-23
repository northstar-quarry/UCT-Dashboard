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
//   TR6 ⛔ (#3753 review, F1-a) a flip that proved the BARS current (`showsCurrent`): a waiting re-render whose snapshot
//       differs in anything else the chart renders (the newest bar's forming flag) runs in the show's own task; control:
//       an identical re-snapshot is deferred past the paint and input quiet, then lands
//   TR7 ⛔ (#3753 review, 3) the idle transition was already QUEUED at the show: while the catch-up is deferred it renders
//       what the chart already draws (no new snapshot identity: no full setData in the task after the key)
//   TR8 a real change while the catch-up is deferred is rendered AT ONCE (never masked by `deferring()`)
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

describe('a flip that proved the shown data current (#3753)', () => {
  const FAKE = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame']
  const BARS = Object.freeze([Object.freeze({ t: 1762786800, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })])
  const SNAP = (over = {}) => Object.freeze({ key: K, sym: 'AAA', tf: '5', bars: BARS, developing: null, newestForming: Object.freeze({ t: 1762786800, forming: true }),
    completeThrough: null, verifiedThrough: null, tailStatus: 'ok', status: 'current', restSeen: true, error: null, deviceRows: false, noDataReason: null, ...over })
  /** a store of one key whose snapshot the test sets */
  const fakeStore = (first) => {
    let snap = first
    const cbs = new Set()
    return {
      subscribe: (k, cb) => { cbs.add(cb); return () => { cbs.delete(cb) } },
      getBaseSnapshot: () => snap, getSnapshot: () => snap,
      set: (x) => { snap = x; for (const cb of [...cbs]) cb() },
    }
  }
  const mount = (st) => {
    const vis = createBoardVisibility({ layer: true, current: true })
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const view = renderHook(() => useBarSnapshot(K, { store: st, wake: 'base' }), { wrapper })
    return { vis, view }
  }
  /** the double buffer's flip (useDoubleBuffer's commit): the bars proved, the layer shown */
  const flipIn = (vis) => { vis.showsCurrent = true; try { vis.set('visible') } finally { vis.showsCurrent = false } }

  it('TR6 the same bars, the newest bar now closed: the show renders it in its own task; control: an identical re-snapshot waits for the paint', async () => {
    for (const control of [false, true]) {
      vi.useFakeTimers({ toFake: FAKE })
      const a = SNAP()
      const st = fakeStore(a)
      const { vis, view } = mount(st)
      expect(view.result.current).toBe(a)
      act(() => { vis.set('hidden') })
      const b = control ? SNAP() : SNAP({ newestForming: Object.freeze({ t: 1762786800, forming: false }) })
      expect(b.bars, 'the same bars').toBe(a.bars)
      act(() => { st.set(b) })                                  // hidden: the re-render waits (idle)
      expect(view.result.current).toBe(a)
      act(() => { flipIn(vis) })
      if (!control) expect(view.result.current, 'the closed bar waited behind the paint').toBe(b)
      else {
        expect(view.result.current, 'CONTROL: an identical re-snapshot is not rendered in the show').toBe(a)
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        // ⚡⚡ (2026-12-23, R1) ...nor after it: it draws nothing new (useBarSnapshot drawnEqual), so the chart keeps the
        // snapshot it drew; the next change that draws differently lands as ever
        expect(view.result.current, 'CONTROL: ...and is never a render of its own (R1)').toBe(a)
        const c = SNAP({ newestForming: Object.freeze({ t: 1762786800, forming: false }) })
        act(() => { st.set(c) })
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        expect(view.result.current, 'CONTROL: a drawn change lands').toBe(c)
      }
      view.unmount()
      vi.useRealTimers()
    }
  })

  // ⚡ (2026-12-04) A TAIL FLIP (useDoubleBuffer: the shown layer drew the store's bars but the developing one, doubleBuffer
  // barsCurrentButTail) defers its catch-up after the paint even though the snapshot moved; control: an ordinary proven flip
  // with the same move catches up in the show (sameAsShown false), as before. Mutation: the 'tail' branch removed -> red.
  it('TR9 a tail flip: the ticked newest bar lands after the paint; control: a proven flip renders it in the show', async () => {
    for (const tail of [true, false]) {
      vi.useFakeTimers({ toFake: FAKE })
      const a = SNAP()
      const st = fakeStore(a)
      const { vis, view } = mount(st)
      act(() => { vis.set('hidden') })
      const ticked = Object.freeze([Object.freeze({ ...BARS[0], c: 1.6, h: 2.1 })])
      // a real tick moves the developing bar too (a non-bar field: the proven flip's sameAsShown is false for it)
      const b = SNAP({ bars: ticked, developing: Object.freeze({ t: 1762786800, o: 1, h: 2.1, l: 0.5, c: 1.6, v: 12 }) })
      act(() => { st.set(b) })
      act(() => { vis.showsCurrent = tail ? 'tail' : true; try { vis.set('visible') } finally { vis.showsCurrent = false } })
      if (tail) {
        expect(view.result.current, 'a tail flip rendered its catch-up inside the show').toBe(a)
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        expect(view.result.current, '...and it lands after the paint').toBe(b)
      } else {
        expect(view.result.current, 'CONTROL: a proven flip whose snapshot moved catches up in the show').toBe(b)
      }
      view.unmount()
      vi.useRealTimers()
    }
  })

  it('TR8 a store change while the catch-up is deferred lands at once, not masked by the deferral', async () => {
    vi.useFakeTimers({ toFake: FAKE })
    const a = SNAP()
    const st = fakeStore(a)
    const { vis, view } = mount(st)
    act(() => { vis.set('hidden') })
    act(() => { st.set(SNAP()) })                               // an identical re-snapshot waits
    act(() => { flipIn(vis) })
    expect(view.result.current, 'NON-VACUITY: the identical re-snapshot is deferred').toBe(a)
    const c = SNAP({ bars: Object.freeze([...BARS, Object.freeze({ t: 1762787100, o: 1.5, h: 2, l: 1, c: 1.8, v: 5 })]) })
    act(() => { st.set(c) })
    expect(view.result.current, 'a new bar waited behind the deferred catch-up').toBe(c)
    view.unmount()
  })

  it('TR7 the idle transition already queued at the show: it renders what the chart draws while the catch-up is deferred', async () => {
    vi.useFakeTimers({ toFake: FAKE })
    const a = SNAP()
    const st = fakeStore(a)
    const { vis, view } = mount(st)
    act(() => { vis.set('hidden') })
    const b = SNAP()                                            // the same data, a new snapshot
    act(() => { st.set(b) })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)                    // the idle task fires: its transition is queued...
      flipIn(vis)                                               // ...and the flip lands before it renders
    })
    expect(view.result.current, 'the queued transition rendered a new snapshot of the same data after the key').toBe(a)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    // ⚡⚡ (2026-12-23, R1) `b` draws what `a` draws (useBarSnapshot drawnEqual): the chart keeps `a` for good; the deferral
    // still ends, which the next DRAWN change proves (it lands)
    expect(view.result.current, 'the same drawing: the shown snapshot is kept (R1)').toBe(a)
    const c = SNAP({ status: 'provisional' })
    act(() => { st.set(c) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(view.result.current, 'NON-VACUITY: the deferral ended, a drawn change lands').toBe(c)
    view.unmount()
  })
})
