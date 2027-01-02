// Days worked out by hand, as the server tells of them (today-cases.json, written by tests/test_broker_session_fills.py): what the Journal and the
// Portfolio widget make of each. 100 shares closed at $60 the day before and stand at $61; one contract is 100 shares.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import cases from './today-cases.json'
import { brokerLiveSummary, partsOfToday, soldFrom, symbolsOfToday, todayReferenceFor } from './calculations'
import { accountHeadline } from '../../pages/journal-2-0/lib/accountHeadline'
import { buildEquityRows } from '../../pages/journal-2-0/lib/holdingsRows'
import { buildIntradayEquitySeries, holdingsOfTheDay, lineOfTheDay } from '../../pages/journal-2-0/lib/intradayEquity'
import { buildBook } from '../../pages/charts/widgets/portfolio/portfolioModel'

const CLOSE = Date.parse('2026-08-19T20:00:00Z') / 1000, OPEN = CLOSE - 6.5 * 3600
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe.each(Object.entries(cases))('%s', (_, its) => {
  // No other prices than those the pages ask for.
  const c = { ...its, prices: Object.fromEntries(symbolsOfToday(its.positions, [its.account], its.marks).map((s) => [s, its.prices[s]])) }
  const made = c.today + (c.after ?? 0)
  const live = (o) => brokerLiveSummary({ ...c.account, ...o }, c.positions, [], c.prices, c.session, c.marks)
  beforeEach(() => { vi.setSystemTime(new Date(c.clock)) })

  it('is in the account’s figure, and the evening beside it', () => {
    expect(live().today).toBeCloseTo(made, 6)
    const head = accountHeadline({ account: c.account, live: live(), positions: c.positions, prices: c.prices, todayIso: c.session })
    expect(head.today).toBeCloseTo(c.today, 6)
    expect(head.after == null).toBe(c.after == null)
    if (c.after != null) expect(head.after.dollar).toBeCloseTo(c.after, 6)
  })
  it('is what the Portfolio widget says', () => {
    const book = buildBook({ accounts: [{ name: 'Mine', ...c.account }], positions: c.positions, options: [], trades: [], prices: c.prices, marks: c.marks, perf: {}, today: c.session })
    expect(book.today).toBeCloseTo(made, 6)
  })
  if (c.before != null) it('leaves what the account was worth the evening before', () => {
    expect(live().netLiq - live().today).toBeCloseTo(c.before, 6)
  })
  it('is how far the line goes', () => {
    const bars = Array.from({ length: 78 + (c.after == null ? 0 : 30) }, (_x, i) => { const p = i < 78 ? 60.4 + (0.6 * i) / 77 : 61 + (0.4 * (i - 77)) / 30; return { t: OPEN + i * 300, l: p - 1.5, h: p + 1.5, c: p } })
    const points = buildIntradayEquitySeries(holdingsOfTheDay({ positions: c.positions, sold: c.account.closedInSession, barsOf: { NVDA: bars }, prices: c.prices, session: c.session }))
    if (!c.positions.length && !c.account.closedInSession.length) return expect(points).toBeNull()
    const line = lineOfTheDay(points, { value: 20000, made, options: live().optionsToday, optionsFrom: OPEN, close: CLOSE, atClose: c.after == null ? null : c.today })
    expect(line.at(-1).value - line[0].value).toBeCloseTo(made, 6)
    // The bars by themselves say it too, where no option is in it: nothing has to be spread over the day.
    if (!live().optionsToday && bars.at(-1).c === its.prices.NVDA.price) expect(points.at(-1).value - points[0].value).toBeCloseTo(made, 6)
  })
})

describe('one holding, bought in several goes', () => {
  const row = (o) => ({ id: 'p', symbol: 'NVDA', side: 'Long', shares: 150, entryPrice: 55, entryDate: '2026-08-10T14:00:00Z', source: 'broker', ...o })
  const bought = [{ shares: 50, price: 60.8, at: OPEN + 1800, day: '2026-08-19' }]
  const snap = { price: 61, prev_close: 60, day_close: 61 }
  it('the row’s own "Today" is the day’s, and its percent stays the stock’s', () => {
    const [r] = buildEquityRows([row({ openedInSession: bought })], { NVDA: { ...snap, change_pct: 1.67 } }, '2026-08-19')
    expect(r.todayDollar).toBeCloseTo(110, 6)
    expect(r.changePct).toBe(1.67)
  })
  it('all of it bought in the session: from what was paid', () => {
    expect(todayReferenceFor(row({ shares: 50, openedInSession: bought }), snap, '2026-08-19')).toBe(60.8)
  })
  it('the next day every share counts from the close before, without another answer of the server', () => {
    expect(todayReferenceFor(row({ openedInSession: bought }), snap, '2026-08-20')).toBe(60)
  })
  it('shares an option brought today were not bought today, whatever the row’s entry says', () => {
    expect(todayReferenceFor(row({ entryDate: '2026-08-19', entryPrice: 50, openedInSession: [] }), snap, '2026-08-19')).toBe(60)
    expect(todayReferenceFor(row({ entryDate: '2026-08-19', entryPrice: 50 }), snap, '2026-08-19')).toBe(50)      // an older server: its entry
  })
  it('without a close before, nothing is said of the whole', () => {
    expect(todayReferenceFor(row({ openedInSession: bought }), {}, '2026-08-19')).toBeUndefined()
    expect(partsOfToday(row({ openedInSession: bought }), snap, '2026-08-19').map((p) => [p.shares, p.price])).toEqual([[100, null], [50, 60.8]])
  })
})

describe('what was sold', () => {
  const sold = (o) => ({ symbol: 'NVDA', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 62, at: OPEN, day: '2026-08-19', ...o })
  it('where nobody knows the close before, it says nothing', () => {
    expect(soldFrom(sold(), { price: 61, prev_close: 0, change_pct: 0 }, '2026-08-19')).toBeNull()
    expect(soldFrom(sold({ from: 60.5, fromDay: '2026-08-19' }), undefined, '2026-08-19')).toBe(60.5)
  })
  it('bought the evening before for that day it counts from its price; of the day before, from the close', () => {
    expect(soldFrom(sold({ from: 60.5, fromDay: '2026-08-18' }), { price: 61, prev_close: 60 }, '2026-08-19')).toBe(60)
    expect(soldFrom(sold(), { price: 61, prev_close: 60 }, '2026-08-20')).toBeNull()
  })
  it('a coin sold on Saturday is no part of Sunday', () => {
    const coin = { price: 61, prev_close: 60, asset_class: 'crypto' }, sat = sold({ at: Date.parse('2026-08-22T15:00:00Z') / 1000, day: '2026-08-24' })
    vi.setSystemTime(new Date('2026-08-22T20:00:00Z'))
    expect(soldFrom(sat, coin, '2026-08-21')).toBe(60)
    vi.setSystemTime(new Date('2026-08-23T20:00:00Z'))
    expect(soldFrom(sat, coin, '2026-08-21')).toBeNull()
  })
  const at = (iso) => Date.parse(iso) / 1000
  it.each([
    ['on Saturday, seen on Saturday', '2026-08-22T20:00:00Z', '2026-08-22T21:00:00Z', '2026-08-21', 1030, 60],
    ['on Saturday, seen on Sunday', '2026-08-22T20:00:00Z', '2026-08-23T17:00:00Z', '2026-08-21', 1090, 0],
    ['on Saturday, seen on Monday', '2026-08-22T20:00:00Z', '2026-08-24T15:00:00Z', '2026-08-24', 1125, 0],
    ['on Sunday, seen on Sunday', '2026-08-23T17:00:00Z', '2026-08-23T20:00:00Z', '2026-08-21', 1090, 10],
    ['on Sunday, seen on Monday', '2026-08-23T17:00:00Z', '2026-08-24T15:00:00Z', '2026-08-24', 1125, 0],
  ])('a coin bought on Saturday and sold %s: its price is asked for, for only its row says that its day is London\'s', (_how, soldAt, now, session, before, made) => {
    vi.setSystemTime(new Date(now))
    const coin = sold({ symbol: 'BTCUSD', shares: 1, from: 1040, fromAt: at('2026-08-22T17:00:00Z'), fromDay: '2026-08-24', to: 1100, at: at(soldAt), day: '2026-08-24' })
    const account = { balanceSource: 'broker', brokerCash: 500, closedInSession: [coin] }, asked = symbolsOfToday([], [account], null)
    const row = { asset_class: 'crypto', price: 1110, prev_close: before, day_close: 1110 }
    expect(brokerLiveSummary(account, [], [], Object.fromEntries(asked.map((s) => [s, row])), session, null).today).toBe(made)
  })
  it('only an account that a broker keeps is asked', () => {
    const c = cases['all sold'], sum = (o) => brokerLiveSummary({ ...c.account, ...o }, [], [], c.prices, c.session, {}).today
    expect([sum(), sum({ balanceSource: 'manual' }), sum({ closedInSession: undefined })]).toEqual([200, 0, 0])
  })
  it('an option of another account, or of the day before, is not this account’s day', () => {
    const c = cases['an option sold'], [[id, mark]] = Object.entries(c.marks), sum = (o) => brokerLiveSummary(c.account, [], [], c.prices, c.session, { [id]: { ...mark, ...o } }).today
    expect([sum(), sum({ accountId: 'other' }), sum({ day: '2026-08-18' })]).toEqual([80, 0, 0])
  })
  it('its prices are asked for only where its day began at the close before, or its evening at today’s', () => {
    const account = { closedInSession: [sold(), sold({ symbol: 'AMD', from: 60.5, fromDay: '2026-08-19' }), sold({ symbol: 'AAPL', from: 60.5, fromDay: '2026-08-19', at: CLOSE + 60 })] }
    expect(symbolsOfToday([{ symbol: 'TSLA' }], [account, null], { a: { ended: true, symbol: 'SNAP' }, b: { ended: true }, c: { symbol: 'X' } })).toEqual(['AAPL', 'NVDA', 'SNAP', 'TSLA'])
    expect(symbolsOfToday(null, null, null)).toEqual([])
  })
})
