// What the open book and the Today card ask for, and whose prices they count with. A reader planted one fault after the other on 2027-01-02, and
// these were the ones that no other test noticed.
import { render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'

const w = vi.hoisted(() => ({ chosen: null, accounts: [], held: [], options: [], marks: null, prices: {}, loading: false, asked: [], marksAsked: [], hero: null }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: w.chosen?.id ?? null, account: w.chosen, accounts: w.accounts, isAllAccounts: !w.chosen }) }))
vi.mock('../hooks/useJ2Positions', () => ({ default: () => ({ positions: w.held, isLoading: w.loading, error: null, failed: false, refresh: () => {} }) }))
vi.mock('../hooks/useJ2OptionStrategies', () => ({ default: () => ({ strategies: w.options, isLoading: false, error: null, failed: false, refresh: () => {} }) }))
vi.mock('../hooks/useJ2OptionMarks', () => ({ default: (o) => { w.marksAsked.push(Boolean(o?.enabled)); return { marks: w.marks } } }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: (symbols) => { w.asked.push(symbols); return { prices: w.prices, isStreaming: false } } }))
vi.mock('../components/BrokerAccountHero', () => ({ default: (props) => { w.hero = props; return null } }))
vi.mock('../components/SyncFreshnessChip', () => ({ default: () => null }))
vi.mock('../../../components/account/DefaultSizeMarker', () => ({ default: () => null }))
import useOpenBook from '../hooks/useOpenBook'
import TodayMarketLead from '../surfaces/today/TodayMarketLead'
import { accountHeadline } from '../lib/accountHeadline'
import { brokerLiveSummary } from '../../../lib/journal-2-0'
import { _resetMarketStateCacheForTests } from '../../../hooks/useMarketOpen'

const SETTINGS = { tradingMode: 'both', accountSize: 10_000 }
let pin
const at = (iso) => { pin?.restore(); pin = pinWallClock(iso); _resetMarketStateCacheForTests?.() }
afterEach(() => { pin?.restore(); pin = null; _resetMarketStateCacheForTests?.() })
const linked = (o = {}) => ({ id: 'a', name: 'a', balanceSource: 'broker', brokerBalanceSyncedAt: '2026-12-28T22:10:00Z', brokerTotalEquity: 1500, brokerCash: 500, closedInSession: [], optionsClosedInSession: 0, ...o })
const row = (o) => ({ id: 1, accountId: 'a', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 80, stopPrice: 80, entryDate: '2026-12-01T15:00:00Z', source: 'broker', brokerPrice: 102, brokerPricePrev: 100, brokerPriceSession: '2026-12-28', brokerPrevSession: '2026-12-24', ...o })
const NIGHT = { AAA: { price: 102, prev_close: 100, change_pct: 2, ext_price: 103.5, ext_session: 'post_market', day_close: 102 } }
const SOLD = { symbol: 'BBB', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 52, at: Date.parse('2026-12-28T17:00:00Z') / 1000, day: '2026-12-28' }
beforeEach(() => { Object.assign(w, { chosen: null, accounts: [], held: [], options: [], marks: null, prices: {}, loading: false, asked: [], marksAsked: [], hero: null }) })

describe('the open book (hooks/useOpenBook.js)', () => {
  const book = (settings = SETTINGS) => renderHook(() => useOpenBook(settings))
  it('whose price it is goes by all that is held, not by the rows that are shown', () => {
    at('2026-12-29T02:00:00Z')
    w.chosen = linked(); w.accounts = [w.chosen]; w.prices = NIGHT
    w.held = [row(), row({ id: 2, symbol: 'OLD', brokerPriceSession: '2026-12-24' })]      // the account's own prices are of the day before for one of them
    expect(book({ ...SETTINGS, tradingMode: 'options' }).result.current.preferBrokerMarks).toBe(false)
    expect(book().result.current.preferBrokerMarks).toBe(false)
  })
  it('the price of what was sold today is asked for too', () => {
    at('2026-12-28T20:00:00Z')
    w.chosen = linked({ closedInSession: [SOLD] }); w.accounts = [w.chosen]; w.held = [row()]
    book()
    expect(w.asked.at(-1)).toEqual(['AAA', 'BBB'])
  })
  it('and the marks, on the day the last option ended', () => {
    at('2026-12-28T20:00:00Z')
    w.chosen = linked({ optionsClosedInSession: 1 }); w.accounts = [w.chosen]
    book()
    expect(w.marksAsked.at(-1)).toBe(true)
  })
  it('a new price is in the figures at once', () => {
    at('2026-12-28T17:00:00Z')
    w.chosen = linked({ brokerBalanceSyncedAt: '2026-12-28T11:00:00Z' }); w.accounts = [w.chosen]; w.held = [row()]
    w.prices = { AAA: { price: 102, prev_close: 100 } }
    const r = book()
    expect(r.result.current.aggregates.value).toBe(1020)
    w.prices = { AAA: { price: 103, prev_close: 100 } }
    r.rerender()
    expect(r.result.current.aggregates.value).toBe(1030)
  })
})

describe('the Today card (surfaces/today/TodayMarketLead.jsx)', () => {
  const card = () => { render(<TodayMarketLead account={w.chosen} settings={SETTINGS} />); return w.hero }
  it('at night the total is the sum of the rows at the broker’s prices, and not while one of them is older', () => {
    at('2026-12-29T02:00:00Z')
    w.chosen = linked(); w.held = [row()]; w.prices = NIGHT
    const h = card()
    expect([h.preferBrokerMarks, h.aggregates.value, h.liveSummary.netLiq]).toEqual([true, 1020, 1520])
    w.held = [row({ brokerPriceSession: '2026-12-24', brokerPrice: 100 })]
    const old = card()
    expect([old.preferBrokerMarks, old.aggregates.value, old.liveSummary.netLiq]).toEqual([false, 1035, 1535])
  })
  it('until the holdings are there nothing is said of the account', () => {
    at('2026-12-28T17:00:00Z')
    w.chosen = linked(); w.loading = true
    expect(card().liveSummary).toBe(null)
  })
  it('what was sold today, and the options that ended', () => {
    at('2026-12-28T20:00:00Z')
    w.chosen = linked({ closedInSession: [SOLD], optionsClosedInSession: 1 }); w.held = [row()]
    card()
    expect(w.asked.at(-1)).toEqual(['AAA', 'BBB'])
    expect(w.marksAsked.at(-1)).toBe(true)
  })
})

describe('the evening', () => {
  const evening = { price: 103.5, prev_close: 100, change_pct: 2, ext_price: 103.5, ext_session: 'post_market', market_session: 'post_market', market_closed: false, day_close: 102 }
  it('in percent it is of what the account was worth at the close, with what was sold since', () => {
    at('2026-12-28T23:00:00Z')
    // 10 held, 102 at the close and 103.50 now; 10 others closed at 52 and went at 57 by 17:00. At the close: 500 - 570 + 1,020 + 520 = 1,470
    const late = { ...SOLD, to: 57, at: Date.parse('2026-12-28T22:00:00Z') / 1000 }
    const account = linked({ closedInSession: [late] }), positions = [row()], prices = { AAA: evening, BBB: { ...evening, price: 57, ext_price: 57, prev_close: 50, day_close: 52 } }
    const live = brokerLiveSummary(account, positions, [], prices, '2026-12-28', null, false)
    const head = accountHeadline({ account, live, positions, prices, todayIso: '2026-12-28' })
    expect(head.after.dollar).toBeCloseTo(15 + 50, 6)
    expect(head.after.pct).toBeCloseTo(65 / 1470, 8)
  })
})
