// ⭐⭐ (2026-12-28, the review of #6671, finding 3) THE FRESHEN'S OWN BUDGET (doubleBuffer freshenAllowed). A freshen is a
// hidden chart's render and pass inside the press. It was held back by the page's press pre-render budget, which only
// POINTER presses feed: a keyboard session was never over budget, and a page that went over on pointer draws and was then
// driven by keys never freshened again until reload. The freshen is judged on its own measured cost, and it recovers:
//   B1 no samples of its own: never over by itself; the page's pre-render verdict stands in
//   B2 a keyboard session (no pre-render sample ever): slow freshens put the page over ITS budget after
//      FRESHEN_BUDGET_MIN_SAMPLES of them, not before
//   B3 it recovers: over budget, one press per FRESHEN_REPROBE_MS freshens again (a new sample); fast samples bring the
//      median under the budget and the freshens are free again
//   B4 the median is taken over the last FRESHEN_BUDGET_SAMPLES; one slow freshen among fast ones is not over
//   B5 a page over on POINTER draws and then driven by keys: held at first, one freshen FRESHEN_REPROBE_MS later, and
//      after FRESHEN_BUDGET_MIN_SAMPLES of its own the freshen is judged on itself, whatever the pointer verdict still says
//   B6 a verdict that clears starts the next over-budget wait afresh
//   B7 the counts: freshenHeld by why, freshenThrew, freshenOver; reset with the stats
//   B8 (the referee's runs on #6671) the row cap: a layer whose pass will hold more than FRESHEN_MAX_ROWS rows is too
//      deep to freshen; an unknown count is not refused by it
//   B9 `freshenCosts`: each freshen with the rows its layer held; bounded; reset with the stats
import { describe, it, expect, beforeEach } from 'vitest'
import * as db from './doubleBuffer'

const { FRESHEN_BUDGET_MS: BUDGET, FRESHEN_BUDGET_SAMPLES: SAMPLES, FRESHEN_BUDGET_MIN_SAMPLES: MIN, FRESHEN_REPROBE_MS: REPROBE } = db
const ran = (ms, now) => db.noteFreshen(true, true, 'sym', ms, now)
const stats = () => db.doubleBufferStats()
beforeEach(() => { db.__resetDoubleBufferStatsForTests() })

describe('the freshen budget', () => {
  it('B1 no samples of its own: never over by itself; the pre-render verdict stands in', () => {
    expect([BUDGET, SAMPLES, MIN, REPROBE], 'NON-VACUITY: the constants').toEqual([100, 5, 3, 20000])
    expect(db.freshenMedian()).toBe(null)
    expect(db.freshenOverBudget()).toBe(false)
    expect(db.freshenOverBudget(true)).toBe(true)
    expect(db.freshenAllowed(1000)).toBe(true)
    expect(db.freshenAllowed(1000, true), 'a page whose press draws are over budget freshened').toBe(false)
  })

  it('B2 a keyboard session: slow freshens put the page over its own budget after the minimum of samples', () => {
    ran(BUDGET + 50, 1000); ran(BUDGET + 60, 2000)
    expect(db.freshenMedian(), 'judged on fewer than the minimum of samples').toBe(null)
    expect(db.freshenAllowed(2500)).toBe(true)
    expect(stats().freshenOver).toBe(false)
    ran(BUDGET + 70, 3000)
    expect(db.freshenMedian()).toBe(BUDGET + 60)
    expect(db.freshenOverBudget(), 'three slow freshens and no pointer sample: the page was never over budget').toBe(true)
    expect(stats().freshenOver).toBe(true)
    expect(db.freshenAllowed(3500)).toBe(false)
    expect(db.freshenAllowed(3000 + REPROBE - 1)).toBe(false)
    // exactly at the budget is not over it
    db.__resetDoubleBufferStatsForTests()
    ran(BUDGET, 1); ran(BUDGET, 2); ran(BUDGET, 3)
    expect(db.freshenOverBudget()).toBe(false)
  })

  it('B3 it recovers: one press per FRESHEN_REPROBE_MS freshens again, and fast samples free the freshens', () => {
    ran(BUDGET + 50, 1000); ran(BUDGET + 60, 2000); ran(BUDGET + 70, 3000)
    let t = 3000 + REPROBE
    expect(db.freshenAllowed(t), 'an over-budget page never freshened again').toBe(true)
    ran(20, t)                                   // [150, 160, 170, 20]: still over
    expect(db.freshenOverBudget()).toBe(true)
    expect(db.freshenAllowed(t + 1), 'more than one press per re-probe window freshened').toBe(false)
    expect(db.freshenAllowed(t + REPROBE - 1)).toBe(false)
    t += REPROBE
    expect(db.freshenAllowed(t)).toBe(true)
    ran(20, t)                                   // [150, 160, 170, 20, 20]: the median is 150
    expect(db.freshenOverBudget()).toBe(true)
    t += REPROBE
    expect(db.freshenAllowed(t)).toBe(true)
    ran(20, t)                                   // the last five: [160, 170, 20, 20, 20]: the median is 20
    expect(db.freshenMedian()).toBe(20)
    expect(db.freshenOverBudget()).toBe(false)
    expect(stats().freshenOver).toBe(false)
    expect(db.freshenAllowed(t + 1), 'a page back under its budget still waited').toBe(true)
    expect(db.freshenAllowed(t + 2, true), 'the pointer verdict overrode the freshen own samples').toBe(true)
  })

  it('B4 the median is over the last samples only; one slow freshen among fast ones is not over', () => {
    for (let i = 0; i < 4; i++) ran(10, 100 + i)
    ran(BUDGET * 5, 200)
    expect(db.freshenMedian()).toBe(10)
    expect(db.freshenOverBudget()).toBe(false)
    // old slow samples leave the window
    db.__resetDoubleBufferStatsForTests()
    for (let i = 0; i < 3; i++) ran(BUDGET * 3, 100 + i)
    expect(db.freshenOverBudget()).toBe(true)
    for (let i = 0; i < SAMPLES; i++) ran(5, 1000 + i)
    expect(db.freshenMedian()).toBe(5)
    expect(db.freshenOverBudget()).toBe(false)
  })

  it('B5 over on pointer draws, then driven by keys: held, re-probed, then judged on its own freshens', () => {
    expect(db.freshenAllowed(1000, true)).toBe(false)
    expect(db.freshenAllowed(1000 + REPROBE - 1, true), 'the first re-probe came early').toBe(false)
    let t = 1000 + REPROBE
    expect(db.freshenAllowed(t, true), 'a page over on pointer draws never freshened again (off until reload)').toBe(true)
    ran(10, t)
    expect(db.freshenAllowed(t + 1, true), 'one sample of its own and the pointer verdict was dropped').toBe(false)
    t += REPROBE
    expect(db.freshenAllowed(t, true)).toBe(true)
    ran(12, t)
    expect(db.freshenAllowed(t + 1, true)).toBe(false)
    t += REPROBE
    expect(db.freshenAllowed(t, true)).toBe(true)
    ran(11, t)
    // three samples of its own: the freshen is judged on itself
    expect(db.freshenMedian()).toBe(11)
    expect(db.freshenOverBudget(true)).toBe(false)
    expect(db.freshenAllowed(t + 1, true), 'fast freshens on a page whose pointer draws were slow stayed off').toBe(true)
  })

  it('B6 a verdict that clears starts the next over-budget wait afresh', () => {
    expect(db.freshenAllowed(1000, true)).toBe(false)
    expect(db.freshenAllowed(2000, false)).toBe(true)
    expect(db.freshenAllowed(1000 + REPROBE + 5000, true), 'the wait counted from an over-budget spell that had ended').toBe(false)
    expect(db.freshenAllowed(1000 + 2 * REPROBE + 5000, true)).toBe(true)
  })

  it('B7 the counts, and their reset', () => {
    expect(stats().freshenHeld).toEqual({ budget: 0, backoff: 0, rows: 0 })
    db.noteFreshenHeld('budget'); db.noteFreshenHeld('budget'); db.noteFreshenHeld('backoff')
    db.noteFreshenThrew()
    expect(stats().freshenHeld).toEqual({ budget: 2, backoff: 1, rows: 0 })
    expect(stats().freshenThrew).toBe(1)
    ran(BUDGET * 2, 1); ran(BUDGET * 2, 2); ran(BUDGET * 2, 3)
    expect(stats().freshenOver).toBe(true)
    expect(db.freshenAllowed(4)).toBe(false)
    db.__resetDoubleBufferStatsForTests()
    expect(stats().freshenHeld).toEqual({ budget: 0, backoff: 0, rows: 0 })
    expect(stats().freshenThrew).toBe(0)
    expect(stats().freshenOver).toBe(false)
    expect(db.freshenAllowed(4), 'the reset kept the samples').toBe(true)
    // a freshen that ran nothing is no sample
    db.__resetDoubleBufferStatsForTests()
    db.noteFreshen(false, false, 'sym', 500, 10)
    expect(stats().freshenMs).toEqual([])
    expect(stats().freshenMissed).toBe(1)
  })

  // ── (the referee's runs on #6671) what a freshen costs follows the rows of its layer ──
  it('B8 the row cap: over FRESHEN_MAX_ROWS is too deep; an unknown count is not refused by it', () => {
    expect(db.FRESHEN_MAX_ROWS, 'NON-VACUITY: the number chosen (doubleBuffer.js says why)').toBe(14000)
    // the layers the referee saw freshened within a frame, and the deepest full pass it saw swap clean
    for (const rows of [0, 1003, 1783, 11476, 13949, 14000]) expect(db.freshenTooDeep(rows), `${rows} rows`).toBe(false)
    // one 60-minute chart at these cost its press 41 and 25.4 ms
    for (const rows of [14001, 16771, 32196, 40875, 62020]) expect(db.freshenTooDeep(rows), `${rows} rows`).toBe(true)
    for (const unknown of [null, undefined, NaN, Infinity, '40000', {}]) expect(db.freshenTooDeep(unknown), String(unknown)).toBe(false)
  })

  it('B9 freshenCosts: each freshen with the rows its layer held; bounded; reset with the stats', () => {
    db.noteFreshen(true, true, 'click', 9.84, 1, 1500.7)
    db.noteFreshen(true, false, 'sym', 31, 2, 13949)
    ran(12, 3)                                    // (rows not known: a sample of the budget, no entry here)
    db.noteFreshen(false, false, 'sym', 5, 4, 900)   // (nothing ran: no sample at all)
    expect(stats().freshenCosts).toEqual([{ rows: 1500, ms: 9.8 }, { rows: 13949, ms: 31 }])
    expect(stats().freshenMs).toEqual([9.8, 31, 12])
    for (let i = 0; i < 80; i++) db.noteFreshen(true, true, 'sym', 7, 10 + i, 1000)
    expect(stats().freshenCosts.length, 'the log is bounded').toBe(64)
    db.noteFreshenHeld('rows')
    expect(stats().freshenHeld).toEqual({ budget: 0, backoff: 0, rows: 1 })
    db.__resetDoubleBufferStatsForTests()
    expect(stats().freshenCosts).toEqual([])
    expect(stats().freshenHeld).toEqual({ budget: 0, backoff: 0, rows: 0 })
  })
  // ── (end of E1) ──
})
