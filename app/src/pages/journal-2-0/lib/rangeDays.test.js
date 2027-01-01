import { describe, expect, it } from 'vitest'
import cases from './rangeDays.cases.json'
import { PAGE_RANGES, ownDays, ownRange, ownWords, rangeDays, rangeOf } from './rangeDays'
import { RANGE_KEYS } from '../board/widgetRegistry'

const DAYS = Object.keys(cases)

describe('the days of a range', () => {
  it.each(DAYS)('are the ones the server counts, on %s', (today) => {
    for (const [range, from] of Object.entries(cases[today])) expect(rangeDays(range, today), range).toEqual(from && [from, today])
  })
  it('are known for every range a board offers, but the counts of trades', () => {
    expect(RANGE_KEYS.filter(k => !/^last_\d+_trades$/.test(k)).sort()).toEqual(Object.keys(cases[DAYS[0]]).sort())
    expect(rangeDays('last_20_trades', '2026-12-31')).toBeNull()
    expect(rangeDays(undefined, '2026-12-31')).toBeNull()
  })
  it('are New York\'s: late in the evening there it is still that day, wherever the member is', () => {
    expect(rangeDays('today')).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), expect.any(String)])
  })
})

describe('the range two days say', () => {
  const today = '2026-12-31'
  it('is the one with the same days, and the way back is the same range', () => {
    for (const range of ['today', 'this_week', 'last_7d', 'this_month', 'last_30d', 'last_90d', 'this_quarter', 'ytd', 'all']) {
      expect(rangeOf(...(rangeDays(range, today) || [null, null]), null, today), range).toBe(range)
    }
  })
  it('stays the chosen one when two say the same', () => {
    expect(rangeOf('2027-03-01', '2027-03-01', null, '2027-03-01')).toBe('today')
    expect(rangeOf('2027-03-01', '2027-03-01', 'this_month', '2027-03-01')).toBe('this_month')
    expect(rangeOf('2027-03-01', '2027-03-01', 'last_90d', '2027-03-01')).toBe('today')
  })
  it('an open end is today', () => {
    expect(rangeOf('2026-10-03', null, null, today)).toBe('last_90d')
    expect(rangeOf('2026-10-03', '2027-06-01', null, today)).toBe('last_90d')
  })
  it('is all time for no days', () => {
    expect(rangeOf(null, null, 'last_90d', today)).toBe('all')
    expect(rangeOf(null, today, null, today)).toBe('all')
  })
  // A page has only the two days in its address. In January "Year to date" came to the boards as "This month", and was no longer the year in
  // February. Of two ranges with the same days the page itself shows the first, and that is what the boards are on then.
  it('the name of a range chosen on a page is the one that page shows, whatever day it is', () => {
    const other = []
    for (let day = '2026-12-25'; day < '2027-04-20'; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
      for (const key of PAGE_RANGES) { const got = rangeOf(...rangeDays(key, day), 'last_20_trades', day); if (got !== key) other.push(`${day}: ${key} as ${got}`) }
    }
    expect(other).toEqual(['2027-01-01: ytd as today', '2027-01-07: ytd as last_7d', '2027-01-30: ytd as last_30d', '2027-03-31: ytd as last_90d'])
  })
  // Until 2026-12-31 they were all time: "View 12 trades" of a March page opened every trade there is.
  it('is the two days themselves where none with a name says them', () => {
    expect(rangeOf('2026-10-03', '2026-12-30', null, today)).toBe('2026-10-03..2026-12-30')
    expect(rangeOf('2026-05-05', '2026-06-06', 'ytd', today)).toBe('2026-05-05..2026-06-06')
    expect(rangeOf('2026-05-05', null, null, today)).toBe('2026-05-05..')
    expect(rangeOf(null, '2026-06-06', null, today)).toBe('..2026-06-06')
  })
  it('own days that are chosen stay chosen, also on a day when one with a name says the same', () => {
    expect(rangeOf('2026-10-03', '2026-12-31', '2026-10-03..2026-12-31', today)).toBe('2026-10-03..2026-12-31')
    expect(rangeOf('2026-10-03', '2026-12-31', '2026-05-05..2026-06-06', today)).toBe('last_90d')
  })
})

describe('two days of the member\'s own', () => {
  it('are a range, with either end open', () => {
    expect(ownDays('2026-03-01..2026-03-31')).toEqual(['2026-03-01', '2026-03-31'])
    expect(ownDays('2026-03-01..')).toEqual(['2026-03-01', null])
    expect(ownDays('..2026-03-31')).toEqual([null, '2026-03-31'])
    expect(ownDays('2026-03-31..2026-03-31')).toEqual(['2026-03-31', '2026-03-31'])
    expect(rangeDays('2026-03-01..2026-03-31', '2026-12-31'), 'whatever day it is').toEqual(['2026-03-01', '2026-03-31'])
  })
  it('nothing else is one: half a day, a day there is not, the first after the last, a name', () => {
    for (const no of ['..', '', undefined, null, 7, 'ytd', '2026-03-01', '2026-03-01..2026-03', '0202-03-01..', '2026-02-30..', '2026-13-01..', '2026-03-31..2026-03-01', ' 2026-03-01..', '2026-03-01..2026-03-31..']) expect(ownDays(no), String(no)).toBeNull()
    expect(ownDays('2028-02-29..'), 'a leap day is one').toEqual(['2028-02-29', null])
  })
  it('come from two fields, or do not', () => {
    expect([ownRange('2026-03-01', '2026-03-31'), ownRange('2026-03-01', ''), ownRange(null, '2026-03-31')]).toEqual(['2026-03-01..2026-03-31', '2026-03-01..', '..2026-03-31'])
    expect([ownRange('', ''), ownRange('0002-03-01', ''), ownRange('2026-03-31', '2026-03-01')]).toEqual([null, null, null])
  })
  it('are said in words, with the year where it is not this one, and once', () => {
    const say = range => ownWords(range, '2026-12-31')
    expect(say('2026-03-01..2026-03-31')).toBe('Mar 1 to Mar 31')
    expect(say('2025-03-01..2025-03-31')).toBe('Mar 1 to Mar 31, 2025')
    expect(say('2025-12-15..2026-01-15')).toBe('Dec 15, 2025 to Jan 15')
    expect(say('2024-12-15..2025-01-15')).toBe('Dec 15, 2024 to Jan 15, 2025')
    expect(say('2026-03-02..2026-03-02')).toBe('Mar 2')
    expect([say('2026-03-01..'), say('..2025-03-31')]).toEqual(['From Mar 1', 'Until Mar 31, 2025'])
  })
})
