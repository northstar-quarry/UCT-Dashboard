// ⭐⭐ (2026-12-14, the low-end rig at a measured 4.2x CPU: arrow presses refused 'stale' on 38 of 67, the normal PC on 1 of
// 83, the same tickers, 1.1-2.5 s after the last paint) A HIDDEN CURRENT LAYER'S CATCH-UP THAT CANNOT COMMIT AS A
// TRANSITION COMMITS AS A PLAIN UPDATE (boardVisibility HIDDEN_CATCHUP_STARVE_MS, useBarSnapshot's idleNotify).
//   CS1 a catch-up transition still uncommitted HIDDEN_CATCHUP_STARVE_MS after it was scheduled (a starving main thread:
//       here React never gets to run it) is committed plainly once input is quiet: the layer renders the store's
//       snapshot of now, its pending entry is gone, and the page is marked (transitionsStarve)
//   CS2 (the fast PC) a transition that commits leaves nothing to watch: no mark, no plain commit, the snapshot current
//   CS3 on a marked page the catch-up is a plain commit from the start (no transition, no 250 ms wait)
//   CS4 ONE page signal: a starved catch-up makes the re-targets commit plainly too (doubleBuffer.retargetCommitsPlain),
//       and the double buffer's test reset clears it
//   CS5 not watched where no commit is expected: a hidden document marks nothing
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// the catch-up's transition, held when a test says so: React never runs it (what a starving main thread does to it)
const H = vi.hoisted(() => ({ hold: false, held: [], seen: 0 }))
vi.mock('react', async (orig) => {
  const m = await orig()
  return {
    ...m,
    startTransition: (fn) => {
      H.seen += 1
      if (H.hold) { H.held.push(fn); return undefined }
      return m.startTransition(fn)
    },
  }
})

import { useBarSnapshot } from './useBarSnapshot'
import { createBarStore } from './index'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { BoardVisibilityContext, createBoardVisibility, hasPendingCurrent, hiddenFeedStats, __resetHiddenFeedForTests,
  HIDDEN_CATCHUP_STARVE_MS, transitionsStarve, transitionStarveStats, noteTransitionStarved, __resetTransitionStarveForTests,
  HIDDEN_QUIET_MS } from '../../components/chart/boardVisibility'
import { retargetCommitsPlain, __resetDoubleBufferStatsForTests } from '../../components/chart/doubleBuffer'

const K = keyOf({ sym: 'AAA', tf: '5' })
const LIVE = (t, c) => ({ sym: 'AAA', tf: '5', t_s: t, bar: { t: t * 1000, o: c, h: c, l: c, c, v: 1 }, rev: t })
function store() {
  const io = { memPeekEntry: () => null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
  return createBarStore({ request: vi.fn(() => new Promise(() => {})), io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
}
/** a hidden CURRENT layer (the double buffer's) whose chart drew the key, then the store moved under it */
async function hiddenLayerBehind() {
  const s = store()
  const vis = createBoardVisibility({ layer: true, current: true })
  const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
  const view = renderHook(() => useBarSnapshot(K, { store: s, wake: 'base' }), { wrapper })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  act(() => { s.applyLive(K, LIVE(1762786800, 1)) })
  act(() => { vis.set('hidden') })
  const drawn = view.result.current
  act(() => { s.applyLive(K, LIVE(1762787100, 2)) })   // the next 5-minute bucket: a base change under the hidden layer
  return { s, vis, view, drawn }
}
// (the hidden feed's first catch-up runs in an input-quiet task: whenInputQuiet's own wait, at most HIDDEN_QUIET_MS)
const TO_RUN = HIDDEN_QUIET_MS + 20

beforeEach(() => {
  H.hold = false; H.held.length = 0; H.seen = 0
  __resetHiddenFeedForTests(); __resetTransitionStarveForTests(); __resetDoubleBufferStatsForTests()
})
afterEach(() => { vi.useRealTimers(); H.hold = false })

describe('a hidden catch-up that cannot commit as a transition commits plainly', () => {
  it('CS1 uncommitted HIDDEN_CATCHUP_STARVE_MS after it was scheduled: committed plainly, the page marked', async () => {
    vi.useFakeTimers()
    const { s, vis, view, drawn } = await hiddenLayerBehind()
    H.hold = true
    await act(async () => { await vi.advanceTimersByTimeAsync(TO_RUN) })
    expect(H.held.length, 'NON-VACUITY: the catch-up was scheduled as a transition, and held').toBe(1)
    expect(view.result.current, 'NON-VACUITY: the held transition drew nothing').toBe(drawn)
    expect(hasPendingCurrent(vis), 'NON-VACUITY: the catch-up is pending').toBe(true)
    expect(transitionsStarve(), 'marked before the watch ran out').toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_CATCHUP_STARVE_MS + TO_RUN) })
    expect(view.result.current, 'the layer still draws the bars it had').toBe(s.getBaseSnapshot(K))
    expect(view.result.current).not.toBe(drawn)
    expect(hasPendingCurrent(vis), 'the plain commit did not report the catch-up').toBe(false)
    expect(transitionsStarve()).toBe(true)
    expect(transitionStarveStats().by['catch-up']).toBe(1)
    expect(hiddenFeedStats().starved).toBe(1)
    expect(hiddenFeedStats().plain).toBe(1)
    view.unmount()
  })

  it('CS2 (the fast PC) a transition that commits: nothing is marked, nothing committed again', async () => {
    vi.useFakeTimers()
    const { s, vis, view } = await hiddenLayerBehind()
    await act(async () => { await vi.advanceTimersByTimeAsync(TO_RUN) })
    expect(H.seen, 'NON-VACUITY: the catch-up was a transition').toBeGreaterThanOrEqual(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_CATCHUP_STARVE_MS + TO_RUN) })
    expect(view.result.current).toBe(s.getBaseSnapshot(K))
    expect(hasPendingCurrent(vis)).toBe(false)
    expect(transitionsStarve(), 'a committed catch-up counted as starved').toBe(false)
    expect(hiddenFeedStats().starved).toBe(0)
    expect(hiddenFeedStats().plain).toBe(0)
    view.unmount()
  })

  it('CS3 on a marked page the catch-up is a plain commit from the start', async () => {
    vi.useFakeTimers()
    noteTransitionStarved('retarget')
    const { s, vis, view, drawn } = await hiddenLayerBehind()
    H.hold = true
    H.seen = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(TO_RUN) })
    expect(H.seen, 'a marked page scheduled the catch-up as a transition').toBe(0)
    expect(view.result.current, 'drawn in the task that ran it, without the starve wait').toBe(s.getBaseSnapshot(K))
    expect(view.result.current).not.toBe(drawn)
    expect(hasPendingCurrent(vis)).toBe(false)
    expect(hiddenFeedStats().plain).toBe(1)
    expect(hiddenFeedStats().starved).toBe(0)
    view.unmount()
  })

  it('CS4 one page signal: a starved catch-up makes the re-targets commit plainly; the double buffer reset clears it', () => {
    expect(retargetCommitsPlain()).toBe(false)
    noteTransitionStarved('catch-up')
    expect(retargetCommitsPlain(), 'a re-target after a starved catch-up would still be a transition').toBe(true)
    __resetDoubleBufferStatsForTests()
    expect(retargetCommitsPlain()).toBe(false)
    expect(transitionsStarve()).toBe(false)
  })

  it('CS5 a hidden document is not watched: nothing is marked', async () => {
    vi.useFakeTimers()
    const { view } = await hiddenLayerBehind()
    H.hold = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(TO_RUN + HIDDEN_CATCHUP_STARVE_MS + TO_RUN) })
      expect(H.held.length, 'NON-VACUITY: the catch-up was scheduled and held').toBe(1)
      expect(transitionsStarve(), 'a background tab marked the page').toBe(false)
    } finally {
      delete document.hidden
    }
    view.unmount()
  })
})
