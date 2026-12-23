// ⚡ (2026-12-22, the typed-switch rig at 3x CPU) A KEY TYPED IN THE SEARCH FIELD RENDERS AND COMMITS THE SEARCH ONCE: its rows are
// computed in the field's change handler (the same rows the results effect computes) and the effect, finding them, sets nothing.
//   K1 (red first) each key in the field: ONE commit, and the rows on screen are the text's rows (the universe's, "Go to" first
//      for text that is no ticker)
//   K2 the rows are the very rows the effect computes on its own: the same text reached another way (the imperative openWith,
//      which does not pass the field's handler) shows the same rows
//   K3 CONTROL: a ratio being typed, the Index chip, the empty text: the effect's own paths, unchanged (their rows)
//   K4 the same text again (a lower-case key of an upper-case text) sets nothing and leaves nothing for a later run: the
//      server's answer still merges, and a later chip change re-lists
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react'
import { Profiler, createRef } from 'react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { __resetTickerUniverseForTests } from '../../lib/tickerUniverse'

const UNIVERSE = { v: 't', symbols: ['NVDA', 'NVO', 'NVMI', 'AAPL', 'GLDD', 'QQQ', 'SPY'], pop: [1, 2, 3, 4, 5, 6, 7] }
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
      searches.push({ q: new URL(u, 'http://x.test').searchParams.get('q'), answer: (results) => resolve({ ok: true, headers: { get: () => null }, json: async () => ({ results }) }) })
      opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  })
})
afterEach(() => { vi.useRealTimers() })

const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
const rows = () => [...within(screen.getByRole('dialog')).getAllByRole('button')]
  .filter((b) => b.className.includes('resultRow'))
  .map((b) => (/^Go to /.test(b.textContent) ? `>${b.textContent.replace(/^Go to /, '')}` : b.querySelector('[class*="resultSym"]')?.textContent))

async function open() {
  const commits = { n: 0 }
  const ref = createRef()
  render(<Profiler id="ss" onRender={() => { commits.n++ }}><SymbolSearch ref={ref} sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} /></Profiler>)
  fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
  await flush(5)
  return { commits, ref }
}
/** one key in the field: its commits, counted from the key to the end of its task (no timer advanced) */
const key = (c, value) => { c.n = 0; fireEvent.change(input(), { target: { value } }); return c.n }

test('K1 each key in the field: one commit, the text\'s rows', async () => {
  const { commits } = await open()
  expect(key(commits, 'n')).toBe(1)
  expect(rows()).toEqual(['>N', 'NVDA', 'NVO', 'NVMI'])
  expect(key(commits, 'nv')).toBe(1)
  expect(rows()).toEqual(['>NV', 'NVDA', 'NVO', 'NVMI'])
  expect(key(commits, 'nvd')).toBe(1)
  expect(rows()).toEqual(['>NVD', 'NVDA'])
  expect(key(commits, 'nvda')).toBe(1)
  expect(rows()).toEqual(['NVDA'])
  expect(key(commits, 'zzq')).toBe(1)
  expect(rows(), 'nothing in the universe starts with it: the "Go to" row alone').toEqual(['>ZZQ'])
})

test('K2 the same rows the effect computes for the same text reached another way', async () => {
  const { commits } = await open()
  key(commits, 'nv')
  const viaField = rows()
  cleanup()
  // a fresh search opened WITH the text (the chart's type-to-search door): the effect's own path, no field handler
  const ref = createRef()
  render(<SymbolSearch ref={ref} sym="AAPL" onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} />)
  act(() => { ref.current.openWith('NV') })
  await flush(5)
  expect(input().value).toBe('NV')
  expect(rows()).toEqual(viaField)
  expect(viaField).toEqual(['>NV', 'NVDA', 'NVO', 'NVMI'])
})

test('K3 CONTROL: a ratio being typed, the Index chip and the empty text keep the effect\'s own rows', async () => {
  const { commits } = await open()
  key(commits, 'qqq/')
  await flush(0)
  const ratioRows = rows()
  expect(ratioRows.length).toBeGreaterThan(0)
  expect(ratioRows.every((r) => !/^>QQQ\/$/.test(r || ''))).toBe(true)
  key(commits, '')
  await flush(0)
  expect(rows().length, 'the popular list').toBeGreaterThan(3)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Indices' }))
  await flush(0)
  key(commits, 's')
  await flush(0)
  expect(rows().every((r) => r && !r.startsWith('>')), 'the index list, filtered: never the universe\'s "Go to"').toBe(true)
})

test('K4 the same text again leaves nothing behind: a later run of the effect on that text (the breadth list landing) lists it afresh', async () => {
  // the breadth catalogue answers only when told (its landing re-runs the results effect on the same text and chip)
  let landBreadth = null
  const base = global.fetch
  global.fetch = vi.fn((url, opts) => (String(url).startsWith('/api/breadth-symbols')
    ? new Promise((resolve) => { landBreadth = () => resolve({ ok: true, json: async () => ({ symbols: [], display_symbols: {} }) }) })
    : base(url, opts)))
  const { commits } = await open()
  key(commits, 'NV')
  key(commits, 'nv')                               // the same text in another case: no change of text
  await flush(150)                                 // the search's own pause: it asks the server
  const s = searches.find((x) => x.q === 'NV')
  expect(s, 'the server was asked for NV').toBeTruthy()
  await act(async () => { s.answer([{ ticker: 'NVDA', name: 'NVIDIA Corp' }, { ticker: 'NVDS', name: 'Some ETF' }]); await vi.advanceTimersByTimeAsync(0) })
  expect(rows()).toEqual(['>NV', 'NVDA', 'NVDS', 'NVO', 'NVMI'])
  expect(typeof landBreadth).toBe('function')
  await act(async () => { landBreadth(); await vi.advanceTimersByTimeAsync(0) })
  // the effect ran again for NV (as it always has when the catalogue lands): the universe's rows, listed afresh
  expect(rows()).toEqual(['>NV', 'NVDA', 'NVO', 'NVMI'])
})
