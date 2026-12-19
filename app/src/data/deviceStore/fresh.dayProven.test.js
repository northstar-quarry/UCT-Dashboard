// @vitest-environment node
// fresh.deviceDayProven (2026-12-19, the `daily-hold` route): a device D copy whose newest row is before the daily paint
// frontier (marketSession.expectedDailyTailForPaintET) is the server's whole daily now ONLY on one of two words:
//   A  `seedAsof` === the frontier: the copy is its pack's rows, built after that session's close (a quiet name's last row is
//      older: the server has no row for the days between either). Off-hours only, by construction: in the session the
//      frontier is today and no pack is as of today.
//   B  `noDayRow` === the frontier (today, from the open): the server's own daily set has no row today, said within
//      NO_DAY_ROW_FRESH_S (the ONE bound, resample.periodKnown's too).
//   R  everything else refuses: no word, a word for another day, a stale word, a copy at the frontier, no stamp, no clock.
import { describe, it, expect } from 'vitest'
import { deviceDayProven, noDayRowFresh, NO_DAY_ROW_FRESH_S } from './fresh'
import { NO_DAY_ROW_FRESH_S as RESAMPLE_BOUND } from './resample'

const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST
const dayEnd = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000 + 86400

const SAT = et('2026-12-12', 13)          // the frontier is Friday 12-11
const WED_RTH = et('2026-12-09', 11, 36)  // the frontier is today, Wednesday 12-09
const WED_POST = et('2026-12-09', 17, 30) // after the close: the frontier is still today

describe('A the pack is as of the frontier', () => {
  it('A1 Saturday, a quiet name whose last row is Thursday, its pack as of Friday: proven', () => {
    const copy = { tailISO: '2026-12-10', through: dayEnd('2026-12-11'), seedAsof: '2026-12-11' }
    expect(deviceDayProven(copy, SAT)).toBe(true)
  })
  it('A2 the pack as of Thursday (one session old): not', () => {
    expect(deviceDayProven({ tailISO: '2026-12-09', through: dayEnd('2026-12-10'), seedAsof: '2026-12-10' }, SAT)).toBe(false)
  })
  it('A3 a stamp short of the as-of day\'s end (killed, or not the seed\'s): not', () => {
    expect(deviceDayProven({ tailISO: '2026-12-10', through: dayEnd('2026-12-11') - 1, seedAsof: '2026-12-11' }, SAT)).toBe(false)
    expect(deviceDayProven({ tailISO: '2026-12-10', through: null, seedAsof: '2026-12-11' }, SAT)).toBe(false)
  })
  it('A5 the evening, a copy stamped past the day\'s end by today\'s minutes but its pack as of yesterday: not (only the frontier\'s pack)', () => {
    const eve = et('2026-12-09', 19, 30)
    expect(deviceDayProven({ tailISO: '2026-12-08', through: eve / 1000 - 20, seedAsof: '2026-12-08' }, eve)).toBe(false)
    expect(deviceDayProven({ tailISO: '2026-12-08', through: eve / 1000 - 20, seedAsof: '2026-12-08', noDayRow: '2026-12-09' }, eve), 'CONTROL: with the word').toBe(true)
  })
  it('A4 in the session the pack of the previous session proves nothing (the frontier is today)', () => {
    expect(deviceDayProven({ tailISO: '2026-12-08', through: dayEnd('2026-12-08'), seedAsof: '2026-12-08' }, WED_RTH)).toBe(false)
    expect(deviceDayProven({ tailISO: '2026-12-08', through: WED_RTH / 1000 - 30, seedAsof: '2026-12-08' }, WED_RTH)).toBe(false)
  })
})

describe('B the server says it has no row today', () => {
  const through = (at) => Math.floor(at / 60000) * 60
  it('B1 mid-session, a fresh word: proven; after the close, a fresh word: proven', () => {
    expect(deviceDayProven({ tailISO: '2026-12-08', through: through(WED_RTH), seedAsof: '2026-12-08', noDayRow: '2026-12-09' }, WED_RTH)).toBe(true)
    expect(deviceDayProven({ tailISO: '2026-12-01', through: through(WED_POST), seedAsof: '2026-12-08', noDayRow: '2026-12-09' }, WED_POST)).toBe(true)
  })
  it(`B2 a word older than NO_DAY_ROW_FRESH_S (${NO_DAY_ROW_FRESH_S} s): not (the name may have printed since)`, () => {
    const t = through(WED_RTH)
    const copy = { tailISO: '2026-12-08', through: t, noDayRow: '2026-12-09' }
    expect(deviceDayProven(copy, (t + NO_DAY_ROW_FRESH_S) * 1000)).toBe(true)
    expect(deviceDayProven(copy, (t + NO_DAY_ROW_FRESH_S + 1) * 1000)).toBe(false)
  })
  it('B3 a word for another day: not', () => {
    expect(deviceDayProven({ tailISO: '2026-12-08', through: through(WED_RTH), noDayRow: '2026-12-08' }, WED_RTH)).toBe(false)
  })
  it('B4 the ONE bound: resample\'s is fresh.js\'s, and noDayRowFresh is it', () => {
    expect(RESAMPLE_BOUND).toBe(NO_DAY_ROW_FRESH_S)
    expect([noDayRowFresh(1000, (1000 + NO_DAY_ROW_FRESH_S) * 1000), noDayRowFresh(1000, (1001 + NO_DAY_ROW_FRESH_S) * 1000)]).toEqual([true, false])
    expect([noDayRowFresh(null, 1e12), noDayRowFresh(1000, undefined)]).toEqual([false, false])
  })
})

describe('R the refusals', () => {
  it('R1 a copy at (or past) the frontier is never vouched for here (its own rules decide)', () => {
    expect(deviceDayProven({ tailISO: '2026-12-11', through: dayEnd('2026-12-11'), seedAsof: '2026-12-11' }, SAT)).toBe(false)
    expect(deviceDayProven({ tailISO: '2026-12-09', through: Math.floor(WED_RTH / 1000), noDayRow: '2026-12-09' }, WED_RTH)).toBe(false)
  })
  it('R2 no word, no tail, no clock', () => {
    expect(deviceDayProven({ tailISO: '2026-12-10', through: dayEnd('2026-12-11') }, SAT)).toBe(false)
    expect(deviceDayProven({ tailISO: null, through: dayEnd('2026-12-11'), seedAsof: '2026-12-11' }, SAT)).toBe(false)
    expect(deviceDayProven({ tailISO: '2026-12-10', through: dayEnd('2026-12-11'), seedAsof: '2026-12-11' }, undefined)).toBe(false)
    expect(deviceDayProven(undefined, SAT)).toBe(false)
  })
})
