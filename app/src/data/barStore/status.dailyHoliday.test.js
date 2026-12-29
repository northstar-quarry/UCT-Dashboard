// app/src/data/barStore/status.dailyHoliday.test.js
//
// ⭐ (2026-12-28) A WEEKDAY HOLIDAY IS NO SESSION FOR THE DAILY PAINT. On Fri 2026-12-25, from 09:30 to 16:00 ET, the paint frontier
// (utils/marketSession expectedDailyTailForPaintET) was "today": it looked at the weekday only. Every daily copy ending on
// Thu 12-24, all there is, read "behind", and 38 daily charts of the PC sweep that day waited for the server to send the
// bars they already held. Asked here at the function, at the chart's verdict and at the store's status, which all read it.
//   H1 (red before) a full holiday, 11:00 ET: the frontier is the last session, and a copy ending there paints
//   H2 ...and a copy one session short of it is still refused
//   H3 a holiday before 09:30 and after 16:00: the same answer all day
//   H4 the day after a holiday: the last session until 09:30, today from then on
//   H5 an early close (13:00 ET): today from 09:30, as on any session (the server carries the developing bar), and still
//      today after 13:00; the CLOSED-session rule expects today only from 13:00
//   H6 a weekend: the last session, across a holiday Friday too
//   H7 CONTROL an ordinary session is unchanged at every edge
import { describe, expect, it } from 'vitest'
import { dailyCachePaintVerdict, dailyMissingSessionsForPaint, expectedDailyTailForPaintET, expectedLatestDailySessionET } from '../../utils/marketSession'
import { deriveStatus } from './status'
import { dateLabelToUnix, STATUS } from './types'

const at = (iso) => Date.parse(iso)
const paint = (iso) => expectedDailyTailForPaintET(at(iso))
const verdict = (tail, now) => dailyCachePaintVerdict(tail, now - 3600e3, { hasSeed: false }, now)
/** The store's word on a daily copy of the device that ends on `tail`, no server answer yet. */
const status = (tail, now) => deriveStatus({ sym: 'STWD', tf: 'D', bars: [{ t: dateLabelToUnix(tail), o: 1, h: 1, l: 1, c: 1, v: 1 }],
  developing: null, restSeen: false, deviceRows: true, deviceThrough: Math.floor(now / 1000) - 60 }, { nowMs: now })

const HOLIDAYS = [
  ["New Year's Day, Fri 2027-01-01", '2027-01-01T16:00:00Z', '2026-12-31', '2026-12-30'],
  ['Christmas Day, Fri 2026-12-25', '2026-12-25T16:00:00Z', '2026-12-24', '2026-12-23'],
  ['Labor Day, Mon 2026-09-07 (summer time)', '2026-09-07T15:00:00Z', '2026-09-04', '2026-09-03'],
]

describe('the daily paint frontier on days that are not ordinary sessions', () => {
  it.each(HOLIDAYS)('H1 %s, 11:00 ET: a copy ending on the last session is whole, and paints', (_day, iso, last) => {
    const now = at(iso)
    expect(paint(iso)).toBe(last)
    expect(dailyMissingSessionsForPaint(last, 8, now)).toEqual([])
    expect(verdict(last, now)).toBe('ok')
    expect(status(last, now)).toBe(STATUS.CONTEXT)
  })

  it.each(HOLIDAYS)('H2 %s, 11:00 ET: a copy one session short is still refused', (_day, iso, last, before) => {
    const now = at(iso)
    expect(dailyMissingSessionsForPaint(before, 8, now)).toEqual([last])
    expect(verdict(before, now)).toBe('no-local-today')
    expect(status(before, now)).toBe(STATUS.PROVISIONAL)
  })

  it('H3 New Year\'s Day at 08:00, 09:30, 12:59, 15:59, 16:00 and 20:00 ET: one answer all day', () => {
    for (const t of ['13:00', '14:30', '17:59', '20:59', '21:00']) expect(paint(`2027-01-01T${t}:00Z`), t).toBe('2026-12-31')
    expect(paint('2027-01-02T01:00:00Z'), '20:00 ET').toBe('2026-12-31')
  })

  it('H4 the session after a holiday: the last session until 09:30, today from then on', () => {
    // Mon 2027-01-04 follows Fri 2027-01-01 and a weekend; Tue 2026-09-08 follows Labor Day
    expect(paint('2027-01-04T14:29:00Z'), 'Mon 09:29 ET').toBe('2026-12-31')
    expect(paint('2027-01-04T14:30:00Z'), 'Mon 09:30 ET').toBe('2027-01-04')
    expect(paint('2027-01-04T21:30:00Z'), 'Mon 16:30 ET').toBe('2027-01-04')
    expect(paint('2026-09-08T13:29:00Z'), 'Tue 09:29 ET').toBe('2026-09-04')
    expect(paint('2026-09-08T13:30:00Z'), 'Tue 09:30 ET').toBe('2026-09-08')
  })

  it('H5 an early close, Thu 2026-12-24 (13:00 ET)', () => {
    const closed = (iso) => expectedLatestDailySessionET(at(iso))
    expect(paint('2026-12-24T14:29:00Z'), '09:29 ET').toBe('2026-12-23')
    expect([paint('2026-12-24T14:30:00Z'), paint('2026-12-24T17:59:00Z')], '09:30 and 12:59 ET').toEqual(['2026-12-24', '2026-12-24'])
    expect([paint('2026-12-24T18:00:00Z'), paint('2026-12-24T20:00:00Z')], '13:00 and 15:00 ET').toEqual(['2026-12-24', '2026-12-24'])
    expect(closed('2026-12-24T17:59:00Z'), 'the closed-session rule, 12:59 ET').toBe('2026-12-23')
    expect(closed('2026-12-24T18:00:00Z'), 'the closed-session rule, 13:00 ET').toBe('2026-12-24')
  })

  it('H6 a weekend, an ordinary one and one after a holiday Friday', () => {
    expect(paint('2026-12-19T16:00:00Z'), 'Sat 11:00 ET').toBe('2026-12-18')
    expect(paint('2026-12-20T16:00:00Z'), 'Sun 11:00 ET').toBe('2026-12-18')
    expect(paint('2027-01-02T16:00:00Z'), 'Sat after New Year\'s Day').toBe('2026-12-31')
    expect(paint('2027-01-03T16:00:00Z'), 'Sun after New Year\'s Day').toBe('2026-12-31')
  })

  it('H7 CONTROL an ordinary session, Tue 2026-12-29: yesterday until 09:30, today from then on', () => {
    expect(paint('2026-12-29T14:29:00Z'), '09:29 ET').toBe('2026-12-28')
    for (const t of ['14:30', '16:00', '20:59', '21:00', '23:59']) expect(paint(`2026-12-29T${t}:00Z`), t).toBe('2026-12-29')
    expect(status('2026-12-28', at('2026-12-29T16:00:00Z')), 'a copy without today, in the session').toBe(STATUS.PROVISIONAL)
    expect(status('2026-12-29', at('2026-12-29T16:00:00Z'))).toBe(STATUS.CONTEXT)
  })
})
