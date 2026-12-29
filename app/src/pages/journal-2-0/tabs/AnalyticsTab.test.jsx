import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'

// ── mocks (mock-prefixed so vi.mock hoisting can reference them) ──────────────
let mockAccountId = null
let mockAccount = null
const mockSetAccount = vi.fn()
let mockAccounts = []
let mockAll

vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({
    accountId: mockAccountId,
    account: mockAccount,
    accounts: mockAccounts,
    setAccount: mockSetAccount,
    isLoading: false,
    isAllAccounts: mockAll,
  }),
}))

// The sections and the filter row have tests of their own; here each is a word.
vi.mock('../components/insights/InsightsHub', () => ({ default: ({ analytics }) => <div>Sections of {analytics.tradeCount} trades</div> }))
vi.mock('../components/analytics/EquityChart', () => ({ default: ({ tradeCount }) => <div>Equity after {tradeCount} trades</div> }))
vi.mock('../components/scope/ScopeBar', () => ({
  default: ({ surface, dateApplies, lead }) => (
    <div data-testid="scope-bar" data-surface={surface} data-dateapplies={String(dateApplies)}>{lead}</div>
  ),
}))

import AnalyticsTab from './AnalyticsTab'

// Capture the SWR fetch URL + drive the analytics response.
let capturedUrl = null
let mockData = { tradeCount: 0, strategyCount: 0 }
let mockFails = false

beforeEach(() => {
  mockFails = false
  mockAll = false
  mockAccountId = null
  mockAccount = null
  mockSetAccount.mockClear()
  mockAccounts = [{ id: 'acc1', name: 'Robinhood' }]
  capturedUrl = null
  mockData = { tradeCount: 0, strategyCount: 0 }
  globalThis.fetch = vi.fn((url) => {
    capturedUrl = String(url)
    if (mockFails) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'boom' }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve(mockData) })
  })
})

function Where() { return <div data-testid="where">{useLocation().search}</div> }

function renderTab({ route = '/journal' } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[route]}>
        <AnalyticsTab />
        <Where />
      </MemoryRouter>
    </SWRConfig>,
  )
}

describe('AnalyticsTab before the first closed trade', () => {
  const NONE = 'Your setups, equity line and habits show here once you have closed trades.'
  const chart = () => screen.queryByText('Equity after 0 trades')
  it('a connected account shows what it did all the same; one kept by hand has nothing to show yet', async () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'broker' }
    const { unmount } = renderTab()
    expect(await screen.findByText('Your setups and habits show here once you have closed trades.')).toBeInTheDocument()      // the line is there
    expect(chart()).toBeInTheDocument()
    unmount()
    mockAccount = { id: 'acc1', balanceSource: 'manual' }
    mockAccounts = [mockAccount, { id: 'acc2', balanceSource: 'broker' }]      // another account's line is not this one's
    renderTab()
    expect(await screen.findByText(NONE)).toBeInTheDocument()
    expect(chart()).toBeNull()
  })
  it('All accounts shows it when one of them is connected', async () => {
    mockAll = true
    mockAccounts = [{ id: 'acc1', balanceSource: 'manual' }, { id: 'acc2', balanceSource: 'broker' }]
    renderTab()
    expect(await screen.findByText('Equity after 0 trades')).toBeInTheDocument()
  })
  it('with closed trades the sections have the chart, and it is not drawn twice', async () => {
    mockAccount = { id: 'acc1', balanceSource: 'broker' }
    mockData = { tradeCount: 3, strategyCount: 0 }
    renderTab()
    expect(await screen.findByText('Sections of 3 trades')).toBeInTheDocument()
    expect(screen.queryByText(/^Equity after/)).toBeNull()
  })
  it.each([[44, 0, '44 trades'], [44, 6, '44 share trades'], [0, 1, '1 option trade'], [0, 0, '0 trades']])('%i share and %i option trades: its head says %s', async (tradeCount, strategyCount, said) => {
    mockData = { tradeCount, strategyCount }
    renderTab()
    const head = await screen.findByRole('heading', { level: 2, name: 'Insights' })
    await waitFor(() => expect(head.nextElementSibling?.textContent).toBe(said))
  })
})

describe('AnalyticsTab — ScopeBar replaces the Range pill row', () => {
  it('its choice buttons wear the member’s theme in the frame without boards too', async () => {
    mockData = { tradeCount: 3, strategyCount: 0 }
    renderTab()
    expect((await screen.findByText('Sections of 3 trades')).closest('[data-menus="theme"]')).not.toBeNull()
  })

  it('renders <ScopeBar surface="analytics"> and NOT the old Range pills', async () => {
    renderTab()
    const bar = await screen.findByTestId('scope-bar')
    expect(bar).toHaveAttribute('data-surface', 'analytics')
    // Analytics HONORS the date facet (unlike Calendar) — default dateApplies.
    expect(bar).not.toHaveAttribute('data-dateapplies', 'false')
    // One row of filters: the dates are chosen in it, not a second time beside it.
    expect(screen.queryByText('Range')).not.toBeInTheDocument()
    expect(screen.queryByText('All time')).not.toBeInTheDocument()
    expect(screen.queryByText('Last 30d')).not.toBeInTheDocument()
  })
})

describe('AnalyticsTab — Scope-driven fetch', () => {
  it('threads the scope apiParams into the analytics fetch URL (setups)', async () => {
    renderTab({ route: '/journal?sc_setup=VCP&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('/api/j2/analytics?')
    expect(capturedUrl).toContain('setups=VCP')
  })

  it('threads a symbol facet into the analytics fetch URL', async () => {
    renderTab({ route: '/journal?sc_sym=AAPL&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('symbol=AAPL')
  })

  it('carries the Scope DATE facet into analytics (date_from/date_to — analytics honors it)', async () => {
    renderTab({ route: '/journal?sc_from=2026-01-01&sc_to=2026-06-30&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('date_from=2026-01-01')
    expect(capturedUrl).toContain('date_to=2026-06-30')
  })

  it('single-encodes a literal comma in a setup name (%2C survives as %252C on the wire)', async () => {
    // sc_setup=A%252CB → codec decodes to ONE setup "A,B" → apiParams.setups
    // "A%2CB" → URLSearchParams re-encodes the % once → "setups=A%252CB".
    renderTab({ route: '/journal?sc_setup=A%252CB&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('setups=A%252CB')
  })
})

describe('AnalyticsTab — what stands under the filters', () => {
  it('the sections, once: nothing of them is repeated in folds under them', async () => {
    mockData = { tradeCount: 5, strategyCount: 0 }
    renderTab()
    expect(await screen.findByText('Sections of 5 trades')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Insights' })).toBeInTheDocument()
    expect(screen.getByText('5 trades')).toBeInTheDocument()
    expect(screen.queryByText('More analytics')).toBeNull()
    expect(document.querySelectorAll('[aria-expanded]')).toHaveLength(0)
  })

  it('while it loads it says so, with no count and no "no trades"', async () => {
    let answer
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    renderTab()
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.body.textContent).not.toMatch(/\d+ trades|show here once|No closed trades/)
    answer({ ok: true, json: () => Promise.resolve({ tradeCount: 5, strategyCount: 0 }) })
    expect(await screen.findByText('Sections of 5 trades')).toBeInTheDocument()
  })

  it('a failed read says so with Try again, never that there are no trades', async () => {
    mockFails = true
    renderTab()
    expect(await screen.findByText("Couldn't load your insights.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/500|boom|show here once|No closed trades/)
    mockFails = false
    mockData = { tradeCount: 7, strategyCount: 0 }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Sections of 7 trades')).toBeInTheDocument()
  })

  it('no trades yet: one line that says what will be here', async () => {
    renderTab()
    expect(await screen.findByText('Your setups, equity line and habits show here once you have closed trades.')).toBeInTheDocument()
    expect(screen.queryByText(/^Sections of/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear the filters' })).toBeNull()
  })

  it('no trades under these filters: says that it is the filters, and clears them', async () => {
    renderTab({ route: '/journal?sc_sym=AAPL&sc_v=1' })
    expect(await screen.findByText('No closed trades match these filters.')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('show here once')
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).not.toContain('sc_sym'))
  })

  it('a member who trades only options sees them, open, not "no trades"', async () => {
    mockData = { tradeCount: 0, strategyCount: 3, options: { headline: { count: 3, totalPnl: 120, winRate: 0.66, avgR: 0.5, profitFactor: 2 } } }
    renderTab()
    expect(await screen.findByRole('button', { name: /^Options/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('3 strategies')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/show here once|No closed trades/)
  })
})
