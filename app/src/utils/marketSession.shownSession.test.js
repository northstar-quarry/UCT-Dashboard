// The session the prices show: today from 4:00 New York on a trading day, otherwise the last one before it. The server's price rows
// turn at the same minute (api/services/massive.py, _detect_session).
import { describe, expect, it } from 'vitest'
import { shownSessionET } from './marketSession'

describe('shownSessionET', () => {
  it.each([
    ['2026-12-17T21:30:00Z', '2026-12-17', 'Thursday 16:30'],
    ['2026-12-18T04:59:00Z', '2026-12-17', 'Thursday 23:59'],
    ['2026-12-18T05:01:00Z', '2026-12-17', 'Friday 0:01, the prices are still Thursday’s'],
    ['2026-12-18T08:59:00Z', '2026-12-17', 'Friday 3:59'],
    ['2026-12-18T09:00:00Z', '2026-12-18', 'Friday 4:00, pre-market begins'],
    ['2026-12-19T17:00:00Z', '2026-12-18', 'Saturday'],
    ['2026-12-21T08:59:00Z', '2026-12-18', 'Monday 3:59'],
    ['2026-12-21T09:00:00Z', '2026-12-21', 'Monday 4:00'],
    ['2026-11-27T20:00:00Z', '2026-11-27', 'a half day after its close'],
    ['2027-01-01T15:00:00Z', '2026-12-31', 'New Year’s Day, a Friday without trading'],
    ['2027-01-04T08:59:00Z', '2026-12-31', 'the Monday after it, 3:59'],
    ['2027-01-18T17:00:00Z', '2027-01-15', 'a holiday on a Monday'],
    ['2026-07-01T07:59:00Z', '2026-06-30', 'summer time, 3:59'],
    ['2026-07-01T08:00:00Z', '2026-07-01', 'summer time, 4:00'],
  ])('%s is %s (%s)', (utc, day) => {
    expect(shownSessionET(Date.parse(utc))).toBe(day)
  })
})
