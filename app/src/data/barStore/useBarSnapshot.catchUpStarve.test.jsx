// ⭐⭐ (2026-12-14, the low-end rig at a measured 4.2x CPU: arrow presses refused 'stale' on 38 of 67, the normal PC on 1 of
// 83, the same tickers, 1.1-2.5 s after the last paint) A HIDDEN CURRENT LAYER'S CATCH-UP THAT CANNOT COMMIT AS A
// TRANSITION COMMITS AS A PLAIN UPDATE (boardVisibility HIDDEN_CATCHUP_STARVE_MS, useBarSnapshot's idleNotify).
//   CS1 a catch-up transition still uncommitted HIDDEN_CATCHUP_STARVE_MS after it was scheduled (a starving main thread:
//       here React never gets to run it) is committed plainly once input is quiet: the layer renders the store's
//       snapshot of now, its pending entry is gone, and the starve is counted; ⛔⛔ (2026-12-14, normal-PC sweep:
//       charts|click within 60 ms 95.8% -> 88.6%) ONE starve does not mark the page (transitionsStarve stays off)
//   CS2 (the fast PC) a transition that commits leaves nothing to watch: no mark, no plain commit, the snapshot current
//   CS3 on a page that starves repeatedly (TRANSITION_STARVE_ON_COUNT within the window) the catch-up is a plain commit
//       from the start (no transition, no 250 ms wait)
//   CS3b after ONE earlier starve the next catch-up is still a transition
//   CS3c a page that starved repeatedly and then went TRANSITION_STARVE_QUIET_MS without a starve: a transition again
//   CS4 ONE page signal: starved catch-ups make the re-targets commit plainly too (doubleBuffer.retargetCommitsPlain),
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
  HIDDEN_QUIET_MS, TRANSITION_STARVE_ON_COUNT, TRANSITION_STARVE_QUIET_MS } from '../../components/chart/boardVisibility'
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
    expect(transitionStarveStats().by['catch-up']).toBe(1)
    expect(transitionStarveStats().count, 'the starve is counted in the page's window').toBe(1)
    expect(transitionsStarve(), 'ONE starve marked the page: every later catch-up would be plain').toBe(false)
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

  it('CS3 on a page that starves repeatedly the catch-up is a plain commit from the start', async () => {
    vi.useFakeTimers()
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('retarget')
    expect(transitionsStarve(), 'NON-VACUITY: the page starves').toBe(true)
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

  // the catch-up's mode on this page: a transition (the hook asked startTransition) or a plain commit from the start
  async function catchUpMode() {
    const { s, view, drawn } = await hiddenLayerBehind()
    H.hold = true
    H.seen = 0
    const plain0 = hiddenFeedStats().plain
    await act(async () => { await vi.advanceTimersByTimeAsync(TO_RUN) })
    const mode = H.seen > 0 ? 'transition' : hiddenFeedStats().plain > plain0 && view.result.current === s.getBaseSnapshot(K) && view.result.current !== drawn ? 'plain' : 'none'
    view.unmount()
    return mode
  }

  it('CS3b (the fast PC) after ONE earlier starve the next catch-up is still a transition', async () => {
    vi.useFakeTimers()
    noteTransitionStarved('catch-up')
    expect(transitionStarveStats().count, 'NON-VACUITY: one starve counted').toBe(1)
    expect(await catchUpMode(), 'one starve latched every later catch-up plain').toBe('transition')
  })

  it('CS3c the repeatedly starved page goes back to transitions after the quiet period', async () => {
    vi.useFakeTimers()
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('retarget')
    expect(await catchUpMode(), 'NON-VACUITY: plain while it starves').toBe('plain')
    await act(async () => { await vi.advanceTimersByTimeAsync(TRANSITION_STARVE_QUIET_MS + 10) })
    expect(transitionsStarve(), 'still marked after the quiet period').toBe(false)
    expect(await catchUpMode()).toBe('transition')
  })

  it('CS4 one page signal: starved catch-ups make the re-targets commit plainly; the double buffer reset clears it', () => {
    expect(retargetCommitsPlain()).toBe(false)
    noteTransitionStarved('catch-up')
    expect(retargetCommitsPlain(), 'ONE starved catch-up made the re-targets plain').toBe(false)
    for (let i = 1; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')
    expect(retargetCommitsPlain(), 'a re-target on a page whose catch-ups starve repeatedly would still be a transition').toBe(true)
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
