// Lane L1 (2026-12-20): "My watchlist" shows the member's own watchlist when nothing is flagged. It read only the flags,
// so the App Review account (a "Large Caps" list of 8, nothing flagged) saw an empty card telling it to flag a ticker.
import { waitFor } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today, { primaryWatchlist } from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))

let lists = []
let flagged = []
beforeEach(() => {
  lists = []
  flagged = []
  localStorage.clear()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    if (u.includes('/api/watchlists/flagged')) return new Response(JSON.stringify({ items: flagged.map((sym) => ({ sym })) }), { status: 200 })
    if (u.includes('/api/watchlists?')) return new Response(JSON.stringify(lists), { status: 200 })
    if (u.includes('/api/live-prices')) return new Response('{}', { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const card = () => document.querySelector('[data-today-widget="watchlist"]')
const LARGE_CAPS = { id: 'wl1', name: 'Large Caps', items: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO'].map((sym) => ({ sym })) }

describe('Today "My watchlist"', () => {
  test('nothing flagged: the member\'s watchlist shows, by name, with its tickers', async () => {
    lists = [LARGE_CAPS]
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.querySelector('[data-today-watchlist="wl1"]')).toBeTruthy())
    expect(card().textContent).toMatch(/Large Caps/)
    for (const s of ['AAPL', 'NVDA', 'AVGO']) expect(card().textContent).toMatch(s)
    expect(card().querySelectorAll('li').length).toBe(8)
    expect(card().textContent).not.toMatch(/Flag a ticker/)
  })

  test('control: a member with no watchlists and nothing flagged is told to flag a ticker', async () => {
    renderWithProviders(<Today />)
    await waitFor(() => expect(card()?.textContent).toMatch(/Flag a ticker/))
  })

  test('primaryWatchlist: the first list holding tickers wins; an empty list is shown only when it is all there is', () => {
    expect(primaryWatchlist([])).toBeNull()
    expect(primaryWatchlist(undefined)).toBeNull()
    expect(primaryWatchlist([{ id: 'e', name: 'Empty', items: [] }, LARGE_CAPS]).id).toBe('wl1')
    expect(primaryWatchlist([{ id: 'e', name: 'Empty', items: [] }])).toEqual({ id: 'e', name: 'Empty', syms: [] })
    expect(primaryWatchlist({ body: [LARGE_CAPS] }).syms).toHaveLength(8)
    expect(primaryWatchlist([{ id: 'd', name: 'D', items: [{ sym: 'nvda' }, { ticker: 'NVDA' }] }]).syms).toEqual(['NVDA'])
  })
})
