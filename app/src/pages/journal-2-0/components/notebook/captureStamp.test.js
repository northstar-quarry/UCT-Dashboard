import { describe, it, expect } from 'vitest'
import { etDate, etDateTime, etShort, isoDayText, pageStamp } from './captureStamp'

const NOW = new Date('2026-12-28T15:00:00Z')

describe('the dates on a kept card, in New York time', () => {
  it('the small date has no year while it is this one\'s', () => {
    expect(etShort('2026-09-30T14:42:00Z', NOW)).toBe('Sep 30, 10:42 AM')
    expect(etShort('2025-09-30T14:42:00Z', NOW)).toBe('Sep 30, 2025, 10:42 AM')
  })
  it('the year is New York\'s too: the first hours of a new year in London are still the old one', () => {
    expect(etShort('2026-12-31T20:00:00Z', new Date('2027-01-01T02:00:00Z'))).toBe('Dec 31, 3:00 PM')
    expect(etShort('2026-12-31T20:00:00Z', new Date('2027-01-01T12:00:00Z'))).toBe('Dec 31, 2026, 3:00 PM')
  })
  it('the full one says its zone', () => {
    expect(etDateTime('2026-09-30T14:42:00Z')).toBe('Sep 30, 2026, 10:42 AM ET')
    expect(etDate('2026-10-01T01:00:00Z')).toBe('Sep 30, 2026') // 9 PM the evening before
  })
  it('a stamp a page wrote for itself is said the same way', () => {
    expect(pageStamp('2026-09-30 03:00 ET (nightly build)', NOW)).toBe('Sep 30, 3:00 AM')
    expect(pageStamp('2026-09-30 15:05', NOW)).toBe('Sep 30, 3:05 PM')
    expect(pageStamp('2026-09-30 00:10', NOW)).toBe('Sep 30, 12:10 AM')
    expect(pageStamp('2025-09-30', NOW)).toBe('Sep 30, 2025')
    expect(pageStamp('Week 39', NOW)).toBe('Week 39')
  })
  it('a calendar day is never moved by a zone', () => { expect(isoDayText('2026-10-01')).toBe('Oct 1, 2026') })
  it('what cannot be read is no date', () => {
    for (const f of [etShort, etDateTime, etDate, isoDayText, pageStamp]) { expect(f(null)).toBeNull(); expect(f('')).toBeNull() }
    expect(etShort('yesterday')).toBeNull()
  })
})
