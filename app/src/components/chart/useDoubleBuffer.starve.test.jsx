// ⭐⭐ (2026-12-13, the low-end rig: 172 of 197 symbol presses refused 'shadow-other-row', 1.8-5 s between presses) A HIDDEN
// RE-TARGET THAT CANNOT COMMIT AS A TRANSITION COMMITS AS A PLAIN UPDATE (useDoubleBuffer RETARGET_STARVE_MS).
// The starved transition is modelled inside ONE act(): React renders nothing there until the act ends, so a re-target
// issued as a transition is still uncommitted when the clock passes RETARGET_STARVE_MS (on the slow PC: every urgent update
// restarted its render). A press rendered after that, in the same batch, reads the layers as React commits them NOW.
//   S1 starved: the plain commit lands with the next urgent render, so a press finds the hidden layer SET to the row
//      ('shadow-unreported': its chart has not reported yet, the flip proof is untouched), never 'no-shadow' (the mount's
//      layer still empty) or 'shadow-other-row'
//   S2 CONTROL (the fast PC): a transition that commits in time changes nothing: no starve, the page stays on
//      transitions, the front never moves
//   S3 while the page starves REPEATEDLY (boardVisibility TRANSITION_STARVE_ON_COUNT within TRANSITION_STARVE_WINDOW_MS:
//      this starve makes the count) the page's next re-targets commit plainly at once (no second wait)
//   S4 the stage clocks are on the page from the module's load (window.__uctDoubleBuffer.retargetLog)
//   S5 ⛔⛔ (2026-12-14, normal-PC sweep: charts|click within 60 ms 95.8% -> 88.6%) ONE starve on a fast page is rescued
//      by its own plain commit and changes nothing after it: the next re-target is a transition again
//   S6 the page that starved repeatedly goes back to transitions after TRANSITION_STARVE_QUIET_MS without a starve
// Mutation proof (remote run 49122375946): the starve timer disabled -> S1 red ('no-shadow'), S3 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))

const { useDoubleBuffer, RETARGET_STARVE_MS } = await import('./useDoubleBuffer')
const { HIDDEN_QUIET_MS, TRANSITION_STARVE_ON_COUNT, TRANSITION_STARVE_QUIET_MS, noteTransitionStarved, transitionStarveStats } = await import('./boardVisibility')
const db = await import('./doubleBuffer')
const nf = await import('./neighborFrames')

let frames
const runFrames = () => { const fs = frames.splice(0); for (const f of fs) if (f) f(performance.now()) }
const settings = { look: 1 }
const member = { m: 1 }
let scope
const base = () => ({ eligible: true, sym: 'AAA', tf: 'D', settings, scope, member, parentVis: null, panes: () => [], layerEls: () => [] })
const reportFront = (h) => act(() => { h.result.current.reporters[h.result.current.front]({ sym: h.result.current.syms[h.result.current.front], tf: 'D', ext: false, bars: [1] }) })
const why = () => db.doubleBufferStats().why

beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (h) => { frames[h - 1] = null })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  scope = {}
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  db.__resetDoubleBufferStatsForTests(); db.__resetRetargetLaneForTests()   // (the stats reset forgets the starved page too)
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  nf.publishScanNeighbors('BBB', ['CCC', 'DDD'], [])
  nf.publishScanNeighbors('CCC', ['DDD', 'EEE'], [])
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete document.hidden; nf.__setNeighborFramesForTests(null); db.__resetDoubleBufferStatsForTests() })

describe('a starved hidden re-target commits as a plain update', () => {
  it('S1 starved past RETARGET_STARVE_MS: the next render holds the row, a press is never refused shadow-other-row', () => {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    reportFront(h)
    act(() => {
      runFrames(); vi.advanceTimersByTime(1)                    // the mount's re-target is issued (a transition)
      expect(db.doubleBufferStats().retargets).toBe(1)
      expect(db.doubleBufferStats().retargetLog.at(-1).mode).toBe('transition')
      vi.advanceTimersByTime(RETARGET_STARVE_MS + HIDDEN_QUIET_MS + 5)   // still uncommitted: starved
      h.rerender({ ...base(), sym: 'BBB' })                     // the press to the row ahead
    })
    // (without the plain commit the layer is still on its old row: none at mount, 'no-shadow'; a previous row, 'shadow-other-row')
    expect(why()['no-shadow'], `the hidden layer was not set to the row: ${JSON.stringify(why())}`).toBeUndefined()
    expect(why()['shadow-other-row'], `the hidden layer was still on the old row: ${JSON.stringify(why())}`).toBeUndefined()
    expect(why()['shadow-unreported'], JSON.stringify(why())).toBe(1)
    expect(db.doubleBufferStats().flips, 'no flip before the layer reported (the proof is unchanged)').toBe(0)
    expect(db.doubleBufferStats().starvedRetargets).toBe(1)
    expect(transitionStarveStats().count, 'the starve is counted in the page window').toBe(1)
    expect(db.retargetCommitsPlain(), 'ONE starve made the later re-targets of the page plain').toBe(false)
    const rec = db.doubleBufferStats().retargetLog[0]
    expect(rec.starved).toBe(true)
    expect(rec.toSet, 'the commit is stamped on the record').not.toBeNull()
  })

  it('S2 control (fast PC): a transition that commits in time changes nothing', () => {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    reportFront(h)
    act(() => { runFrames(); vi.advanceTimersByTime(1) })      // issued, committed when the act ends
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    act(() => { vi.advanceTimersByTime(RETARGET_STARVE_MS * 4) })
    expect(db.retargetCommitsPlain(), 'a committed re-target counted as starved').toBe(false)
    expect(db.doubleBufferStats().starvedRetargets).toBe(0)
    expect(h.result.current.front).toBe(0)
    expect(h.result.current.syms[0], 'the front never moves for a hidden re-target').toBe('AAA')
    const rec = db.doubleBufferStats().retargetLog[0]
    expect(rec).toMatchObject({ sym: 'BBB', tf: 'D', mode: 'transition', starved: false })
    expect(rec.toSet).not.toBeNull()
    // and its report closes the record
    act(() => { h.result.current.reporters[1]({ sym: 'BBB', tf: 'D', ext: false, bars: [2] }) })
    expect(rec.toReport).not.toBeNull()
  })

  it('S3 while the page starves repeatedly, the next re-target commits plainly at once', () => {
    for (let i = 1; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')   // the page starved before
    expect(db.retargetCommitsPlain(), 'NON-VACUITY: not yet on').toBe(false)
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    reportFront(h)
    act(() => {
      runFrames(); vi.advanceTimersByTime(1)
      vi.advanceTimersByTime(RETARGET_STARVE_MS + HIDDEN_QUIET_MS + 5)
    })
    expect(db.retargetCommitsPlain()).toBe(true)
    expect(h.result.current.syms).toEqual(['AAA', 'BBB'])
    // the front moves to the row by a normal switch (the layer never reported), and draws it
    h.rerender({ ...base(), sym: 'CCC' })
    reportFront(h)
    const was = { ...why() }
    const n = db.doubleBufferStats().retargets
    const f = h.result.current.front
    act(() => {
      runFrames(); vi.advanceTimersByTime(1)                    // the re-target to the row ahead of CCC: plain at once
      expect(db.doubleBufferStats().retargets).toBe(n + 1)
      expect(db.doubleBufferStats().retargetLog.at(-1)?.mode, JSON.stringify(db.doubleBufferStats().retargetLog)).toBe('plain')
      h.rerender({ ...base(), sym: db.doubleBufferStats().retargetLog.at(-1).sym })   // pressed before any wait
    })
    const d = (k) => (why()[k] || 0) - (was[k] || 0)
    expect(d('shadow-other-row'), JSON.stringify(why())).toBe(0)
    expect(d('shadow-unreported'), JSON.stringify(why())).toBe(1)
    expect(h.result.current.front, 'not a flip: the layer never reported').toBe(f)
  })

  // the mount's re-target starves (RETARGET_STARVE_MS), then the front moves to the layer's row by a normal switch and
  // draws it: the mode of the re-target issued next (to the row ahead of CCC)
  const starveTheMount = (h) => {
    reportFront(h)
    act(() => {
      runFrames(); vi.advanceTimersByTime(1)
      vi.advanceTimersByTime(RETARGET_STARVE_MS + HIDDEN_QUIET_MS + 5)
    })
    expect(db.doubleBufferStats().starvedRetargets, 'NON-VACUITY: the re-target of the mount starved').toBe(1)
    expect(h.result.current.syms, 'NON-VACUITY: its own plain commit rescued it').toEqual(['AAA', 'BBB'])
  }
  const nextRetargetMode = (h) => {
    h.rerender({ ...base(), sym: 'CCC' })
    reportFront(h)
    const n = db.doubleBufferStats().retargets
    let mode = null
    act(() => {
      runFrames(); vi.advanceTimersByTime(1)
      expect(db.doubleBufferStats().retargets, 'NON-VACUITY: a re-target was issued').toBe(n + 1)
      mode = db.doubleBufferStats().retargetLog.at(-1)?.mode
    })
    return mode
  }

  it('S5 (the fast PC) ONE starve changes nothing after it: the next re-target is a transition', () => {
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    starveTheMount(h)
    expect(db.retargetCommitsPlain()).toBe(false)
    expect(nextRetargetMode(h), `one starve latched the page plain: ${JSON.stringify(db.doubleBufferStats().retargetLog)}`).toBe('transition')
  })

  it('S6 the starving page goes back to transitions after the quiet period', () => {
    for (let i = 1; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')
    const h = renderHook((p) => useDoubleBuffer(p), { initialProps: base() })
    starveTheMount(h)
    expect(db.retargetCommitsPlain(), 'NON-VACUITY: the page starves').toBe(true)
    act(() => { vi.advanceTimersByTime(TRANSITION_STARVE_QUIET_MS + 10) })
    expect(db.retargetCommitsPlain(), 'still plain after the quiet period').toBe(false)
    expect(nextRetargetMode(h), JSON.stringify(db.doubleBufferStats().retargetLog)).toBe('transition')
  })

  it('S4 the stage clocks are readable from the page before any press', () => {
    expect(window.__uctDoubleBuffer).toBe(db.doubleBufferStats())
    expect(Array.isArray(window.__uctDoubleBuffer.retargetLog)).toBe(true)
    expect(Array.isArray(window.__uctDoubleBuffer.log)).toBe(true)
  })
})
