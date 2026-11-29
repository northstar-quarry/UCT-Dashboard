// ⭐⭐ (2026-11-28, the speed rig's search pass: 350-400 ms from a key to its suggestions) THE SUGGESTIONS ARE ON SCREEN
// IN THE KEYSTROKE'S OWN UPDATE, from this browser's ticker universe (localSuggestions.js). The server's answer, which
// still leaves after its 150 ms pause, only enriches them: it never moves the highlighted row, never takes a row away,
// and a failed answer leaves the list as it was. A chip that filters a type keeps the server-only list.
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const UNIVERSE = { v: 't', symbols: ['NVDA', 'NVO', 'NVMI', 'AAPL', 'GLDD'], pop: [1, 2, 3, 4, 5] }
let searches = []

beforeEach(() => {
  vi.useFakeTimers()
  __resetTickerUniverseForTests()
  searches = []
  global.fetch = vi.fn((url, opts = {}) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-universe/common') || u.startsWith('/api/ticker-universe/etfs')) return Promise.resolve({ ok: true, json: async () => ({ ready: false }) })
    if (u.startsWith('/api/ticker-universe')) return Promise.resolve({ ok: true, json: async () => UNIVERSE })
    if (!u.startsWith('/api/ticker-search')) return Promise.resolve({ ok: true, json: async () => ({ symbols: [], results: [] }) })
    return new Promise((resolve, reject) => {
      searches.push({
        q: new URL(u, 'http://x.test').searchParams.get('q'),
        answer: (results) => resolve({ ok: true, headers: { get: () => null }, json: async () => ({ results }) }),
        fail: (e) => reject(e),
      })
      opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  })
})
afterEach(() => { vi.useRealTimers() })

const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
/** The rows shown, in order: a ticker, or ">TEXT" for the "Go to" row. */
const rows = () => [...within(screen.getByRole('dialog')).getAllByRole('button')]
  .filter((b) => b.className.includes('resultRow'))
  .map((b) => (/^Go to /.test(b.textContent) ? `>${b.textContent.replace(/^Go to /, '')}` : b.querySelector('[class*="resultSym"]')?.textContent))
const active = () => {
  const b = [...within(screen.getByRole('dialog')).getAllByRole('button')].find((x) => x.className.includes('resultActive'))
  return b ? (b.querySelector('[class*="resultSym"]')?.textContent || b.textContent) : null
}

async function open(props = {}) {
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await flush(5)                                                       // the universe lands (fetched on open)
}

test('the suggestions are on screen in the keystroke\'s own update, before any answer', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'nv' } })               // no timer advanced, no answer
  expect(rows()).toEqual(['>NV', 'NVDA', 'NVO', 'NVMI'])                // NV is no ticker: "Go to NV" first
  expect(searches).toEqual([])                                         // the server has not even been asked yet
})

test('the answer fills in names and adds what the browser lacks; the "Go to" row (no exact ticker) stays row 0', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'nv' } })
  expect(active()).toBe('Go to NV')
  await flush(150)
  searches[0].answer([{ ticker: 'NVO', name: 'Novo Nordisk' }, { ticker: 'NVDA', name: 'NVIDIA' }, { ticker: 'NVDL', name: 'GraniteShares 2x NVDA' }])
  await flush(0)
  // row 0 stays the typed text's; below it the server's order, then the universe's rows it did not list (NVMI stays)
  expect(rows()).toEqual(['>NV', 'NVO', 'NVDA', 'NVDL', 'NVMI'])
  expect(active()).toBe('Go to NV')
  // (the name's matched letters are their own span: read the name element's whole text)
  expect(screen.getByText((_, el) => typeof el?.className === 'string' && el.className.includes('resultName') && el.textContent === 'NVIDIA')).toBeInTheDocument()
})

test('arrowed to a row, a late answer in another order leaves that row (and those above it) where they were', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'nv' } })
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  expect(active()).toBe('NVDA')
  await flush(150)
  searches[0].answer([{ ticker: 'NVMI', name: 'Nova' }, { ticker: 'NVO', name: 'Novo' }, { ticker: 'NVDA', name: 'NVIDIA' }])
  await flush(0)
  expect(rows().slice(0, 2)).toEqual(['>NV', 'NVDA'])
  expect(active()).toBe('NVDA')
})

test('a failed answer takes nothing off the screen', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'nv' } })
  await flush(150)
  searches[0].fail(new TypeError('Failed to fetch'))
  await flush(0)
  expect(rows()).toEqual(['>NV', 'NVDA', 'NVO', 'NVMI'])
})

// (review of #3159) ETF text that prefixes a stock: "Go to GLD" is row 0 before the answer (never GLDD, which Enter
// would not open), and the server's exact GLD takes row 0 when it lands
test('GLD typed, the universe holding GLDD and no GLD: Go to GLD first, then the server exact GLD first', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'gld' } })
  expect(rows()).toEqual(['>GLD', 'GLDD'])
  expect(active()).toBe('Go to GLD')
  await flush(150)
  searches[0].answer([{ ticker: 'GLDD', name: 'Great Lakes Dredge' }, { ticker: 'GLD', name: 'SPDR Gold Shares', type: 'etf' }])
  await flush(0)
  expect(rows()).toEqual(['GLD', 'GLDD'])
  expect(active()).toBe('GLD')
})

test('CONTROL: a type chip (Stocks) keeps the server-only list: the instant "Go to" row until the answer', async () => {
  await open()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stocks' }))
  fireEvent.change(input(), { target: { value: 'nv' } })
  expect(rows()).toEqual(['>NV'])
})

// (review of #3159) highlight == Enter on the server-only path too: a type chip's answer for NVD (no NVD ticker) keeps
// "Go to NVD" highlighted, never NVDA
test('a type chip: the answer lands under "Go to NVD" (highlighted), and Enter opens NVD', async () => {
  const onSymbolChange = vi.fn()
  await open({ onSymbolChange })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stocks' }))
  fireEvent.change(input(), { target: { value: 'nvd' } })
  await flush(150)
  searches[0].answer([{ ticker: 'NVDA', name: 'NVIDIA', type: 'stock' }])
  await flush(0)
  expect(rows()).toEqual(['>NVD', 'NVDA'])
  expect(active()).toBe('Go to NVD')
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('NVD')
})

test('CONTROL: a search that does not warm the typed symbol (no universe) keeps the instant row until the answer', async () => {
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await flush(5)
  fireEvent.change(input(), { target: { value: 'nv' } })
  expect(rows()).toEqual(['>NV'])
})

test('Enter still opens the typed text, not the top suggestion', async () => {
  const onSymbolChange = vi.fn()
  await open({ onSymbolChange })
  fireEvent.change(input(), { target: { value: 'nvd' } })
  expect(rows()[0]).toBe('>NVD')
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('NVD')
})
