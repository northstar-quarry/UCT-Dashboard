// The Portfolio widget asks the book for the session the prices show, not for the calendar day. Only here is the day handed over.
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { answer, reads, PRICES } = vi.hoisted(() => {
  const reads = {
    '/api/j2/positions': { positions: [{ id: 'p', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-12-18', source: 'manual' }] },
    '/api/j2/options': { strategies: [] },
    '/api/j2/trades': { trades: [{ id: 't', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, entryDate: '2026-12-01', exitDate: '2026-12-18', pnlDollar: 100 }] },
  }
  return {
    reads,
    answer: (key) => ({ data: typeof key === 'string' ? reads[key] : undefined }),
    PRICES: { AAA: { price: 102, prev_close: 95 }, BBB: { price: 61, prev_close: 58 } },
  }
})
vi.mock('swr', async (real) => ({ ...(await real()), default: answer, useSWRConfig: () => ({ mutate: () => {} }) }))
vi.mock('../../../../hooks/useMobileSWR', () => ({ default: answer }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: (asked) => ({ prices: Object.fromEntries(asked.map((s) => [s, PRICES[s]])) }) }))
vi.mock('../../../../hooks/useWatchlistThemes', () => ({ default: () => ({ themeData: null }) }))
vi.mock('../../../../hooks/useWatchlistFacts', () => ({ default: () => null }))
vi.mock('../../../journal-2-0/hooks/useJ2Accounts', () => ({ default: () => ({ accounts: [{ id: 'm', name: 'Swing', balanceSource: 'manual', startingBalance: 10000 }], isLoading: false, failed: false }) }))
vi.mock('../../../journal-2-0/hooks/useJournalDataVersion', () => ({ default: () => {} }))
import usePortfolio from './usePortfolio'

afterEach(() => { vi.useRealTimers() })

it.each([['Friday evening', '2026-12-18T23:00:00Z', '2026-12-18'], ['Saturday', '2026-12-19T17:00:00Z', '2026-12-19'], ['Monday at 3:59', '2026-12-21T08:59:00Z', '2026-12-21']])('%s shows Friday', (_, now, calendarDay) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  const { result: { current: w } } = renderHook(() => usePortfolio(null))
  // bought at 100, now 102: +20. Sold at 60, the day before it had closed at 58: +20
  expect({ today: w.book.today, closed: w.book.closedToday.map((t) => t.sym), friday: w.book.days.get('2026-12-18') }).toEqual({ today: 40, closed: ['BBB'], friday: 40 })
  expect([w.session, w.today]).toEqual(['2026-12-18', calendarDay])
})

it('until 9:30 an option has made nothing today: its price still tells the move of the session before', () => {
  reads['/api/j2/options'] = { strategies: [{ id: 'o', accountId: 'm', underlying: 'AAA', strategyType: 'long_call', status: 'open', source: 'moved', netEntry: 600, entryDate: '2026-12-01T16:00:00+00:00',
    legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 100, expiration: '2027-01-15', qty: 1, entryPrice: 6 }] }] }
  reads['/api/j2/broker/option-marks'] = { marks: { o: { currentValue: 900, prevCloseValue: 600 } } }
  vi.useFakeTimers({ toFake: ['Date'] })
  const day = (now) => { vi.setSystemTime(new Date(now)); return renderHook(() => usePortfolio(null)).result.current.book.rows.find((r) => r.id === 'o').day }
  expect([day('2026-12-21T09:00:00Z'), day('2026-12-21T14:29:00Z'), day('2026-12-21T14:30:00Z')]).toEqual([0, 0, 300])
})
