// @vitest-environment node
// fresh.deviceDayProven (2026-12-29): a D copy whose newest row is before the daily paint frontier (marketSession.
// expectedDailyTailForPaintET) is the server's whole daily now ONLY when the build named it for the frontier's own session
// (`dayOk`). From the next session's open the frontier is that day, and the word proves nothing.
import { describe, it, expect } from 'vitest'
import { deviceDayProven } from './fresh'

const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST
const dayEnd = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000 + 86400
const TUE = '2026-12-08', WED = '2026-12-09', THU = '2026-12-10'
const copy = { tailISO: TUE, through: dayEnd(WED), dayOk: WED }

describe('a named copy', () => {
  it('is whole from the evening its pack came out to 09:29 ET of the next session, and not at 09:30', () => {
    expect([et(WED, 23), et(THU, 4), et(THU, 9, 29)].map((t) => deviceDayProven(copy, t))).toEqual([true, true, true])
    expect(deviceDayProven(copy, et(THU, 9, 30) - 1000)).toBe(true)
    expect([et(THU, 9, 30), et(THU, 12), et(THU, 15, 59), et(THU, 16, 30), et(THU, 23)].map((t) => deviceDayProven(copy, t))).toEqual([false, false, false, false, false])
  })
  it("a weekend and a weekday holiday: the last session's word holds until the next open", () => {
    const fri = { tailISO: '2026-12-10', through: dayEnd('2026-12-11'), dayOk: '2026-12-11' }
    expect([et('2026-12-12', 13), et('2026-12-13', 20), et('2026-12-14', 9, 29), et('2026-12-14', 9, 31)].map((t) => deviceDayProven(fri, t))).toEqual([true, true, true, false])
    const eve = { tailISO: '2026-12-22', through: dayEnd('2026-12-24'), dayOk: '2026-12-24' }        // Christmas is a Friday
    expect([et('2026-12-25', 12), et('2026-12-28', 9, 30)].map((t) => deviceDayProven(eve, t))).toEqual([true, false])
  })
  it("asked for the moment of its own session's close (what a rule for the session after may ask): yes", () => {
    // The frontier is that day from its own 09:30 on, so the word would hold from there too; no copy can carry it so early (its
    // stamp must reach the end of that day, and the pack comes out in the evening). Before 09:30 the frontier is the day before.
    expect([et(WED, 16), et(WED, 16) - 1000, et(WED, 9, 30), et(WED, 9, 29)].map((t) => deviceDayProven(copy, t))).toEqual([true, true, true, false])
    expect(deviceDayProven({ ...copy, through: et(WED, 16) / 1000 }, et(WED, 16)), 'a stamp of that afternoon').toBe(false)
    const half = { tailISO: '2026-12-22', through: dayEnd('2026-12-24'), dayOk: '2026-12-24' }       // a half day: 13:00
    expect([et('2026-12-24', 13), et('2026-12-24', 13) - 1000, et('2026-12-24', 9, 29)].map((t) => deviceDayProven(half, t))).toEqual([true, true, false])
  })
  it('the word of another session, or none: no', () => {
    expect(deviceDayProven({ ...copy, dayOk: TUE, through: dayEnd(TUE), tailISO: '2026-12-07' }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ ...copy, dayOk: TUE }, et(THU, 7)), 'the stamp alone does not carry it').toBe(false)
    expect(deviceDayProven({ ...copy, dayOk: null }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ tailISO: TUE, through: dayEnd(WED) }, et(THU, 7))).toBe(false)
  })
  it('a copy at the frontier is not judged here, nor one with no whole-day stamp, no tail or no clock', () => {
    expect(deviceDayProven({ ...copy, tailISO: WED }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ ...copy, tailISO: THU }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ ...copy, through: dayEnd(WED) - 1 }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ ...copy, through: null }, et(THU, 7))).toBe(false)
    expect(deviceDayProven({ ...copy, tailISO: null }, et(THU, 7))).toBe(false)
    expect([undefined, NaN, null].map((t) => deviceDayProven(copy, t))).toEqual([false, false, false])
    expect(deviceDayProven(undefined, et(THU, 7))).toBe(false)
  })
})
