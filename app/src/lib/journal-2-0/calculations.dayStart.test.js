// Where "Today" starts: a stock that has not traded yet, and a broker's prior mark that is not the one of the session before.
import { describe, expect, it } from 'vitest'
import { standAt } from '../../testing/clock'
import { mergeLiveQuote } from '../liveQuoteMerge.js'
import { brokerLiveSummary, closeBeforeFor, currentPriceFor, dayPctAt, dayPctFor, extendedSessionSplit, knownCloseBefore, marksAreOf, openedTodayFill, priceNow, sessionOf, todayReferenceFor, vintageLabel } from './calculations.js'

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
    expect(extendedSessionSplit(book, prices, { todayIso: MONDAY })).toMatchObject({ regularDollar: 20, extDollar: 10 })
    expect(brokerLiveSummary(account, book, [], prices, MONDAY).today).toBe(30)          // both parts
  })
})

describe('bought in the evening, or at night', () => {
  const at = (entryDate) => today(held({ entryDate, entryPrice: 100 }), { price: 102, prev_close: 95 }, FRIDAY)
  it('on Thursday after hours: Friday counts from Thursday’s close, also after 19:00, when London is a day ahead', () => {
    expect(at('2026-12-17T23:30:00+00:00')).toBe(70)                // Thursday 18:30 in New York
    expect(at('2026-12-18T00:30:00+00:00')).toBe(70)                // Thursday 19:30
  })
  it('from 20:00 on a stock trades for the next day; and a day without a time is that day', () => {
    expect(['2026-12-18T01:30:00+00:00', '2026-12-18T15:00:00+00:00', '2026-12-18T00:00:00+00:00', '2026-12-18'].map(at)).toEqual([20, 20, 20, 20])
  })
  it('a coin’s day is London’s', () => {
    expect(openedTodayFill({ entryDate: '2026-12-18T00:30:00+00:00' }, FRIDAY, true)).toBe(true)
    expect(openedTodayFill({ entryDate: '2026-12-17T23:30:00+00:00' }, FRIDAY, true)).toBe(false)
  })
})

describe('accounts and holdings are two answers', () => {
  const sale = { symbol: 'AAA', side: 'Long', shares: 5, from: null, fromAt: null, fromDay: null, to: 104, at: Date.UTC(2026, 11, 21, 16) / 1000, day: MONDAY }
  const account = { balanceSource: 'broker', brokerCash: 1000, closedInSession: [sale] }
  // ten held since December 1, the close before at 102, five sold at 104
  const before = held(), after = held({ shares: 5, openedInSession: [] })
  it('a sale counts once: until the holding knows of it, its row has the whole day', () => {
    const row = { price: 104, prev_close: 102 }, made = (...book) => brokerLiveSummary(account, book, [], { AAA: row }, MONDAY).today
    expect([made(before), made(after), made(), made(held({ source: 'manual' }))]).toEqual([20, 20, 10, 10])
  })
  it('in the evening too', () => {
    const row = { price: 105, prev_close: 102, day_close: 104, ext_price: 105, ext_session: 'post_market' }
    const split = (p) => extendedSessionSplit([p], { AAA: row }, { todayIso: MONDAY, sold: account.closedInSession })
    expect(split(before)).toMatchObject({ regularDollar: 20, extDollar: 10 })
    expect(split(after)).toMatchObject({ regularDollar: 20, extDollar: 5 })
  })
  it('the broker’s prices are taken once every holding has those of that session', () => {
    const row = (brokerPriceSession, o) => held({ brokerPrice: 102, brokerPriceSession, ...o }), old = '2026-12-17'
    expect([marksAreOf([row(FRIDAY)], FRIDAY), marksAreOf([row(FRIDAY), row(old)], FRIDAY), marksAreOf(undefined, FRIDAY)]).toEqual([true, false, true])
    expect(marksAreOf([row(old, { source: 'manual' }), row(old, { brokerPrice: null }), row(null)], FRIDAY)).toBe(true)      // no price of the broker's, or of no known day
    expect(marksAreOf([row('2026-12-19')], FRIDAY)).toBe(true)      // read on Saturday
  })
})

describe('the close before, for what was sold', () => {
  it('is null where nobody knows it: the feed then says 0 and no move', () => {
    const unknown = quiet({ prev_close: 0, change_pct: 0 })
    expect([unknown, {}, undefined].map((row) => knownCloseBefore(row, FRIDAY))).toEqual([null, null, null])
    expect(knownCloseBefore(unknown, MONDAY)).toBe(102)              // before its first trade on Monday: Friday's close
    expect(knownCloseBefore(quiet(), FRIDAY)).toBe(95)
    expect(knownCloseBefore({ price: 61, prev_close: 0, change_pct: 22 }, FRIDAY)).toBeCloseTo(50, 10)
  })
})

describe('before the open, and after the close', () => {
  // a page left open overnight: without a trade yet the stock still carries last evening's price (hooks/livePriceStore.js)
  const left = quiet({ ext_session: 'post_market', ext_price: 103.5, market_session: 'pre_market' })
  it('in the morning what has traded says which session it is', () => {
    const traded = { price: 104, prev_close: 102, ext_price: 104, ext_session: 'pre_market', market_session: 'pre_market' }
    const book = [held(), held({ symbol: 'BBB' })]
    expect(extendedSessionSplit(book, { AAA: left, BBB: traded }, { todayIso: MONDAY })).toEqual({ session: 'pre_market' })
    expect(extendedSessionSplit([held()], { AAA: left }, { todayIso: MONDAY })).toBeNull()          // nothing has traded yet
    expect(extendedSessionSplit(book, { AAA: left, BBB: { ...traded, ext_session: null, market_session: 'regular' } }, { todayIso: MONDAY })).toBeNull()
  })
  it('a row in its own evening and night is that evening; what the page kept of it on a row of the last session is none', () => {
    const own = { ...left, market_closed: false, market_session: 'post_market' }
    expect(extendedSessionSplit([held()], { AAA: own }, { todayIso: FRIDAY })).toMatchObject({ session: 'post_market', regularDollar: 70, extDollar: 15 })
    expect([priceNow(own), priceNow(left)]).toEqual([103.5, 102])
    expect(extendedSessionSplit([held()], { AAA: left }, { todayIso: FRIDAY })).toBeNull()      // its value has none of it either
  })
  it('a stock that goes on at exactly its close from 9:30 on is worth that, and not what it was last evening', () => {
    expect(priceNow({ price: 102, ext_price: 103.5, ext_session: 'post_market', market_session: 'regular' })).toBe(102)
  })
  it('in the evening a stock without a trade since the morning before adds nothing', () => {
    const evening = { price: 105, prev_close: 102, day_close: 104, ext_price: 105, ext_session: 'post_market', market_session: 'post_market' }
    expect(extendedSessionSplit([held(), held({ symbol: 'BBB' })], { AAA: left, BBB: evening }, { todayIso: MONDAY })).toMatchObject({ regularDollar: 20, extDollar: 10 })
  })
  it('bought after the bell it has only the evening, from its fill on, and the account was worth its cash at the close', () => {
    const row = { price: 112, prev_close: 99, day_close: 100, ext_price: 112, ext_session: 'post_market' }, split = (entryDate, o) => extendedSessionSplit([held({ entryDate, entryPrice: 110, ...o })], { AAA: row }, { cash: 1000, todayIso: FRIDAY })
    expect(split('2026-12-18T21:20:00+00:00')).toMatchObject({ regularDollar: 0, extDollar: 20, extPct: 20 / 2100 })
    expect(split('2026-12-18T21:20:00+00:00', { side: 'Short' })).toMatchObject({ regularDollar: 0, extDollar: -20 })
    expect(split('2026-12-19T02:30:00+00:00')).toMatchObject({ regularDollar: 0, extDollar: 20 })                        // 21:30, in the night
    for (const before of ['2026-12-18T20:59:00+00:00', '2026-12-18T00:00:00+00:00', '2026-12-18']) expect(split(before)).toMatchObject({ regularDollar: -100, extDollar: 120 })
    expect(split('2026-12-17T23:30:00+00:00')).toMatchObject({ regularDollar: 10, extDollar: 120 })                      // Thursday evening: Friday starts at Thursday's close
  })
  it('what the options made stays in the day when they stop trading', () => {
    const row = { price: 103, prev_close: 95, day_close: 102, ext_price: 103, ext_session: 'post_market' }
    const got = extendedSessionSplit([held()], { AAA: row }, { cash: 1000, optionMarketValue: 500, optionsToday: 300, todayIso: FRIDAY })
    expect(got).toMatchObject({ regularDollar: 370, extDollar: 10 })
    expect(got.regularPct).toBeCloseTo(370 / (1000 + 1020 + 500 - 370), 10)
  })
})

describe('a coin that was sold in the evening', () => {
  standAt('2026-12-18T23:00:00Z')
  it.each([1035, 1100, 900])('its whole way stands in the day, as that of one held, and what it does after its sale is nobody\'s (now %d)', (now) => {
    const AAA = { price: 103, prev_close: 100, day_close: 103, ext_price: 103.5, ext_session: 'post_market', market_session: 'post_market' }
    // as the server writes it (api/services/crypto_rows.py): `day_close` is its price of now
    const BTCUSD = { asset_class: 'crypto', price: now, prev_close: 1000, day_close: now, market_session: 'regular', ext_price: null, ext_session: null }
    const sold = [{ symbol: 'BTCUSD', side: 'Long', shares: 1, from: null, fromAt: null, fromDay: null, to: 1035, at: Date.UTC(2026, 11, 18, 22) / 1000, day: FRIDAY }]
    expect(extendedSessionSplit([held()], { AAA, BTCUSD }, { todayIso: FRIDAY, sold })).toMatchObject({ regularDollar: 30 + 35, extDollar: 5 })
  })
})

describe('the price and the percent of a holding in the evening', () => {
  const row = { price: 104, prev_close: 102, day_close: 104, change_pct: 1.9608, ext_price: 101, ext_session: 'post_market' }
  const beside = (snap, day, p = held(), prefer) => dayPctAt(currentPriceFor(p, { AAA: snap }, prefer), p, snap, day, prefer)
  it('are its last trade’s, also on a page that has not seen one, and the percent goes the way of the dollars', () => {
    expect(currentPriceFor(held(), { AAA: row })).toBe(101)
    expect(beside(row, FRIDAY)).toBeCloseTo(-0.98, 2)
    expect(brokerLiveSummary({ brokerCash: 0 }, [held()], [], { AAA: row }, FRIDAY).today).toBe(-10)
    expect(currentPriceFor(held(), { AAA: mergeLiveQuote(row, { price: 100.5 }) })).toBe(100.5)
  })
  it('before the open they are the morning’s, and until its first trade a stock stands at its close, whatever the evening left on the page', () => {
    const morning = { price: 104, prev_close: 104, change_pct: 0, ext_price: 105.04, ext_session: 'pre_market' }
    expect([currentPriceFor(held(), { AAA: morning }), beside(morning, MONDAY)]).toEqual([105.04, expect.closeTo(1, 6)])
    const left = quiet({ ext_session: 'post_market', ext_price: 103.5 })
    expect([currentPriceFor(held(), { AAA: left }), beside(left, MONDAY)]).toEqual([102, 0])
  })
  it('in market hours the percent is the feed’s; under the broker’s marks it is that of the marks', () => {
    expect(beside({ price: 104, prev_close: 102, change_pct: 1.96, ext_session: null }, FRIDAY)).toBe(1.96)
    expect(beside(row, FRIDAY, held({ brokerPrice: 102.02, brokerPricePrev: 101, brokerPrevSession: '2026-12-17' }), true)).toBeCloseTo(1.01, 2)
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
