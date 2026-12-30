// (2026-12-30) CoinGecko's plan wants its credit VISIBLE beside its price. Today's watchlist card draws a coin's price
// for a finger, which has no hover: the card shows the credit under its rows while one of them is a CoinGecko price.
// (Harness: Today.staleQuotes.test.jsx's quotes and Today.watchlist.test.jsx's flagged set.)
import { waitFor } from '@testing-library/react'
import { renderWithProviders } from '../../test-utils'
import Today from './Today'

vi.mock('../../components/tiles/MarketBreadth', () => ({ default: () => <div /> }))
vi.mock('../../components/MoversSidebar', () => ({ default: () => <div /> }))
vi.mock('../../components/tiles/CatalystTable', () => ({ default: () => <div /> }))
// The flagged set is a local store (hooks/useFlagged) that outlives a test: each test sets it directly.
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ flagged: globalThis.__todayCreditFlagged || [] }) }))
let quotes = {}
vi.mock('../../hooks/useRealtimePrices', () => ({
  default: (syms) => ({
    prices: Object.fromEntries((syms || []).filter((s) => quotes[s]).map((s) => [s, quotes[s]])),
    staleSymbols: new Set(),
    isLoading: false,
    isStreaming: true,
  }),
}))

beforeEach(() => {
  quotes = {}
  globalThis.__todayCreditFlagged = ['NVDA', 'ZZZUSD']
  localStorage.clear()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u.includes('/api/auth/me')) return new Response(JSON.stringify({ user: { id: 7, email: 'm@t.test', role: 'user' } }), { status: 200 })
    if (u.includes('/api/auth/preferences')) return new Response('{}', { status: 200 })
    return new Response('[]', { status: 200 })
  })
})

const card = () => document.querySelector('[data-today-widget="watchlist"]')
const row = (sym) => [...(card()?.querySelectorAll('button') || [])].find((b) => b.textContent.startsWith(sym))
const credit = () => card()?.querySelector('[data-testid="coingecko-credit"]') || null
const line = () => card()?.querySelector('[data-today-credit]') || null

test('a card row with a CoinGecko price: the credit is on the card, under the rows, linked to CoinGecko', async () => {
  quotes = { NVDA: { price: 181.2, change_pct: 2.3 }, ZZZUSD: { price: 0.0123, change_pct: 4, source: 'CoinGecko' } }
  renderWithProviders(<Today />)
  await waitFor(() => expect(row('ZZZUSD')).toBeTruthy())
  expect(credit()).not.toBeNull()
  expect(credit().textContent).toBe('Data provided by CoinGecko')
  expect(credit().getAttribute('href')).toBe('https://www.coingecko.com')
  expect(row('ZZZUSD').contains(credit())).toBe(false)   // a link is never inside a row's button
})

test('CONTROL: a coin another source prices draws no credit, and its line is held so a later credit moves nothing', async () => {
  quotes = { NVDA: { price: 181.2, change_pct: 2.3 }, ZZZUSD: { price: 0.0123, change_pct: 4, source: 'FMP' } }
  renderWithProviders(<Today />)
  await waitFor(() => expect(row('ZZZUSD')).toBeTruthy())
  expect(credit()).toBeNull()
  expect(line()).not.toBeNull()
})

test('CONTROL: a list of stocks has no credit and no line for one', async () => {
  globalThis.__todayCreditFlagged = ['NVDA', 'AAPL']
  quotes = { NVDA: { price: 181.2, change_pct: 2.3 }, AAPL: { price: 100, change_pct: -1.25 } }
  renderWithProviders(<Today />)
  await waitFor(() => expect(row('AAPL')).toBeTruthy())
  expect(credit()).toBeNull()
  expect(line()).toBeNull()
})
