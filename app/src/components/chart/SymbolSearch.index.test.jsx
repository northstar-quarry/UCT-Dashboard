// (2027-01-02) AN INDEX TYPED IN THE CHART'S SYMBOL SEARCH is told to the chart with its last letter, as a stock is: the chart then asks
// for it before Enter. Until now a typed SPX told the chart its longer funds (SPXL, SPXS) and never the index.
// Mutation proof: `INDEXES.has(t)` taken out of lib/tickerUniverse isKnownTicker -> red in both tests.
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { isKnownTicker, __resetTickerUniverseForTests } from '../../lib/tickerUniverse'
import { __resetTypedHistoryForTests } from '../../lib/typedHistory'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  __resetTickerUniverseForTests()
  __resetTypedHistoryForTests()
  globalThis.fetch = vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/api/ticker-universe') ? { v: 't', symbols: ['AAPL', 'NVDA', 'SPXL', 'SPXS'] } : { results: [], symbols: [] }) }))
})
afterEach(() => { cleanup() })

async function type(text) {
  const onTypedIntent = vi.fn(), onTypedCandidates = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={onTypedIntent} onTypedCandidates={onTypedCandidates} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await waitFor(() => expect(isKnownTicker('NVDA')).toBe(true))
  const input = within(screen.getByRole('dialog')).getByPlaceholderText(/Search symbol/)
  for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } })
  return { onTypedIntent, onTypedCandidates }
}

test.each([['spx', 'SPX', ['SPX', 'SPXL']], ['rut', 'RUT', ['RUT']]])('%s is told at its last letter, decided, and leads what is prepared', async (typed, name, prepared) => {
  const { onTypedIntent, onTypedCandidates } = await type(typed)
  await waitFor(() => expect(onTypedCandidates).toHaveBeenCalled())
  expect(onTypedIntent.mock.calls.map((c) => [c[0], c[1].exact, c[1].decided])).toEqual([[name, true, true]])
  expect(onTypedCandidates.mock.calls.at(-1)[0]).toEqual(prepared)
  await wait(200)
  expect(new Set(onTypedIntent.mock.calls.map((c) => c[0])), 'and nothing else after the pause').toEqual(new Set([name]))
})
