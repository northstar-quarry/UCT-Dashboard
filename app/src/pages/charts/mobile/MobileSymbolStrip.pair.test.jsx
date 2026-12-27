// (2026-12-24) The phone chart's header for a coin: the coin's own name and its own quote (a list row rounds a $2 coin to
// cents), no stock price feed asked for it, no market session. A stock is untouched. Prices are invented.
import { render, screen, waitFor } from '@testing-library/react'
import { vi, test, expect, beforeEach } from 'vitest'
import { SWRConfig } from 'swr'

const { asked } = vi.hoisted(() => ({ asked: vi.fn() }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: (s) => { asked(s); return { prices: { XRPUSD: { price: 9.99, change_pct: 9 }, NVDA: { price: 180, change: 2, change_pct: 1.12 } } } } }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: (s) => (s === 'NVDA' ? { name: 'NVIDIA Corp' } : null) }))
vi.mock('../../../hooks/useBreadthSymbols', () => ({ default: () => new Map() }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))
import MobileSymbolStrip from './MobileSymbolStrip'

let quote
beforeEach(() => {
  asked.mockClear()
  quote = { symbol: 'XRPUSD', source: 'FMP', state: 'fresh', price: 2.1436, change: 0.0213, change_pct: 1.0036, prev_close: 2.1223 }
  globalThis.fetch = vi.fn(async (u) => ({ ok: true, status: 200, json: async () => (String(u).includes('/pairs')
    ? { source: 'FMP', pairs: [{ symbol: 'XRPUSD', name: 'XRP Ledger', base: 'XRP', quote: 'USD' }] } : quote) }))
})
const strip = (sym) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MobileSymbolStrip sym={sym} onOpenSearch={() => {}} /></SWRConfig>)

test('a coin: its name, its price to the decimals its chart uses, and its change', async () => {
  const { container } = strip('XRPUSD')
  await waitFor(() => expect(container.textContent).toContain('2.1436'))
  expect(container.textContent).toContain('XRP Ledger')
  expect(container.textContent).toContain('(+1.00%)')
  expect(asked.mock.calls.at(-1)[0]).toEqual([])
  expect(screen.queryByTestId('quote-session')).toBeNull()
})

test("CoinGecko's price carries the credit its plan requires", async () => {
  quote = { ...quote, source: 'CoinGecko' }
  const { container } = strip('XRPUSD')
  const credit = await screen.findByText('XRP Ledger · Data provided by CoinGecko')
  expect(credit.className).toMatch(/symNameCredit/)      // it wraps: one line cut it to "Data provided …" at 390 px
  expect(container.textContent).toContain('2.1436')
})

test('a long coin name is cut before the credit is', async () => {
  quote = { ...quote, source: 'CoinGecko' }
  const base = globalThis.fetch
  globalThis.fetch = vi.fn(async (u) => (String(u).includes('/pairs') ? { ok: true, status: 200, json: async () => ({ source: 'CoinGecko', pairs: [{ symbol: 'XRPUSD', name: 'World Liberty Financial' }] }) } : base(u)))
  strip('XRPUSD')
  expect(await screen.findByText('World Liberty F… · Data provided by CoinGecko')).toBeTruthy()
})

test('a coin that stopped trading: its last price and how long ago, never a day change', async () => {
  quote = { ...quote, state: 'stale', old: true, as_of: Math.floor(Date.now() / 1000) - 38 * 86400 - 60, change: null, change_pct: null, prev_close: null }
  strip('XRPUSD')
  await waitFor(() => expect(screen.getByTestId('last-traded').textContent).toBe('Last traded 38 days ago'))
  expect(screen.getByText('2.1436')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/%/)
})

test('CONTROL: a coin that trades has no such line', async () => {
  const { container } = strip('XRPUSD')
  await waitFor(() => expect(container.textContent).toContain('2.1436'))
  expect(screen.queryByTestId('last-traded')).toBeNull()
})

test('CONTROL: a stock reads the stock feed and asks nothing about pairs', () => {
  const { container } = strip('NVDA')
  expect(container.textContent).toContain('NVIDIA Corp')
  expect(container.textContent).toContain('180.00')
  expect(asked).toHaveBeenCalledWith(['NVDA'])
  expect(globalThis.fetch).not.toHaveBeenCalled()
})
