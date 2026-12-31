// (2026-12-31) THE SEARCH OF A CHART THAT TAKES TYPED LETTERS HAS ITS LISTS ASKED FOR AHEAD (lib/searchListsAhead.js); any other
// search (Fundamentals, an indicator board, Watchlists: no `onTypedIntent`) asks for nothing.
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react'
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import SymbolSearch from './SymbolSearch'
import useTickerSuggest from '../../hooks/useTickerSuggest'
import { AHEAD_AFTER_MS, AHEAD_QUIET_MS, __resetSearchListsAheadForTests } from '../../lib/searchListsAhead'
import { __resetTickerUniverseForTests, isKnownTicker } from '../../lib/tickerUniverse'
import { markFirstChartPaint, __resetFirstChartPaint } from '../../lib/firstChartPaint'
import { __resetPressClockForTests } from '../../lib/pressClock'

const BODY = { '/api/ticker-universe': { v: 1, symbols: ['NVDA'], pop: [1] }, '/api/ticker-universe/common-stocks': { ready: true, rows: ['TINY'] }, '/api/ticker-universe/etfs': { ready: true, rows: ['GLD'] } }
let asked, delay
const lists = () => asked.filter((u) => u.includes('/api/ticker-universe')).sort()
const reset = () => { __resetSearchListsAheadForTests(); __resetTickerUniverseForTests(); __resetFirstChartPaint(); __resetPressClockForTests() }
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', (fn) => setTimeout(fn, 1))
  reset(); asked = []; delay = 0
  vi.stubGlobal('fetch', vi.fn(async (url) => { asked.push(String(url)); const b = BODY[url] || { symbols: [], results: [] }; if (delay) await new Promise((go) => { setTimeout(go, delay) }); return { ok: true, text: async () => JSON.stringify(b), json: async () => b } }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); reset() })

test('a chart\'s search: held before the first letter; the search that opens asks for nothing', async () => {
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} onTypedIntent={() => {}} />)
  await wait(5000)
  expect(lists(), 'before the chart').toEqual([])
  markFirstChartPaint()
  await wait(AHEAD_AFTER_MS + 500)
  expect(lists()).toEqual(Object.keys(BODY).sort())
  expect(['NVDA', 'TINY', 'GLD'].map(isKnownTicker)).toEqual([true, true, true])
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search symbol or company' }), { target: { value: 'nv' } })
  await wait(500)
  expect(lists().length).toBe(3)
})

test('opened before that: asked at once, as before', async () => {
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} onTypedIntent={() => {}} />)
  markFirstChartPaint()
  await wait(500)
  fireEvent.pointerDown(document.body)
  fireEvent.click(screen.getByRole('button', { name: /SPY/ }))
  await wait(0)
  expect(lists()).toEqual(['/api/ticker-universe', '/api/ticker-universe/common-stocks'])
  expect(isKnownTicker('NVDA')).toBe(true)
  await wait(AHEAD_AFTER_MS + AHEAD_QUIET_MS)
  expect(lists(), 'the third follows in a calm moment, none twice').toEqual(Object.keys(BODY).sort())
})

// (review of #7058, N1 and N2) the answer is here and waits for a calm moment, a press having come in between; what opens takes it now
test.each([
  ['the chart\'s search, opened by a click', () => fireEvent.click(screen.getByRole('button', { name: /SPY/ }))],
  ['the watchlist\'s add menu', () => renderHook(() => useTickerSuggest('', { enabled: true, likeSymbolSearch: true }))],
])('%s: the answer that waits is taken at once', async (_n, open) => {
  delay = 100
  render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} onTypedIntent={() => {}} />)
  markFirstChartPaint()
  await wait(AHEAD_AFTER_MS + 5)
  expect(lists()).toEqual(['/api/ticker-universe'])
  fireEvent.pointerDown(document.body)
  await wait(delay + 100)
  expect(isKnownTicker('NVDA'), 'parsed during a press').toBe(null)
  open()
  await wait(0)
  expect(isKnownTicker('NVDA')).toBe(true)
})

test.each([['a search that takes no typed letters', false], ['a chart closed again', true]])('%s: nothing', async (_n, typed) => {
  const view = render(<SymbolSearch sym="SPY" onSymbolChange={() => {}} {...(typed ? { onTypedIntent: () => {} } : {})} />)
  markFirstChartPaint()
  await wait(500)
  if (typed) view.unmount()
  await wait(60_000)
  expect(lists()).toEqual([])
})
