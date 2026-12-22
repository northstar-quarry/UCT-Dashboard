// WHAT A DRAFT CAN STILL BECOME (2026-12-22): chart/dateText `draftYears`, read only by the date warm's `ahead`
// (chart/dateWarm.js: which windows' pieces the edge is asked to hold while the date is typed).
import { describe, it, expect } from 'vitest'
import { draftYears, maskMDY, parseDate } from './dateText'

const SPAN = { from: 2003, to: 2026 }
const years = (a, b) => { const out = []; for (let y = b; y >= a; y -= 1) out.push(y); return out }
const ALL = years(2003, 2026)

describe('draftYears: what is whole of the draft so far, and the years it can still name', () => {
  it('the month and the day whole, no year typed yet: every year of the span, the newest first', () => {
    for (const t of ['3/14/', '03/14/', '3/14', '03/14', '3-14-', '3.14.']) expect(draftYears(t, SPAN), t).toEqual({ month: 3, day: 14, years: ALL })
    expect(draftYears('3/4', SPAN), 'a day 4-9 is whole: no digit can follow it').toEqual({ month: 3, day: 4, years: ALL })
    expect(draftYears('12/3/', SPAN), 'a "/" ends the day').toEqual({ month: 12, day: 3, years: ALL })
  })
  it('each digit of the year narrows them: 2, 20, 200, 201, 202', () => {
    expect(draftYears('3/14/2', SPAN).years).toEqual(ALL)
    expect(draftYears('3/14/20', SPAN).years).toEqual(ALL)
    expect(draftYears('3/14/200', SPAN).years).toEqual(years(2003, 2009))
    expect(draftYears('3/14/201', SPAN).years).toEqual(years(2010, 2019))
    expect(draftYears('3/14/202', SPAN).years).toEqual(years(2020, 2026))
  })
  it('the month whole, the day not: a day a further digit can change is no day yet', () => {
    for (const t of ['3', '03', '3/', '03/', '12', '3/1', '3/2', '3/3', '12/3', '3/0']) {
      expect(draftYears(t, SPAN), t).toEqual({ month: t.startsWith('12') ? 12 : 3, day: null, years: ALL })
    }
  })
  it('not even the month: "0" and "1" may still become 01-09, 1 or 10-12', () => {
    expect(draftYears('0', SPAN)).toEqual({ month: null, day: null, years: ALL })
    expect(draftYears('1', SPAN)).toEqual({ month: null, day: null, years: ALL })
    expect(draftYears('1/', SPAN), 'a "/" ends the month').toEqual({ month: 1, day: null, years: ALL })
    expect(draftYears('10', SPAN)).toEqual({ month: 10, day: null, years: ALL })
  })
  it('null: a whole year, a year outside the span, a month or day that is none, no date at all', () => {
    expect(draftYears('', SPAN)).toBeNull()
    expect(draftYears(null, SPAN)).toBeNull()
    expect(draftYears('abc', SPAN)).toBeNull()
    expect(draftYears('3/14/2006', SPAN), 'a whole year is parseDate\'s, not a draft').toBeNull()
    expect(draftYears('3/14/19', SPAN), 'no year from 2003 on begins with 19').toBeNull()
    expect(draftYears('3/14/06', SPAN), 'a 2-digit year is Enter\'s reading only (#5461): never warmed').toBeNull()
    for (const t of ['13', '00', '13/14/', '0/14/', '3/32', '3/32/', '3/00', '3/0/', '3/14/2/']) expect(draftYears(t, SPAN), t).toBeNull()
    expect(draftYears('3/14/', {}), 'no span, no years').toBeNull()
  })
  it('what the box really shows while "03142006" and "1232019" are typed (the mask)', () => {
    const typed = (digits) => {
      const seen = []
      let raw = ''
      for (const ch of digits) { raw += ch; const t = maskMDY(raw); const p = draftYears(t, SPAN); seen.push([t, p ? p.month : '-', p ? p.day : '-', p ? p.years.length : 0, parseDate(t, { whole: true }) != null]) }
      return seen
    }
    expect(typed('03142006')).toEqual([
      ['0', null, null, 24, false], ['03', 3, null, 24, false], ['03/1', 3, null, 24, false],
      ['03/14', 3, 14, 24, false], ['03/14/2', 3, 14, 24, false], ['03/14/20', 3, 14, 24, false], ['03/14/200', 3, 14, 7, false],
      ['03/14/2006', '-', '-', 0, true],
    ])
    expect(typed('1232019')).toEqual([
      ['1', null, null, 24, false], ['12', 12, null, 24, false], ['12/3', 12, null, 24, false],
      ['12/3/2', 12, 3, 24, false], ['12/3/20', 12, 3, 24, false], ['12/3/201', 12, 3, 10, false],
      ['12/3/2019', '-', '-', 0, true],
    ])
  })
  it('every date it names is one the whole draft can parse to (the same month and day, parseDate\'s rule)', () => {
    const p = draftYears('2/30/20', SPAN)
    expect(p).toMatchObject({ month: 2, day: 30 })
    for (const y of p.years) expect(parseDate(`2/30/${y}`, { whole: true })).toBe(Date.UTC(y, 1, 30))
  })
})
