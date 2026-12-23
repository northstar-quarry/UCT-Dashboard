// Top-tier audit #5 / #14: a stale quote on Today's watchlist is dimmed, and every quote row reads as one sentence.
import { waitFor } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today, { quoteLabel } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))
let stale = new Set()
vi.mock('../../hooks/useRealtimePrices', () => ({
  default: (syms) => ({
    prices: Object.fromEntries((syms || []).map((s) => [s, { price: s === 'NVDA' ? 181.2 : 100, change_pct: s === 'NVDA' ? 2.3 : -1.25 }])),
    staleSymbols: new Set((syms || []).filter((s) => stale.has(s))),
    isLoading: false,
    isStreaming: true,
  }),
}))

beforeEach(() => {
  stale = new Set()
  localStorage.clear()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    if (u.includes('/api/watchlists/flagged')) return new Response(JSON.stringify({ items: [{ sym: 'NVDA' }, { sym: 'AAPL' }] }), { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const row = (sym) => [...document.querySelectorAll('[data-today-widget="watchlist"] button')].find((b) => b.textContent.startsWith(sym))

test('a stale symbol is marked for dimming; a live one is not', async () => {
  stale = new Set(['AAPL'])
  renderWithProviders(<Today />)
  await waitFor(() => expect(row('AAPL')).toBeTruthy())
  expect(row('AAPL').hasAttribute('data-stale')).toBe(true)
  expect(row('NVDA').hasAttribute('data-stale')).toBe(false)
  expect(row('AAPL').getAttribute('aria-label')).toBe('AAPL, 100.00, down 1.25 percent, delayed')
  expect(row('NVDA').getAttribute('aria-label')).toBe('NVDA, 181.20, up 2.30 percent')
})

test('quoteLabel: missing numbers are left out, zero reads unchanged', () => {
  expect(quoteLabel('SPY', null, null)).toBe('SPY')
  expect(quoteLabel('SPY', 600, 0)).toBe('SPY, 600.00, unchanged')
  expect(quoteLabel('BRK.A', 712345, -0.5)).toBe('BRK.A, 712,345.00, down 0.50 percent')
  expect(quoteLabel('SPY', 600, 0.001)).toBe('SPY, 600.00, unchanged') // rounds to 0.00%: the colour is grey too
  expect(quoteLabel('PENY', 0.0045, 1.5)).toBe('PENY, 0.0045, up 1.50 percent')
})
