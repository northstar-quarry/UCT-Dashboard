// ⚡ (2026-12-01, the owner board's scoreboard 46714318726: a search keystroke set an <img src> per row, 339 ms over 165
// keystrokes) a result row is keyed by what it is: as the text narrows the universe's rows, a row that stays (moving up
// a place) is the SAME element, so its logo is not mounted again
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const UNIVERSE = { v: 't', symbols: ['NVDA', 'NVO', 'NVMI', 'NKE', 'AAPL'], pop: [1, 2, 3, 4, 5] }
beforeEach(() => {
  vi.useFakeTimers()
  __resetTickerUniverseForTests()
  global.fetch = vi.fn((url, opts = {}) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-universe/common') || u.startsWith('/api/ticker-universe/etfs')) return Promise.resolve({ ok: true, json: async () => ({ ready: false }) })
    if (u.startsWith('/api/ticker-universe')) return Promise.resolve({ ok: true, json: async () => UNIVERSE })
    if (!u.startsWith('/api/ticker-search')) return Promise.resolve({ ok: true, json: async () => ({ symbols: [], results: [] }) })
    return new Promise((_resolve, reject) => { opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))) })
  })
})
afterEach(() => { vi.useRealTimers() })
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
const rowEls = () => [...within(screen.getByRole('dialog')).getAllByRole('button')].filter((b) => b.className.includes('resultRow'))
const symOf = (b) => b.querySelector('[class*="resultSym"]')?.textContent || b.textContent

test('a row that stays as the text narrows is the same element', async () => {
  render(<SymbolSearch sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await flush(5)
  fireEvent.change(input(), { target: { value: 'N' } })
  await flush(10)
  const before = new Map(rowEls().map((b) => [symOf(b), b]))
  expect(before.has('NVMI'), `NON-VACUITY: ${[...before.keys()]}`).toBe(true)
  fireEvent.change(input(), { target: { value: 'NVM' } })
  await flush(10)
  const after = rowEls()
  const nvmi = after.find((b) => symOf(b) === 'NVMI')
  expect(nvmi, `rows ${after.map(symOf)}`).toBeTruthy()
  expect(after.indexOf(nvmi), 'NON-VACUITY: the row moved').not.toBe([...before.keys()].indexOf('NVMI'))
  expect(nvmi).toBe(before.get('NVMI'))
})
