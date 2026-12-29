import { describe, expect, it } from 'vitest'
import { computeDaysToExpiration } from './optionCalcs'

const days = (now, ...expirations) => computeDaysToExpiration(expirations.map((expiration) => ({ expiration })), new Date(now))

describe('days to expiration', () => {
  // ⚰️ Counted in hours from midnight UTC, an option was "expired, -1 day" from 7 AM New York on its last day, and the Journal
  // offered to close it at zero while it was trading.
  it('is 0 through the whole last day in New York, the open and the close included', () => {
    for (const now of ['2026-12-28T05:01:00Z', '2026-12-28T12:01:00Z', '2026-12-28T14:30:00Z', '2026-12-28T21:00:00Z', '2026-12-29T04:59:00Z']) expect(days(now, '2026-12-28'), now).toBe(0)
  })
  it('is -1 from the next New York day, and counts whole days before', () => {
    expect(days('2026-12-29T05:01:00Z', '2026-12-28')).toBe(-1)
    expect(days('2026-12-28T20:00:00Z', '2027-01-15')).toBe(18)
    expect(days('2027-03-12T20:00:00Z', '2027-03-19')).toBe(7)        // over the clock change
  })
  it('is the nearest leg\'s, and nothing when a leg has no day', () => {
    expect(days('2026-12-28T20:00:00Z', '2027-03-19', '2027-01-15')).toBe(18)
    expect(computeDaysToExpiration([{ expiration: '' }])).toBeNull()
    expect(computeDaysToExpiration([])).toBeNull()
  })
})
