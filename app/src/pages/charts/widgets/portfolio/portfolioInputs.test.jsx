// What the Portfolio widget asks for and counts. A reader planted one fault after the other on 2027-01-02, and these were the ones that no other
// test noticed.
import { render, renderHook } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { answer, reads, seen } = vi.hoisted(() => {
  const reads = {}, seen = { symbols: [], keys: [] }
  return { reads, seen, answer: (key) => { seen.keys.push(key); return { data: typeof key === 'string' ? reads[key] : undefined } } }
})
vi.mock('swr', async (real) => ({ ...(await real()), default: answer, useSWRConfig: () => ({ mutate: () => {} }) }))
vi.mock('../../../../hooks/useMobileSWR', () => ({ default: answer }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: (asked) => { seen.symbols.push(asked); return { prices: {} } } }))
vi.mock('../../../../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: null }) }))
vi.mock('../../../../hooks/useWatchlistFacts', () => ({ default: () => null }))
vi.mock('../../../journal-2-0/hooks/useJ2Accounts', () => ({ default: () => ({ accounts: seen.accounts, isLoading: false, failed: false }) }))
vi.mock('../../../journal-2-0/hooks/useJournalDataVersion', () => ({ default: () => {} }))
import usePortfolio from './usePortfolio'
import { buildBook, viewOf } from './portfolioModel'
import { writer } from './portfolioText'
import { Calendar } from './PortfolioViews'

afterEach(() => { vi.useRealTimers() })
const DAY = '2026-12-16'
const linked = (o) => ({ id: 'b', name: 'Broker', balanceSource: 'broker', brokerTotalEquity: 21000, brokerCash: 21000, closedInSession: [], optionsClosedInSession: 0, ...o })
const SOLD = { symbol: 'BBB', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 60, at: Date.parse('2026-12-16T17:00:00Z') / 1000, day: DAY }
const clock = (now) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(now)) }

describe('the model', () => {
  it('a sale the server tells of is counted once, though the trade is there as well', () => {
    clock('2026-12-16T18:00:00Z')
    const trade = { id: 's', accountId: 'b', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, pnlDollar: 100, pnlDollarNet: 100, source: 'broker', entryDate: '2026-12-01', exitDate: '2026-12-16T17:00:00Z' }
    const book = buildBook({ accounts: [linked({ closedInSession: [SOLD] })], positions: [], trades: [trade], options: [], prices: { BBB: { price: 61, prev_close: 58 } }, marks: null, perf: {}, today: DAY })
    expect(book.today).toBe(20)
  })
  it('at night a holding whose price our feed does not have has its day from the broker', () => {
    clock('2026-12-17T02:00:00Z')
    const held = { id: 'p', accountId: 'b', symbol: 'ZZZ', side: 'Long', shares: 10, entryPrice: 50, entryDate: '2026-12-01', source: 'broker', brokerPrice: 61, brokerPricePrev: 58, brokerPriceSession: DAY, brokerPrevSession: '2026-12-15' }
    const book = buildBook({ accounts: [linked({ brokerBalanceSyncedAt: '2026-12-16T22:10:00Z' })], positions: [held], trades: [], options: [], prices: {}, marks: null, perf: {}, today: DAY, sessionClosed: true, lastClosedSessionET: DAY })
    expect([book.rows[0].day, book.today]).toEqual([30, 30])
  })
})

it('a week and a month in percent are of what the account was worth at their end', () => {
  clock('2026-12-19T17:00:00Z')
  // 20,000 on Tuesday the 1st, 20,200 on the 2nd (a Wednesday), 50,000 came in on the 14th, 70,900 on the 16th
  const perf = { b: { equitySeries: [{ date: '2026-12-01', value: 20000 }, { date: '2026-12-02', value: 20200 }, { date: '2026-12-15', value: 70200 }, { date: '2026-12-16', value: 70900 }], flows: [{ date: '2026-12-14', amount: 50000, isExternal: true }] } }
  const book = buildBook({ accounts: [linked({ brokerTotalEquity: 70900, brokerCash: 70900 })], positions: [], trades: [], options: [], prices: {}, marks: null, perf, today: '2026-12-18', sessionClosed: true, lastClosedSessionET: '2026-12-18' })
  const no = () => {}
  const el = render(<MemoryRouter><Calendar {...{ book, view: viewOf({ unit: 'pct' }), today: '2026-12-19', session: '2026-12-18', f: writer(), set: no, open: no, setMonth: no, setDay: no, month: '2026-12', day: null }} /></MemoryRouter>).container
  const weeks = [...el.querySelectorAll('small')].filter((s) => s.textContent === 'Week').map((s) => s.parentElement.querySelector('b').textContent)
  expect(weeks[0]).toBe('+1.00%')        // 200 of 20,000
  expect(weeks[2]).toBe('+1.00%')        // 700 of 70,200
  const month = [...el.querySelectorAll('*')].find((n) => n.children.length === 2 && n.children[0].textContent === 'December')
  expect(month.textContent).toBe('December+1.29%')      // 900 of 70,000
})

describe('the hook', () => {
  it('it asks for the price of what was sold and for the options that ended today', () => {
    clock('2026-12-16T18:00:00Z')
    seen.accounts = [linked({ closedInSession: [SOLD], optionsClosedInSession: 1 })]
    Object.assign(reads, { '/api/j2/positions': { positions: [] }, '/api/j2/options': { strategies: [] }, '/api/j2/trades': { trades: [] } })
    renderHook(() => usePortfolio(null))
    expect(seen.symbols.at(-1)).toEqual(['BBB'])
    expect(seen.keys).toContain('/api/j2/broker/option-marks')
  })
})
