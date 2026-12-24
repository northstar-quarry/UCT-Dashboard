// (2026-12-24, the owner's /charts board) The Crypto tab of the chart symbol search: it opens on the known coins, asks the
// server for crypto only, and Enter opens a COIN: "BTC" typed under Crypto is BTCUSD, never the fund whose ticker is BTC.
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { test, expect, vi, beforeEach } from 'vitest'
import SymbolSearch from './SymbolSearch'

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
