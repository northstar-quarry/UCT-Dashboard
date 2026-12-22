// 2026-12-22 — Live Flow on a FULL localStorage. Its nine persist-the-control effects called localStorage.setItem
// bare; on a full store each threw inside an effect and took the page to its error boundary. Same mocking idiom as
// LiveFlowMassive.warming.test.jsx.
import { renderWithProviders, screen } from '../test-utils'
import { vi, afterEach, test, expect } from 'vitest'
import { quotaError } from '../lib/persistence/__tests__/quotaStorage'

vi.mock('../utils/prefetchBars', () => ({
  prefetchAllTimeframes: vi.fn(),
  prefetchBars: vi.fn(),
  prefetchBar: vi.fn(),
  default: vi.fn(),
}))
vi.mock('../components/StockChart', () => ({
  default: ({ sym, tf }) => <div data-testid={`stock-chart-${sym}-${tf}`}>chart {sym} {tf}</div>,
}))

import LiveFlowMassive from './LiveFlowMassive'

const NOW = Math.floor(Date.now() / 1000)
const ALERTS = [
  { id: 'a1', ticker: 'AAPL', cp: 'C', strike: 150, exp: '2026-09-19',
    alertPremium: 500000, alertName: 'UCT Bullish', _tierKey: 'bullish', _direction: 'Bull', timestamp: NOW },
]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

test('every write throws QuotaExceededError: the page still renders its rows', async () => {
  localStorage.clear()
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw quotaError() })
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u.includes('/api/live/massive/recent')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ alerts: ALERTS, status: { connected: true } }) })
    }
    if (u.includes('/api/live/massive/day-stats')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          total_classified: 0, query_date: '2026-10-08',
          bull_premium: 0, bear_premium: 0,
          last_hour: { bull_premium: 0, bear_premium: 0, count: 0, is_today_target: false },
          top_bull: [], top_bear: [], by_dte: [],
        }),
      })
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })
  }))
  renderWithProviders(<LiveFlowMassive />)
  expect(await screen.findByTitle('Filter to AAPL')).toBeInTheDocument()
  // non-vacuity: the persist effects DID try to write (and were refused)
  const keys = setItem.mock.calls.map(([k]) => k)
  expect(keys.some((k) => /massive/i.test(String(k)))).toBe(true)
})
