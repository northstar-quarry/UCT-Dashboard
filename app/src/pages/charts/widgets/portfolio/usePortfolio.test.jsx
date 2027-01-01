// The Portfolio widget asks the book for the session the prices show, not for the calendar day. Only here is the day handed over.
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { answer, PRICES } = vi.hoisted(() => {
  const reads = {
    '/api/j2/positions': { positions: [{ id: 'p', accountId: 'm', symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-12-18', source: 'manual' }] },
    '/api/j2/options': { strategies: [] },
    '/api/j2/trades': { trades: [{ id: 't', accountId: 'm', symbol: 'BBB', side: 'Long', shares: 10, entryPrice: 50, exitPrice: 60, entryDate: '2026-12-01', exitDate: '2026-12-18', pnlDollar: 100 }] },
  }
  return {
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
