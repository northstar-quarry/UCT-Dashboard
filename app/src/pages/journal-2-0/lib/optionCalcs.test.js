import { describe, expect, it } from 'vitest'
import { computeDaysToExpiration, optionClosedToRow } from './optionCalcs'
import { tradeFigures } from './tradeLog'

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
  // ⚰️ A calendar was "expired" as soon as its near leg was, and the Journal offered to close it at zero while the far one still ran.
  it('goes on with the leg that still runs when the first is over, and is over with the last', () => {
    expect(days('2026-12-28T20:00:00Z', '2026-12-24', '2027-01-15')).toBe(18)
    expect(days('2026-12-28T20:00:00Z', '2026-12-24', '2026-12-28')).toBe(0)
    expect(days('2026-12-28T20:00:00Z', '2026-12-18', '2026-12-24')).toBe(-4)
  })
  it('is the nearest leg\'s, and nothing when a leg has no day', () => {
    expect(days('2026-12-28T20:00:00Z', '2027-03-19', '2027-01-15')).toBe(18)
    expect(computeDaysToExpiration([{ expiration: '' }])).toBeNull()
    expect(computeDaysToExpiration([])).toBeNull()
  })
})

describe('an ended option trade in the trade log', () => {
  const ENDED = {
    id: 'o1', underlying: 'NVDA', strategyType: 'long_call', direction: 'bullish', status: 'closed', entryDate: '2026-09-02T16:00:00+00:00',
    closedAt: '2026-09-09T16:00:00+00:00', netEntry: 600, netExit: 900, fees: 1.3, exitFees: 1.3, pnlDollar: 297.4, pnlPercent: 0.4957, rMultiple: 0.4957, result: 'Win',
    legs: [{ id: 'leg-1', legIndex: 0, side: 'buy', contractType: 'call', strike: 130, expiration: '2026-09-18', qty: 3, entryPrice: 2, exitPrice: 3 }],
  }
  const money = (s) => { const is = tradeFigures(optionClosedToRow(s)); return [is.pnlDollar, is.fees, is.pnlDollarNet] }

  // What is stored of an option trade is its result after fees. The log's "Before fees" said the same figure again until 2026-12-30.
  it('says what it made before its fees, what they were, and what was left', () => {
    expect(money(ENDED)).toEqual([300, 2.6, 297.4])
    expect(money({ ...ENDED, fees: 0, exitFees: 0 })).toEqual([297.4, null, 297.4])
  })
  // What the broker only listed as held carries the moment it was first seen there: since when it was held, nobody knows.
  it('one the broker only listed as held has no opening day and no days held, and can be deleted', () => {
    const said = (more) => { const r = optionClosedToRow({ ...ENDED, ...more }); return [r.entryEstimated, r.entryDate, r.holdDays, r.firstSeen] }
    expect(said({ entryEstimated: true })).toEqual([true, null, null, ENDED.entryDate])
    for (const more of [{}, { entryEstimated: false }]) expect(said(more)).toEqual([false, ENDED.entryDate, 7, ENDED.entryDate])
  })
  it('a result nobody knows stays unknown, before fees as after them', () => {
    expect(money({ ...ENDED, pnlDollar: null })).toEqual([null, 2.6, null])
  })
})
