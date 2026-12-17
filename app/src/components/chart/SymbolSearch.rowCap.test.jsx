// ⚡ (2026-12-16, the slow-PC rig at ~4x CPU: a typed key cost ~110 ms of main thread, most of it the list's style and
// layout) A TYPED TEXT'S LIST RENDERS ITS FIRST TYPED_ROWS_FIRST ROWS AT THE KEYSTROKE, not all LOCAL_SUGGESTIONS_K (40):
// the box shows about nine. The rest are rendered when the member looks for them: a scroll of the list, or the highlight
// reaching the last row shown. An empty search's list is whole, and Enter still opens what it opened.
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch, { TYPED_ROWS_FIRST } from './SymbolSearch'
import { LOCAL_SUGGESTIONS_K } from './localSuggestions'
import { POPULAR_RESULTS } from './symbolSearchModel'
import { __resetTickerUniverseForTests } from '../../lib/tickerUniverse'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// G and 34 longer tickers that start with it (more than a keystroke renders, fewer than the local list's 40)
const G_SYMS = ['G', ...Array.from({ length: 34 }, (_, i) => `G${String.fromCharCode(65 + (i % 26))}${i >= 26 ? 'X' : ''}`)]
const UNIVERSE = { v: 't', symbols: [...G_SYMS, 'AAPL'], pop: [...G_SYMS, 'AAPL'].map((_, i) => i + 1) }

beforeEach(() => {
  vi.useFakeTimers()
  __resetTickerUniverseForTests()
  global.fetch = vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-universe/common') || u.startsWith('/api/ticker-universe/etfs')) return Promise.resolve({ ok: true, json: async () => ({ ready: false }) })
    if (u.startsWith('/api/ticker-universe')) return Promise.resolve({ ok: true, json: async () => UNIVERSE })
    // the search's own answer never lands here: the list on screen is the universe's
    if (u.startsWith('/api/ticker-search')) return new Promise(() => {})
    return Promise.resolve({ ok: true, json: async () => ({ symbols: [], results: [] }) })
  })
})
afterEach(() => { vi.useRealTimers() })

const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
const rowEls = () => [...within(screen.getByRole('dialog')).getAllByRole('button')].filter((b) => b.className.includes('resultRow'))
const list = () => rowEls()[0].parentElement

async function open(props = {}) {
  const onSymbolChange = vi.fn()
  render(<SymbolSearch sym="AAPL" onSymbolChange={onSymbolChange} onTypedIntent={vi.fn()} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await flush(5)   // the universe lands (fetched on open)
  return onSymbolChange
}

test('RC1 a typed text renders its first TYPED_ROWS_FIRST rows at the keystroke, not the whole list', async () => {
  expect(TYPED_ROWS_FIRST).toBeLessThan(LOCAL_SUGGESTIONS_K)
  expect(G_SYMS.length).toBeGreaterThan(TYPED_ROWS_FIRST)
  await open()
  fireEvent.change(input(), { target: { value: 'g' } })
  expect(rowEls()).toHaveLength(TYPED_ROWS_FIRST)
  // the typed text's own row leads, as ever (Enter opens it)
  expect(rowEls()[0].textContent).toContain('G')
})

test('RC2 a scroll of the list renders the rest (the same rows first, keyed as before)', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'g' } })
  const first = rowEls().slice(0, TYPED_ROWS_FIRST)
  fireEvent.scroll(list())
  expect(rowEls()).toHaveLength(G_SYMS.length)
  // the rows already on the page were kept (not remounted)
  first.forEach((el, i) => expect(rowEls()[i]).toBe(el))
  // ...and a new text renders its first rows again
  fireEvent.change(input(), { target: { value: 'ga' } })
  fireEvent.change(input(), { target: { value: 'g' } })
  expect(rowEls().length).toBe(G_SYMS.length)   // the text whose list was released stays whole
})

test('RC3 the arrow keys reaching the last row shown render the rest, so the next row can be highlighted', async () => {
  await open()
  fireEvent.change(input(), { target: { value: 'g' } })
  for (let i = 0; i < TYPED_ROWS_FIRST - 1; i++) fireEvent.keyDown(input(), { key: 'ArrowDown' })
  expect(rowEls()).toHaveLength(G_SYMS.length)
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  const active = rowEls().findIndex((b) => b.className.includes('resultActive'))
  expect(active).toBe(TYPED_ROWS_FIRST)
})

test('RC4 Enter opens the typed text, and an empty search lists its popular rows whole', async () => {
  const onSymbolChange = await open()
  expect(rowEls()).toHaveLength(POPULAR_RESULTS.length)
  fireEvent.change(input(), { target: { value: 'gb' } })
  fireEvent.keyDown(input(), { key: 'Enter' })
  expect(onSymbolChange).toHaveBeenCalledWith('GB')
})

test('RC5 the list lays out and paints inside its own box (the rows of a keystroke invalidate nothing outside it)', () => {
  const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'SymbolSearch.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = /\.resultList \{[^}]*\}/.exec(css)
  expect(block).not.toBeNull()
  expect(block[0]).toMatch(/contain:\s*layout paint\s*;/)
})
