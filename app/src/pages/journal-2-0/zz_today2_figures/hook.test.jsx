// Throw-away: through the page's own hook and its own merge of the two feeds.
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ account: null }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ account: h.account, accounts: [h.account] }) }))
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: { endEquity: 50000 } }) }))
import useAccountHeadline from '../hooks/useAccountHeadline'
import { mergeLiveQuote } from '../../../lib/liveQuoteMerge'
import { buildEquityRows } from '../lib/holdingsRows'
import { yourPositionModel } from '../lib/positionDetail'
import { dayPctFor } from '../../../lib/journal-2-0'
import { buildBook } from '../../charts/widgets/portfolio/portfolioModel'

afterEach(() => { vi.useRealTimers() })
h.account = { id: 'b', name: 'B', balanceSource: 'broker', brokerTotalEquity: 50000, brokerCash: 40000 }
const held = [{ id: 'p', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-11-10T15:00:00+00:00', source: 'broker', accountId: 'b' }]
const call = { id: 's1', accountId: 'b', underlying: 'CCC', strategyType: 'long_call', status: 'open', source: 'broker', entryDate: '2026-12-01', netEntry: 300, fees: 0, brokerCurrentValue: 800, legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 50, expiration: '2027-02-19', qty: 1, entryPrice: 3 }] }
const marks = { s1: { currentValue: 800, prevCloseValue: 500, entryEstimated: false } }
const clock = (t) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(t)) }
const head = (prices) => renderHook(() => useAccountHeadline({ held, heldOptions: [call], prices, optionMarks: marks, preferBrokerMarks: false })).result.current.headline

it('an option beside shares: the account line a minute before and a minute after the close', () => {
  clock('2026-12-30T20:59:00Z')
  const before = head({ AAA: { price: 102, prev_close: 95, change_pct: 7.37, day_close: 102, market_session: 'regular', ext_price: null, ext_session: null } })
  clock('2026-12-30T21:01:00Z')
  const prices = { AAA: { price: 102, prev_close: 95, change_pct: 7.37, day_close: 102, market_session: 'post_market', ext_price: 102, ext_session: 'post_market' } }
  const after = head(prices)
  const book = buildBook({ accounts: [h.account], positions: held, trades: [], options: [call], prices, marks, perf: {}, today: '2026-12-30', sessionClosed: false, lastClosedSessionET: null })
  console.log('15:59', before.word, before.today, '| 16:01', after.word, after.today, 'after hours', after.after.dollar, '| widget 16:01', book.today)
  expect([before.today, after.today, book.today]).toEqual([370, 70, 370])
})

it('an evening that goes the other way: percent and dollars of one row', () => {
  clock('2026-12-30T22:30:00Z')
  const rest = { price: 101, prev_close: 100, change_pct: 1, change: 1, day_close: 101, market_session: 'post_market', ext_price: 97.2, ext_session: 'post_market' }
  const row = mergeLiveQuote(rest, { price: 97, updated_at: Date.now() / 1000 })
  const l = buildEquityRows(held, { AAA: row }, '2026-12-30', false)[0], p = yourPositionModel(held[0], row, 50000, '2026-12-30', false)
  const quiet = buildEquityRows(held, { AAA: mergeLiveQuote(rest, undefined) }, '2026-12-30', false)[0]
  console.log('with the stream: price', l.price, 'Today %', l.changePct, 'Today $', l.todayDollar, '| position page', dayPctFor(row, '2026-12-30'), p.todayDollar, '| without the stream: price', quiet.price, 'Today $', quiet.todayDollar)
  expect([l.changePct, l.todayDollar, quiet.todayDollar]).toEqual([1, -30, 10])
})
