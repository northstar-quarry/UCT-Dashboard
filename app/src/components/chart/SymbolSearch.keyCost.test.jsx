// ⚡ (2026-12-08, KEY COST on the owner's board: keydown p50 32 ms, 473 of ~500 typed keys over a frame) A KEYSTROKE IN
// THE CHART'S SYMBOL SEARCH RENDERS AND COMMITS THE DIALOG ONCE. The rows the text shows at once (this browser's
// universe, localSuggestions.js; the "Go to" row; the chips' own lists) are derived in the keystroke's render: they were
// set from an effect, so each key committed the dialog twice (the new text over the old rows, then the new rows), and a
// search opened by a typed letter first mounted the last session's rows, then swapped them.
//   K1 a typed letter: ONE commit of the search per keystroke (React Profiler), for every key of many tickers
//   K2 a search opened by a letter typed on the chart (openWith), after an earlier session's rows: ONE commit
//   K3 the rows are unchanged: on a 12,000-symbol universe, after every key the rows on screen are exactly
//      localSuggestionRows(text) (the list the effect used to set), the highlight on row 0, and Enter opens the typed text
//   K4 the highlight still belongs to ONE list: arrowed to row 2, the next key puts it back on row 0
// Mutation proof: the instant rows set from an effect again (the 2026-12-07 SymbolSearch.jsx) -> K1 and K2 red
// (2 commits a key); K3 / K4 stay green there (the same rows: the change is cost, not behaviour).
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react'
import { Profiler, createRef } from 'react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import { localSuggestionRows } from './localSuggestions'
import { historyScore } from '../../lib/typedHistory'
import { __resetTickerUniverseForTests, ensureTickerUniverse } from '../../lib/tickerUniverse'

// a universe the size of production's (~3,600 ranked + ~8,500 more): every 2-4 letter A-Z name from a fixed generator
function universe() {
  const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const out = new Set()
  let s = 11
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
  while (out.size < 12000) {
    const n = 1 + Math.floor(r() * 4)
    let t = ''
    for (let i = 0; i < n; i++) t += L[Math.floor(r() * 26)]
    out.add(t)
  }
  const symbols = [...out]
  return { v: 'kc', symbols, pop: symbols.map((_, i) => i + 1) }
}
const U = universe()

beforeEach(async () => {
  vi.useFakeTimers()
  __resetTickerUniverseForTests()
  global.fetch = vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-universe/')) return Promise.resolve({ ok: true, json: async () => ({ ready: false }) })
    if (u.startsWith('/api/ticker-universe')) return Promise.resolve({ ok: true, json: async () => U })
    if (u.startsWith('/api/ticker-search')) return new Promise(() => {})   // never answers: the instant rows alone
    return Promise.resolve({ ok: true, json: async () => ({ symbols: [], results: [] }) })
  })
  await ensureTickerUniverse()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
const rows = () => [...within(screen.getByRole('dialog')).getAllByRole('button')]
  .filter((b) => b.className.includes('resultRow'))
  .map((b) => (/^Go to /.test(b.textContent) ? `>${b.textContent.replace(/^Go to /, '')}` : b.querySelector('[class*="resultSym"]')?.textContent))
const active = () => [...within(screen.getByRole('dialog')).getAllByRole('button')].filter((b) => b.className.includes('resultRow')).findIndex((b) => b.className.includes('resultActive'))
const expected = (text) => (localSuggestionRows(text, { score: historyScore }) || [{ ticker: text, _typed: true }]).map((r) => (r._typed ? `>${r.ticker}` : r.ticker))

function mount() {
  let commits = 0
  const ref = createRef()
  const onSymbolChange = vi.fn()
  render(
    <Profiler id="search" onRender={() => { commits++ }}>
      <SymbolSearch ref={ref} sym="AAPL" onSymbolChange={onSymbolChange} onTypedIntent={() => {}} onTypedCandidates={() => {}} onTypedLocal={() => {}} />
    </Profiler>)
  return { ref, onSymbolChange, commits: () => commits, reset: () => { commits = 0 } }
}

const TICKERS = U.symbols.filter((t) => t.length >= 3).slice(0, 25)

test('K1 a typed letter commits the search ONCE per keystroke', async () => {
  const m = mount()
  const per = []
  for (const t of TICKERS) {
    act(() => { m.ref.current.openWith(t[0]) })
    await flush(0)
    for (let i = 2; i <= t.length; i++) {
      await flush(35)
      m.reset()
      fireEvent.change(input(), { target: { value: t.slice(0, i) } })
      per.push(m.commits())
    }
    fireEvent.keyDown(input(), { key: 'Escape' })
    await flush(50)
  }
  expect(per.length).toBeGreaterThan(40)
  expect(Math.max(...per), `commits per keystroke: ${per.join(',')}`).toBe(1)
})

test('K2 a search opened by a letter typed on the chart, after an earlier session, commits ONCE', async () => {
  const m = mount()
  const per = []
  for (const t of TICKERS.slice(0, 10)) {
    m.reset()
    act(() => { m.ref.current.openWith(t[0]) })
    per.push(m.commits())
    await flush(0)
    fireEvent.change(input(), { target: { value: t } })   // this session's rows: the next open's "earlier rows"
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush(600)                                     // the close after the frame (rAF + timeout)
    expect(screen.queryByRole('dialog')).toBeNull()
  }
  expect(Math.max(...per), `commits per open: ${per.join(',')}`).toBe(1)
})

test('K3 the rows after every key are exactly the universe\'s instant list, the highlight on row 0, Enter opens the text', async () => {
  const m = mount()
  let n = 0
  for (const t of TICKERS) {
    act(() => { m.ref.current.openWith(t[0]) })
    expect(rows()).toEqual(expected(t[0]))
    for (let i = 2; i <= t.length; i++) {
      fireEvent.change(input(), { target: { value: t.slice(0, i) } })
      expect(rows()).toEqual(expected(t.slice(0, i)))
      expect(active()).toBe(0)
      n++
    }
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(m.onSymbolChange).toHaveBeenLastCalledWith(t)
    await flush(600)
  }
  expect(n).toBeGreaterThan(40)
})

test('K4 arrowed to row 2, the next key puts the highlight back on row 0 of the new list', async () => {
  const m = mount()
  const t = TICKERS.find((x) => expected(x.slice(0, 2)).length >= 4 && expected(x.slice(0, 3)).length >= 2)
  act(() => { m.ref.current.openWith(t[0]) })
  fireEvent.change(input(), { target: { value: t.slice(0, 2) } })
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  fireEvent.keyDown(input(), { key: 'ArrowDown' })
  expect(active()).toBe(2)
  fireEvent.change(input(), { target: { value: t.slice(0, 3) } })
  expect(active()).toBe(0)
  expect(rows()).toEqual(expected(t.slice(0, 3)))
})
