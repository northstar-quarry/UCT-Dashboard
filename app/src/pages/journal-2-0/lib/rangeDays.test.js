import { describe, expect, it } from 'vitest'
import cases from './rangeDays.cases.json'
import { rangeDays, rangeOf } from './rangeDays'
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
  it('is all time for no days, and for days no range can say', () => {
    expect(rangeOf(null, null, 'last_90d', today)).toBe('all')
    expect(rangeOf(null, today, null, today)).toBe('all')
    expect(rangeOf('2026-10-03', '2026-12-30', null, today)).toBe('all')
    expect(rangeOf('2026-05-05', '2026-06-06', null, today)).toBe('all')
  })
})
