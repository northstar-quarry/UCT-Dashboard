// app/src/components/chart/engine/__tests__/vendorHarness/captureClock.test.js
import { describe, it, expect } from 'vitest'
import { lastSessionOf, newestBarUnconfirmedAt } from './captureClock.js'

const cap = (bar, taken, more = {}) => ({
  newestBarIsForming: false, capturedAtUTC: taken, bars: { rows: [[Date.parse(bar) / 1000, 1, 1, 1, 1, 1]] },
  symbol: { pro_name: 'NYSE:RDDT', exchange: 'NYSE', session: '0930-1600' }, ...more,
})

describe('the last session of a period', () => {
  it('a day is itself; a week ends on its Friday or the session before a holiday; a month on its last session', () => {
    expect(lastSessionOf('2026-12-23', 'D')).toBe('2026-12-23')
    expect(lastSessionOf('2026-09-28', 'W')).toBe('2026-10-02')
    expect(lastSessionOf('2026-12-21', 'W')).toBe('2026-12-24')     // Friday is Christmas Day
    expect(lastSessionOf('2026-10-01', 'M')).toBe('2026-10-30')
    expect(lastSessionOf('2026-12-01', 'M')).toBe('2026-12-31')
  })
})

describe('was the newest bar still unconfirmed when the capture was taken?', () => {
  it('a daily bar: until 20:00 New York', () => {
    expect(newestBarUnconfirmedAt(cap('2026-12-23T14:30:00Z', '2026-12-24T00:59:41Z'), 'D')).toBe(true)
    expect(newestBarUnconfirmedAt(cap('2026-12-23T14:30:00Z', '2026-12-24T01:00:17Z'), 'D')).toBe(false)
  })
  it('a week begun on Monday is not confirmed on Monday night, and is after Friday\'s', () => {
    expect(newestBarUnconfirmedAt(cap('2026-09-28T13:30:00Z', '2026-09-29T01:13:16Z'), 'W')).toBe(true)
    expect(newestBarUnconfirmedAt(cap('2026-09-28T13:30:00Z', '2026-10-03T00:05:00Z'), 'W')).toBe(false)
  })
  it('says nothing of an intraday chart, a bar still open, or a symbol that trades round the clock', () => {
    const taken = '2026-12-23T22:00:00Z'
    expect(newestBarUnconfirmedAt(cap('2026-12-23T14:30:00Z', taken), '15')).toBe(false)
    expect(newestBarUnconfirmedAt(cap('2026-12-23T14:30:00Z', taken, { newestBarIsForming: true }), 'D')).toBe(false)
    expect(newestBarUnconfirmedAt(cap('2026-12-23T14:30:00Z', taken, { symbol: { pro_name: 'BINANCE:BTCUSDT', session: '24x7' } }), 'D')).toBe(false)
  })
})
