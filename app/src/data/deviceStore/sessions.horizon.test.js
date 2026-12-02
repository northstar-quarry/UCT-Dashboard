// app/src/data/deviceStore/sessions.horizon.test.js — the device store's session walk at the calendar's horizon.
//
// WHY. The device store answers "which session came before this one?" from the app's one calendar
// (sessions.js -> utils/marketSession.isHolidayISO -> lib/marketClock/market_calendar.json). That
// answer decides whether a seed generation is the previous session's (live.js) and whether a W / M
// tail's daily rows are contiguous (resample.js). The calendar ends at its `horizon`: past it a full
// holiday is NOT known and counts as a session. That is safe only because every reader then finds a
// session with no rows and refuses (the network answers); it is never a wrong bar. These rails pin
// both halves, off the dataset itself, so the year moves with a calendar refresh:
//   H1  inside the horizon year a full holiday is skipped (the calendar reaches the walk);
//   H2  CONTROL: the first full holiday after the horizon is treated as a session (the degradation
//       is the documented one, not a guess at holidays), and coverage ends on the horizon year.
// The runway itself (how many months of calendar are left) is railed in tests/test_session_calendar.py.

import { describe, it, expect } from 'vitest'
import calendar from '../../lib/marketClock/market_calendar.json'
import { COVERED_YEARS, NYSE_CALENDAR_BY_YEAR, hasCoverage } from '../../lib/marketClock/nyseCalendar'
import { sessionISO, prevSessionISO, nextSessionISO } from './sessions'

const HORIZON = String(calendar.horizon)
const YEAR = Number(HORIZON.slice(0, 4))
const weekday = (iso) => { const d = new Date(`${iso}T12:00:00Z`).getUTCDay(); return d !== 0 && d !== 6 }
const plus = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

describe('device session walk at the calendar horizon', () => {
  it('H1: a full holiday in the horizon year is skipped by the walk', () => {
    expect(HORIZON).toMatch(/^\d{4}-12-31$/)
    expect(COVERED_YEARS[COVERED_YEARS.length - 1]).toBe(YEAR)
    const holidays = NYSE_CALENDAR_BY_YEAR[YEAR].holidays.map((h) => h.date).filter(weekday)
    expect(holidays.length).toBeGreaterThanOrEqual(8)          // a populated year, not an empty table
    for (const day of holidays) {
      expect(sessionISO(day)).toBe(false)
      const after = nextSessionISO(day)
      const before = prevSessionISO(day)
      expect(after > day && before < day).toBe(true)
      expect(prevSessionISO(after)).toBe(before)               // the walk steps over the holiday, both ways
      expect(nextSessionISO(before)).toBe(after)
    }
  })

  it('H2 CONTROL: past the horizon a holiday is not known and counts as a session', () => {
    expect(hasCoverage(YEAR)).toBe(true)
    expect(hasCoverage(YEAR + 1)).toBe(false)
    // New Year's Day of the first uncovered year, moved to the Monday when it falls on a Sunday
    // (the exchange's rule); a Saturday New Year is not observed, so skip that year's check.
    let day = `${YEAR + 1}-01-01`
    const wd = new Date(`${day}T12:00:00Z`).getUTCDay()
    if (wd === 0) day = plus(day, 1)
    if (wd !== 6) {
      expect(sessionISO(day)).toBe(true)
      expect(prevSessionISO(nextSessionISO(day))).toBe(day)    // the walk names it: its readers find no rows and refuse
    }
  })
})
