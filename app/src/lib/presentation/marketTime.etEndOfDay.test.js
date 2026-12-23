// "Ends today" is the market's day, not the phone's (ROUND-2 #4, Lane CTX). The table is shared with the server's
// bare-date expiry (tests/test_alert_expiry_et_day.py), so the two cannot drift apart.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { etDayKey, etEndOfDay } from './marketTime'
import { expiryFor, renewExpiry } from '../alertKinds'

const TABLE = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/lib/presentation/__fixtures__/etEndOfDay.json'), 'utf8'))

describe('etEndOfDay: 11:59:59 PM ET on the ET day, whatever zone the device is in', () => {
  it('the table has its DST and late-evening rows', () => {
    expect(TABLE.cases.length).toBeGreaterThanOrEqual(10)
  })
  for (const c of TABLE.cases) {
    it(c.why, () => {
      const now = new Date(c.now)
      expect(etDayKey(now)).toBe(c.day)
      expect(etEndOfDay(now).getTime()).toBe(Date.parse(c.end))
      // the alert sheet's choice is the same instant
      expect(Date.parse(expiryFor('today', now))).toBe(Date.parse(c.end))
    })
  }
  it('no instant, no end', () => {
    expect(etEndOfDay('nope')).toBeNull()
    expect(etEndOfDay(null)).toBeNull()
  })
})

describe('alert expiry choices are device-zone free', () => {
  it('a week and a month count from now', () => {
    const now = new Date('2026-12-22T15:00:00Z')
    expect(expiryFor('week', now)).toBe('2026-12-29T15:00:00.000Z')
    expect(expiryFor('month', now)).toBe('2027-01-22T15:00:00.000Z')
    expect(expiryFor('never', now)).toBeNull()
  })
  it('a renewal with under an hour of the ET day left ends at the NEXT ET day\'s end', () => {
    const day = { created_at: '2026-12-21T14:00:00Z', expires_at: '2026-12-22T04:59:59Z' }
    // 11:30 PM ET: 29 minutes left today, so tomorrow's end
    expect(renewExpiry(day, new Date('2026-12-23T04:30:00Z'))).toEqual({ choice: 'today', iso: '2026-12-24T04:59:59.000Z' })
    // 10 AM ET: today's end
    expect(renewExpiry(day, new Date('2026-12-22T15:00:00Z')).iso).toBe('2026-12-23T04:59:59.000Z')
    // the night before DST ends: the next day ends in EST
    expect(renewExpiry(day, new Date('2026-11-01T03:30:00Z')).iso).toBe('2026-11-02T04:59:59.000Z')
  })
})
