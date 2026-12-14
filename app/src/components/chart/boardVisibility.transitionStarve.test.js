// ⛔⛔ (2026-12-14, the normal-PC regular-hours sweep: charts|click within 60 ms 95.8% -> 88.6%, p95 39 -> 132 ms; typed
// 94.9% -> 83.5%; every slow switch's `dbx.starved` = 1 and every re-target after it `mode: "plain"`) THE PAGE'S "TRANSITIONS
// STARVE" SIGNAL IS A RATE, NEVER A LATCH (boardVisibility noteTransitionStarved / transitionsStarve).
//   T1 ONE starve (a fast PC's page load, a deep history join) does not turn it on: later re-targets and catch-ups stay
//      transitions (doubleBuffer.retargetCommitsPlain is the same signal, not a second one)
//   T2 TRANSITION_STARVE_ON_COUNT starves within TRANSITION_STARVE_WINDOW_MS turn it on
//   T3 the same count spread wider than the window does not (a rolling window, not a session total)
//   T4 it turns off again after TRANSITION_STARVE_QUIET_MS with no new starve; a starve inside the quiet time keeps it on
//   T5 (the slow PC, #5206 / #5233) starves every second or so: on within seconds
//   T6 the rig reads the rule, the count and the window from window.__uctTransitionStarve
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { noteTransitionStarved, transitionsStarve, transitionStarveStats, __resetTransitionStarveForTests,
  TRANSITION_STARVE_ON_COUNT, TRANSITION_STARVE_WINDOW_MS, TRANSITION_STARVE_QUIET_MS } from './boardVisibility'
import { retargetCommitsPlain, noteRetargetStarved, doubleBufferStats, __resetDoubleBufferStatsForTests } from './doubleBuffer'

beforeEach(() => { vi.useFakeTimers(); __resetDoubleBufferStatsForTests(); __resetTransitionStarveForTests() })
afterEach(() => { __resetDoubleBufferStatsForTests(); vi.useRealTimers() })

describe('the page-wide transitions-starve signal is a rolling-window rate', () => {
  it('T1 one starve does not make later re-targets or catch-ups plain', () => {
    expect(TRANSITION_STARVE_ON_COUNT, 'NON-VACUITY: the rule needs more than one starve').toBeGreaterThan(1)
    noteRetargetStarved()
    expect(doubleBufferStats().starvedRetargets).toBe(1)
    expect(transitionStarveStats().count, 'NON-VACUITY: the starve was counted').toBe(1)
    expect(transitionsStarve(), 'one starve latched the page plain').toBe(false)
    expect(retargetCommitsPlain(), 'one starved re-target made the next re-target plain').toBe(false)
    vi.advanceTimersByTime(30_000)
    expect(transitionsStarve()).toBe(false)
    expect(retargetCommitsPlain()).toBe(false)
  })

  it('T2 TRANSITION_STARVE_ON_COUNT starves within the window turn it on', () => {
    for (let i = 1; i < TRANSITION_STARVE_ON_COUNT; i++) {
      noteTransitionStarved(i % 2 ? 'catch-up' : 'retarget')
      vi.advanceTimersByTime(Math.floor(TRANSITION_STARVE_WINDOW_MS / (TRANSITION_STARVE_ON_COUNT + 1)))
      expect(transitionsStarve(), `on after ${i} starve(s)`).toBe(false)
    }
    noteTransitionStarved('retarget')
    expect(transitionsStarve()).toBe(true)
    expect(retargetCommitsPlain(), 'the re-targets read the same signal').toBe(true)
    const st = transitionStarveStats()
    expect(st.on).toBe(true)
    expect(st.count).toBe(TRANSITION_STARVE_ON_COUNT)
    expect(st.ons).toBe(1)
    expect(st.first).toBe('retarget')
  })

  it('T3 the same count spread wider than the window does not turn it on', () => {
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT * 3; i++) {
      noteTransitionStarved('catch-up')
      expect(transitionsStarve(), `on at starve ${i + 1}, ${TRANSITION_STARVE_WINDOW_MS + 1000} ms apart`).toBe(false)
      vi.advanceTimersByTime(Math.ceil(TRANSITION_STARVE_WINDOW_MS / (TRANSITION_STARVE_ON_COUNT - 1)) + 1000)
    }
    expect(transitionStarveStats().by['catch-up'], 'NON-VACUITY: every starve was noted').toBe(TRANSITION_STARVE_ON_COUNT * 3)
  })

  it('T4 it turns off after the quiet period with no new starve, and a starve inside it keeps it on', () => {
    for (let i = 0; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('retarget')
    expect(transitionsStarve(), 'NON-VACUITY: on').toBe(true)
    vi.advanceTimersByTime(TRANSITION_STARVE_QUIET_MS - 1000)
    expect(transitionsStarve(), 'off before the quiet period ran out').toBe(true)
    noteTransitionStarved('catch-up')                       // still starving: the quiet period starts again
    vi.advanceTimersByTime(TRANSITION_STARVE_QUIET_MS - 1000)
    expect(transitionsStarve(), 'a starve inside the quiet period did not keep it on').toBe(true)
    vi.advanceTimersByTime(2000)
    expect(transitionsStarve(), 'still plain after the quiet period').toBe(false)
    expect(retargetCommitsPlain(), 'the re-targets still commit plainly after the quiet period').toBe(false)
    const st = transitionStarveStats()
    expect(st.offs).toBe(1)
    expect(st.count, 'the old starves left the window').toBe(0)
    // ...and one new starve after that does not turn it back on
    noteTransitionStarved('retarget')
    expect(transitionsStarve()).toBe(false)
  })

  it('T5 (the slow PC) starves about every second: on within seconds', () => {
    let at = 0
    while (!transitionsStarve() && at < 10_000) { noteTransitionStarved('retarget'); vi.advanceTimersByTime(1000); at += 1000 }
    expect(transitionsStarve()).toBe(true)
    expect(at).toBeLessThanOrEqual(TRANSITION_STARVE_ON_COUNT * 1000)
  })

  it('T6 the rule, the count and the window are on window.__uctTransitionStarve', () => {
    const w = window.__uctTransitionStarve
    expect(w).toBeTruthy()
    expect(w.need).toBe(TRANSITION_STARVE_ON_COUNT)
    expect(w.windowMs).toBe(TRANSITION_STARVE_WINDOW_MS)
    expect(w.quietMs).toBe(TRANSITION_STARVE_QUIET_MS)
    expect(w.count).toBe(0)
    noteTransitionStarved('catch-up')
    expect(w.count).toBe(1)
    expect(w.on).toBe(false)
    expect(w.recent.length).toBe(1)
    for (let i = 1; i < TRANSITION_STARVE_ON_COUNT; i++) noteTransitionStarved('catch-up')
    expect(w.on).toBe(true)
    vi.advanceTimersByTime(TRANSITION_STARVE_QUIET_MS)
    expect(w.on, 'the page global reads the derived state, not a stale field').toBe(false)
  })
})
