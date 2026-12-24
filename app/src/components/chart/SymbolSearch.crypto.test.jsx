// (2026-12-24, the owner's /charts board) The Crypto tab of the chart symbol search: it opens on the known coins, asks the
// server for crypto only, and Enter opens a COIN: "BTC" typed under Crypto is BTCUSD, never the fund whose ticker is BTC.
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { test, expect, vi, beforeEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { isKnownTicker, __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

let calls
beforeEach(() => {
  calls = []
  globalThis.fetch = vi.fn(async (url) => {
    calls.push(String(url))
    const results = String(url).includes('type=crypto') ? [{ ticker: 'BTCUSD', name: 'Bitcoin', type: 'crypto', exchange: 'Crypto' }] : []
    return { ok: true, status: 200, json: async () => ({ results, symbols: [] }) }
  })
})
function open() {
  const onSymbolChange = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={onSymbolChange} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  const dialog = screen.getByRole('dialog')
  return { onSymbolChange, dialog, input: within(dialog).getByPlaceholderText(/Search symbol/) }
}

test('the tab lists the known coins before anything is typed', () => {
  const { dialog } = open()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Crypto' }))
  for (const t of ['BTCUSD', 'ETHUSD', 'SOLUSD', 'PEPEUSD']) expect(within(dialog).getByText(t)).toBeTruthy()
  expect(within(dialog).queryByText('AAPL')).toBeNull()
})

test('BTC then Enter opens Bitcoin, at once and after the server answered', async () => {
  const { dialog, input, onSymbolChange } = open()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Crypto' }))
  fireEvent.change(input, { target: { value: 'BTC' } })
  expect(dialog.textContent).not.toContain('Go to')
  await waitFor(() => expect(calls.some((u) => u.includes('q=BTC') && u.includes('type=crypto'))).toBe(true))
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('BTCUSD')
})

test('CONTROL: on the All tab BTC is still the fund', () => {
  const { input, onSymbolChange } = open()
  fireEvent.change(input, { target: { value: 'BTC' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('BTC')
})

// (2026-12-24, his /charts board: a coin typed and opened at once waited for its bars, a stock had them) A coin is told to the
// chart at the U of USD, two keys before it is whole, and once. Mutation proof (local): typedCompletion.js `pairBegun`
// answering null -> red (nothing told at ATOMU).
test('a coin is prepared while its USD is still being typed', async () => {
  __resetTickerUniverseForTests()
  globalThis.fetch = vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/api/ticker-universe') ? { v: 't', symbols: ['AAPL', 'ATOM', 'NVDA'] } : { results: [], symbols: [] }) }))
  const onTypedIntent = vi.fn(), onTypedCandidates = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={onTypedIntent} onTypedCandidates={onTypedCandidates} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await waitFor(() => expect(isKnownTicker('NVDA')).toBe(true))
  const input = within(screen.getByRole('dialog')).getByPlaceholderText(/Search symbol/)
  fireEvent.change(input, { target: { value: 'atomu' } })
  await waitFor(() => expect(onTypedCandidates).toHaveBeenCalled())
  expect(onTypedIntent.mock.calls.map((c) => [c[0], c[1].decided])).toEqual([['ATOMUSD', true]])
  expect(onTypedCandidates.mock.calls.at(-1)[0]).toEqual(['ATOMUSD'])
  for (const t of ['atomus', 'atomusd']) fireEvent.change(input, { target: { value: t } })
  await new Promise((r) => setTimeout(r, 120))
  expect(new Set(onTypedIntent.mock.calls.map((c) => c[0]))).toEqual(new Set(['ATOMUSD']))
})

// (2026-12-24, the same board: 7 of 10 coins were still asked for 33 to 293 ms after Enter) THE PAIR'S ORIGIN GATE is open
// from the U of USD and is ONE gate to its last key. Mutation proofs (local): `g.open()` dropped -> red at atomu; the same
// pair given a new gate at every key -> red at the count of gates.
test('a coin is asked for at the U of USD, and its own next keys never start the wait again', async () => {
  __resetTickerUniverseForTests()
  localStorage.setItem('uct.typedOriginHold.measure', '9000,9000')   // only the pair's own rule can open a gate in this test
  try {
    globalThis.fetch = vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/api/ticker-universe') ? { v: 't', symbols: ['AAPL', 'ATOM', 'NVDA', 'NVDL'] } : { results: [], symbols: [] }) }))
    const onTypedIntent = vi.fn(), onTypedCandidates = vi.fn()
    render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={onTypedIntent} onTypedCandidates={onTypedCandidates} />)
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
    await waitFor(() => expect(isKnownTicker('NVDA')).toBe(true))
    const input = within(screen.getByRole('dialog')).getByPlaceholderText(/Search symbol/)
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const state = async (p) => Promise.race([p, wait(20).then(() => 'waiting')])
    const gates = () => [...onTypedIntent.mock.calls, ...onTypedCandidates.mock.calls].map((c) => c[1]?.originGate).filter(Boolean)
    fireEvent.change(input, { target: { value: 'nvd' } })
    await waitFor(() => expect(gates().length).toBeGreaterThan(0))
    const stock = gates()[0]
    expect(await state(stock), 'CONTROL: a stock prefix still waits for the text to hold').toBe('waiting')
    onTypedIntent.mockClear(); onTypedCandidates.mockClear()
    fireEvent.change(input, { target: { value: 'atomu' } })
    await waitFor(() => expect(onTypedCandidates).toHaveBeenCalled())
    expect(await state(stock), 'CONTROL: the stock text moved on').toBe(false)
    expect(await state(gates()[0])).toBe(true)
    for (const t of ['atomus', 'atomusd']) { fireEvent.change(input, { target: { value: t } }); await wait(100) }
    expect(new Set(gates()).size).toBe(1)
  } finally { localStorage.removeItem('uct.typedOriginHold.measure') }
})
