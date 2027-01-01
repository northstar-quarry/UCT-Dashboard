// Where "Today" starts: a stock that has not traded yet, and a broker's prior mark that is not the one of the session before.
import { describe, expect, it } from 'vitest'
import { mergeLiveQuote } from '../liveQuoteMerge.js'
import { brokerLiveSummary, closeBeforeFor, dayPctFor, extendedSessionSplit, sessionOf, todayReferenceFor, vintageLabel } from './calculations.js'

const CLOSED_FRIDAY = Date.UTC(2026, 11, 18, 21) / 1000          // Friday 2026-12-18, 16:00 New York
const FRIDAY = '2026-12-18', MONDAY = '2026-12-21'
/** What /api/live-prices sends for a stock without a trade: the row of the last session. */
const quiet = (o) => ({ price: 102, day_close: 102, prev_close: 95, change_pct: 7.3684, ext_session: null, market_closed: true, session_close_at: CLOSED_FRIDAY, ...o })
const held = (o) => ({ symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-12-01', source: 'broker', ...o })
const today = (p, row, day, prefer) => 10 * ((prefer ? p.brokerPrice : row.price) - todayReferenceFor(p, row, day, prefer))

describe('a stock without a trade yet', () => {
  it('has made nothing on Monday before its first trade, whenever it was bought', () => {
    for (const p of [held(), held({ entryDate: FRIDAY, entryPrice: 100 }), held({ entryDate: '2026-12-19', entryPrice: 100 })]) {
      expect(today(p, quiet(), MONDAY)).toBe(0)
    }
    expect(dayPctFor(quiet(), MONDAY)).toBe(0)
  })
  it('keeps Friday’s move for as long as Friday is shown', () => {
    expect(today(held(), quiet(), FRIDAY)).toBe(70)
    expect(today(held({ entryDate: FRIDAY, entryPrice: 100 }), quiet(), FRIDAY)).toBe(20)
    expect(dayPctFor(quiet(), FRIDAY)).toBe(7.3684)
  })
  it('its first trade, over the stream and before the server’s row knows of it, counts from the last close: dollars and percent', () => {
    const row = mergeLiveQuote(quiet(), { price: 103.02, updated_at: Date.UTC(2026, 11, 21, 10) / 1000 })
    expect(today(held(), row, MONDAY)).toBeCloseTo(10.2, 6)
    expect(dayPctFor(row, MONDAY)).toBeCloseTo(1, 6)
  })
  it('a row with a trade, or one that does not say which close it is, is read as it always was', () => {
    expect(today(held(), { price: 104, prev_close: 102, change_pct: 1.96 }, MONDAY)).toBe(20)
    expect(dayPctFor({ price: 104, change_pct: 1.96 }, MONDAY)).toBe(1.96)
    expect(today(held(), quiet({ session_close_at: null }), MONDAY)).toBe(70)
    expect(today(held(), quiet(), undefined)).toBe(70)
  })
  it('adds nothing to the account’s morning, and nothing to its evening', () => {
    const account = { balanceSource: 'broker', brokerCash: 1000 }
    const book = [held(), held({ symbol: 'BBB' })]
    const prices = { AAA: quiet(), BBB: { price: 104, prev_close: 102, day_close: 104, ext_session: 'post_market', ext_price: 105 } }
    expect(brokerLiveSummary(account, book, [], prices, MONDAY).today).toBe(20)
    expect(extendedSessionSplit(book, prices, { todayIso: MONDAY })).toMatchObject({ regularDollar: 20, extDollar: 10 })
  })
})

describe('the broker’s prior mark', () => {
  const marked = (o) => held({ brokerPrice: 102.01, brokerPricePrev: 95.01, brokerPrevSession: '2026-12-17', ...o })
  const feed = { price: 102, prev_close: 95 }
  it('is where the day starts when it is the session before', () => {
    expect(closeBeforeFor(marked(), feed, FRIDAY, true)).toBe(95.01)
    expect(closeBeforeFor(marked({ brokerPrevSession: null }), feed, FRIDAY, true)).toBe(95.01)
    expect(closeBeforeFor(marked(), feed, FRIDAY, false)).toBe(95)
  })
  it('is left out when the session shown itself has become the prior one: read on New Year’s Day', () => {
    const p = marked({ brokerPricePrev: 102.01, brokerPriceSession: '2027-01-01', brokerPrevSession: '2026-12-31' })
    expect(today(p, feed, '2026-12-31', true)).toBeCloseTo(70.1, 6)
  })
  it('is left out when a night was missed: its move would be two days’', () => {
    expect(closeBeforeFor(marked({ brokerPricePrev: 90, brokerPrevSession: '2026-12-16' }), feed, FRIDAY, true)).toBe(95)
  })
  it('filed under a holiday it is the session before the holiday', () => {
    expect(closeBeforeFor(marked({ brokerPrevSession: '2026-12-25' }), feed, '2026-12-28', true)).toBe(95.01)
  })
})

it('a day without trading is named and counted as the last one before it', () => {
  expect(['2026-12-20', '2027-01-01', '2027-01-03', '2026-12-31', undefined].map(sessionOf)).toEqual(['2026-12-18', '2026-12-31', '2026-12-31', '2026-12-31', undefined])
  const all = { basis: 'broker', session: '2027-01-01', components: { live: 0, broker: 2, cost: 0 } }
  expect(vintageLabel(all)).toBe('As of Thu Dec 31 close')
  expect(vintageLabel({ ...all, basis: 'mixed', components: { live: 1, broker: 1, cost: 0 } })).toBe('1 of 2 at your broker\'s Thu Dec 31 close')
})
