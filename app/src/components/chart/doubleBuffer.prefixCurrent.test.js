// ⭐ (2026-12-03, the owner's PC: presses refused 'stale' 100-150 ms after the hidden chart reported, its 3,014 rows against
// the store's 19,320 with the newest bar the same: the deep history joined in between) THE SAME VIEW FROM FEWER OLDER ROWS
// (doubleBuffer barsCurrentFor): the drawn rows are the store's newest rows, bar for bar, and cover the view (`want.need`).
//   P1 the store gained only OLDER rows and the drawn rows cover the view: the flip (by content)
//   P2 drawn rows short of the view: 'stale', as before (the switch holds for a covering page)
//   P3 (2026-12-04) the newest bar ticked (same time, its prices moved): a TAIL flip (catch-up after the paint);
//      P3b the newest bar at ANOTHER time (a bar missing / shifted): 'stale'
//   P4 an OLDER drawn bar differs from the store's (a corrected history joined): 'stale'
//   P5 no `need` (a custom timeframe, a caller that names none): only the whole array proves it, as before
//   P6 the whole-array rules are unchanged (same array; same bars in another array; another length with need 0)
import { describe, it, expect } from 'vitest'
import { flipDecision, barsCurrentFor } from './doubleBuffer'
import { __setPressSamePictureForTests, __setPressSamePictureWideForTests } from './pressSwitch'

// (the rules by whole array alone: what chart/samePicture says after them is in its own tests)
__setPressSamePictureForTests(false); __setPressSamePictureWideForTests(false)

const bar = (t, c = 10) => Object.freeze({ t, o: c, h: c + 1, l: c - 1, c, v: 100 })
const rows = (from, to) => Object.freeze(Array.from({ length: to - from }, (_, i) => bar(from + i)))
const settings = { a: 1 }
const NEED = 400
const drawn = rows(1000, 1600)                       // 600 rows: what the hidden chart drew
const deeper = Object.freeze([...rows(0, 1000), ...drawn.map((b) => ({ ...b }))])   // the store now: older rows joined, the newest the same bars in new objects
const want = { sym: 'BBB', tf: 'D', ext: false, settings, need: NEED }
const report = { sym: 'BBB', tf: 'D', ext: false, bars: drawn, settings }
const ok = () => 'ok'

describe('the flip rule: the same view from fewer older rows', () => {
  it('NON-VACUITY: the store holds more rows, so the whole-array proof refuses it', () => {
    expect(flipDecision({ ...want, need: 0 }, report, () => deeper, ok)).toEqual({ flip: false, why: 'stale' })
  })
  it('P1 only older rows joined and the drawn rows cover the view: the flip, by content', () => {
    expect(flipDecision(want, report, () => deeper, ok)).toEqual({ flip: true, why: 'flip', byContent: true })
    expect(barsCurrentFor(deeper, drawn, NEED)).toBe(true)
  })
  it('P2 drawn rows short of the view stay stale', () => {
    expect(flipDecision({ ...want, need: 601 }, report, () => deeper, ok)).toEqual({ flip: false, why: 'stale' })
  })
  it('P3 the newest bar ticked: a tail flip', () => {
    const ticked = Object.freeze([...deeper.slice(0, -1), bar(1599, 11)])
    expect(flipDecision(want, report, () => ticked, ok)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true })
  })
  it('P3b the newest bar at another time: stale', () => {
    const shifted = Object.freeze([...deeper.slice(0, -1), bar(1650, 11)])
    expect(flipDecision(want, report, () => shifted, ok)).toEqual({ flip: false, why: 'stale' })
  })
  it('P4 an older drawn bar differs from the store\'s: stale', () => {
    const fixed = deeper.slice(); fixed[1000] = bar(1000, 9)
    expect(flipDecision(want, report, () => Object.freeze(fixed), ok)).toEqual({ flip: false, why: 'stale' })
    // and a store whose newest rows are shifted (a bar missing) is never matched by position alone
    const shifted = Object.freeze([...rows(0, 1001), ...drawn.slice(0, -1)])
    expect(barsCurrentFor(shifted, drawn, NEED)).toBe(false)
  })
  it('P5 no need: only the whole array proves it', () => {
    expect(barsCurrentFor(deeper, drawn, 0)).toBe(false)
    expect(barsCurrentFor(deeper, drawn)).toBe(false)
  })
  it('P6 the whole-array rules are unchanged', () => {
    expect(barsCurrentFor(drawn, drawn, 0)).toBe(true)
    expect(barsCurrentFor(drawn.map((b) => ({ ...b })), drawn, 0)).toBe(true)
    expect(barsCurrentFor(rows(1000, 1599), drawn, NEED)).toBe(false)   // FEWER rows in the store: never current by suffix
    expect(barsCurrentFor(null, drawn, NEED)).toBe(false)
    expect(barsCurrentFor(deeper, [], NEED)).toBe(false)
  })
})
