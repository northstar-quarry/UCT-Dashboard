// Market dates and times (top-tier audit round 2 §1, Lane F): en-US, New York time, "ET", whatever the device says.
// DST boundaries, the ET day line, and the same answers for a phone in another zone.
import { afterEach, describe, it, expect } from 'vitest'
import {
  calendarDate, etDate, etDateTime, etDayKey, etDayLabel, etDaysAgo, etHour, etLongDate, etTime, toInstant,
} from './marketTime'

const TZ0 = process.env.TZ
afterEach(() => { if (TZ0 === undefined) delete process.env.TZ; else process.env.TZ = TZ0 })

describe('toInstant', () => {
  it('reads a Date, ms, seconds and ISO; refuses what is not an instant', () => {
    const ms = Date.parse('2026-12-22T14:32:00Z')
    expect(toInstant(ms).getTime()).toBe(ms)
    expect(toInstant(ms / 1000).getTime()).toBe(ms)
    expect(toInstant('2026-12-22T14:32:00Z').getTime()).toBe(ms)
    expect(toInstant(new Date(ms)).getTime()).toBe(ms)
    for (const bad of [null, undefined, '', '  ', 'nope', NaN, {}, new Date('x')]) expect(toInstant(bad)).toBeNull()
    expect(etTime('nope')).toBe('')
    expect(etDateTime(null, { absent: '—' })).toBe('—')
  })
})

describe('times are New York time, labelled ET (never EDT/EST)', () => {
  it('winter and summer', () => {
    expect(etTime('2026-12-22T14:32:00Z')).toBe('9:32 AM ET') // EST, UTC-5
    expect(etTime('2026-07-15T13:32:00Z')).toBe('9:32 AM ET') // EDT, UTC-4
    expect(etTime('2026-07-15T13:32:00Z', { zone: false })).toBe('9:32 AM')
  })
  it('spring forward (Mar 8 2026, 2:00 AM ET)', () => {
    expect(etTime('2026-03-08T06:59:00Z')).toBe('1:59 AM ET')
    expect(etTime('2026-03-08T07:00:00Z')).toBe('3:00 AM ET')
    expect(etHour('2026-03-08T07:00:00Z')).toBe(3)
  })
  it('fall back (Nov 1 2026): 1:30 AM happens twice, both read 1:30 AM ET', () => {
    expect(etTime('2026-11-01T05:30:00Z')).toBe('1:30 AM ET')
    expect(etTime('2026-11-01T06:30:00Z')).toBe('1:30 AM ET')
    expect(etTime('2026-11-01T07:30:00Z')).toBe('2:30 AM ET')
  })
  it('midnight and noon', () => {
    expect(etTime('2026-12-22T05:00:00Z')).toBe('12:00 AM ET')
    expect(etTime('2026-12-22T17:00:00Z')).toBe('12:00 PM ET')
    expect(etHour('2026-12-22T05:00:00Z')).toBe(0)
  })
})

describe('the ET calendar day', () => {
  it('a late-evening ET time is still that ET day (UTC already says tomorrow)', () => {
    expect(etDayKey('2026-07-01T03:59:00Z')).toBe('2026-06-30')
    expect(etDayKey('2026-07-01T04:00:00Z')).toBe('2026-07-01')
    expect(etDayKey('2026-01-01T04:59:00Z')).toBe('2025-12-31')
    expect(etDayKey('2026-01-01T05:00:00Z')).toBe('2026-01-01')
  })
  it('Today / Yesterday by the ET day, not the phone', () => {
    const now = '2026-12-23T03:00:00Z' // Dec 22, 10:00 PM ET (Dec 23 in UTC, Tokyo and Berlin)
    expect(etDayLabel('2026-12-23T02:30:00Z', now)).toBe('Today')
    expect(etDayLabel('2026-12-22T04:00:00Z', now)).toBe('Yesterday') // Dec 21, 11 PM ET
    expect(etDayLabel('2026-12-20T15:00:00Z', now)).toBe('Dec 20')
    expect(etDayLabel('2025-12-20T15:00:00Z', now)).toBe('Dec 20, 2025')
    expect(etDayLabel('bad', now)).toBe('')
  })
  it('day counts across the 23- and 25-hour DST days are whole days', () => {
    expect(etDaysAgo('2026-03-07T17:00:00Z', '2026-03-08T16:00:00Z')).toBe(1)
    expect(etDaysAgo('2026-10-31T16:00:00Z', '2026-11-01T17:00:00Z')).toBe(1)
    expect(etDaysAgo('2026-03-01T17:00:00Z', '2026-03-31T16:00:00Z')).toBe(30)
  })
})

describe('dates', () => {
  it('US form, the year only when it is not this ET year', () => {
    const now = new Date('2026-12-22T15:00:00Z')
    expect(etDate('2026-02-25T15:00:00Z', { now })).toBe('Feb 25')
    expect(etDate('2025-02-25T15:00:00Z', { now })).toBe('Feb 25, 2025')
    expect(etDate('2026-02-25T15:00:00Z', { now, year: 'always' })).toBe('Feb 25, 2026')
    expect(etDateTime('2026-02-25T19:32:00Z', { now })).toBe('Feb 25, 2:32 PM ET')
    expect(etLongDate('2026-12-22T15:00:00Z')).toBe('Tuesday, December 22')
  })
  it('New Year in ET, not UTC: 11 PM ET on Dec 31 is still last year', () => {
    const now = new Date('2027-01-01T04:30:00Z') // Dec 31 2026, 11:30 PM ET
    expect(etDate('2026-06-01T15:00:00Z', { now })).toBe('Jun 1')
  })
  it('a calendar date is never moved by a zone', () => {
    const now = new Date('2026-12-22T15:00:00Z')
    expect(calendarDate('2027-02-25', { now })).toBe('Feb 25, 2027')
    expect(calendarDate('2026-03-01', { now })).toBe('Mar 1')
    expect(calendarDate('2026-02-30', { now })).toBe('')
    expect(calendarDate('soon', { now, absent: '—' })).toBe('—')
  })
})

describe('⭐ a phone in another zone reads the same text', () => {
  const sample = () => [
    etTime('2026-12-22T14:32:00Z'), etTime('2026-03-08T07:00:00Z'), etDate('2026-12-23T02:30:00Z', { now: new Date('2026-12-23T03:00:00Z') }),
    etDateTime('2026-07-15T13:32:00Z', { now: new Date('2026-07-16T00:00:00Z') }),
    etDayLabel('2026-12-23T02:30:00Z', '2026-12-23T03:00:00Z'), etDayKey('2026-07-01T03:59:00Z'),
    calendarDate('2027-02-25', { now: new Date('2026-12-22T15:00:00Z') }), etHour('2026-12-22T05:00:00Z'),
    etLongDate('2026-12-23T02:30:00Z'),
  ]
  it('New York, Los Angeles, Berlin, Tokyo, Kolkata', () => {
    process.env.TZ = 'America/New_York'
    const ny = sample()
    expect(ny).toEqual(['9:32 AM ET', '3:00 AM ET', 'Dec 22', 'Jul 15, 9:32 AM ET', 'Today', '2026-06-30',
      'Feb 25, 2027', 0, 'Tuesday, December 22'])
    for (const tz of ['America/Los_Angeles', 'Europe/Berlin', 'Asia/Tokyo', 'Asia/Kolkata']) {
      process.env.TZ = tz
      // control: the device zone really did change (a local-time getter reads it), so the equality below means something
      expect(new Date('2026-12-23T02:30:00Z').getHours(), tz).not.toBe(21)
      expect(sample(), tz).toEqual(ny)
    }
  })
})
