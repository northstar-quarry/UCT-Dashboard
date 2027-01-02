// "My history" says the broker's own last price only while it is of the last session. No other test noticed it when a reader planted that fault
// (2027-01-02).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: vi.fn() }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/marketSession', async (real) => ({ ...(await real()), expectedLatestDailySessionET: () => '2026-11-13' }))
import jsonFetcher from '../../../utils/jsonFetcher'
import useLivePrices from '../../../hooks/useLivePrices'
import MyHistoryPanel, { notesUrl, optionsUrl, positionsUrl, tradesUrl } from './MyHistoryPanel'
import { ACCOUNTS_URL, JOURNAL_ACCOUNT_KEY } from './performanceModel'
import { NO_OPTIONS_BODY, TWO_ACCOUNTS, position } from './__fixtures__/myHistoryFixture'

beforeEach(() => {
  window.localStorage.clear()
  useLivePrices.mockImplementation((t = []) => ({ prices: t.length ? { NVDA: { price: 131.2 } } : {}, isLoading: false, error: null, refresh: () => {} }))
})
afterEach(cleanup)

it.each([['2026-11-13', /at \$129\.00, your broker's last price$/], ['2026-11-12', /at \$131\.20/]])('the broker’s price of %s', async (day, says) => {
  const held = position('b2', { accountId: 'acc-2', source: 'broker', stopPrice: 120.5, brokerPrice: 129.0, brokerPriceSession: day })
  const routes = { [ACCOUNTS_URL]: TWO_ACCOUNTS, [notesUrl({ sym: 'NVDA' })]: { notes: [], total: 0 } }
  for (const accountId of ['acc-2', undefined]) Object.assign(routes, { [tradesUrl({ sym: 'NVDA', accountId })]: { trades: [] }, [positionsUrl({ accountId })]: { positions: [held] }, [optionsUrl({ sym: 'NVDA', accountId })]: NO_OPTIONS_BODY })
  jsonFetcher.mockImplementation((url) => (url in routes ? Promise.resolve(routes[url]) : Promise.reject(Object.assign(new Error('500'), { status: 500 }))))
  window.localStorage.setItem(JOURNAL_ACCOUNT_KEY, 'acc-2')
  render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><MyHistoryPanel sym="NVDA" /></SWRConfig></MemoryRouter>)
  expect((await screen.findByTestId('terminal-myh-holding-result')).textContent).toMatch(says)
  fireEvent.change(screen.getByTestId('terminal-myh-account-pick'), { target: { value: 'ALL' } })
  await waitFor(() => expect(screen.getByTestId('terminal-myh-account').textContent).toBe('Showing All accounts together.'))
  expect((await screen.findByTestId('terminal-myh-holding-result')).textContent).toMatch(says)
})
