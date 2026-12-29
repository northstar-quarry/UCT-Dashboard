/**
 * The dark pool page with the REAL chart in its rows (2026-12-28; DarkPool.ahead.test.jsx has a stand-in): the real page, ChartPane, StockChart and
 * bar store. Only the drawing library is a stand-in, one that keeps each chart's candles.
 *   C1 a row the mouse rested on opens with its candles in the click's own work, from the days the rest asked for: every answer of the
 *      server after the click is held back here, and nothing is missing from the chart; and those candles stay as they are, one paint
 *   CONTROL its switch off: the same click has no candle to show until the server answers
 * Mutation proof: `rowPointer` not handed to the page -> C1 red.
 */
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../testing/pinnedWallClock'
import { pricesIn } from '../testing/chartLibrary'
import { loadWithBarStore } from '../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../components/TickerPopup', () => ({ default: ({ sym, children }) => <span>{children || sym}</span> }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
const PRICE = { NVDA: 100, AMD: 90 }
const item = t => ({ t, cat: 'Large Cap', last: PRICE[t], lo: 95, hi: 105, bigPrint: 98, bigPrintN: 9e7, n: 5e9, c: 12, days: 3, pos: 'above', pct: 2, top5: [], prices: [], w: [], signals: [] })
const PAGE = {
  dates: ['2026-11-09'], allItems: [item('NVDA'), item('AMD')], categories: [{ name: 'Large Cap', desc: '', items: [item('NVDA'), item('AMD')], count: 2, totalNotional: 1e10 }],
  above: [item('NVDA'), item('AMD')], below: [], unusual: [], phantom: [], options: [], alpha: [], themes: [],
  meta: { tradingDays: 1, totalTrades: 10, totalTickers: 2, totalNotional: 1e10, dateRange: 'Nov 9' },
}

let M, held = null, asked = []
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [page, auth, sw, rows] = await Promise.all([import('./DarkPool'), import('../context/AuthContext'), import('../components/chart/listPressSwitch'), import('../components/chart/useRowAsk'), import('../components/chart/pane/ChartPane')])
    return { DarkPool: page.default, AuthContext: auth.AuthContext, sw, WARM: rows.ROW_HOVER_WARM_MS }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the chart reads the bar store').toBe(true)
  held = null; asked = []; lib.charts.length = 0
  window.matchMedia = q => ({ matches: q.includes('hover'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  window.requestIdleCallback = cb => setTimeout(() => cb({ timeRemaining: () => 50, didTimeout: false }), 0)
  window.cancelIdleCallback = clearTimeout
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (url.startsWith('/api/darkpool/aggregated')) return answer(PAGE)
    if (held) await held.promise
    if (t) { asked.push(t); return answer({ ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false }) }
    return answer(url.includes('ticker-detail') ? { prints: [] } : {})
  })
})
afterEach(async () => {
  held?.go(); await wait(600); cleanup(); vi.restoreAllMocks(); M.sw.__setListPressForTests('darkpool', null)
  delete window.requestIdleCallback; delete window.cancelIdleCallback; delete window.matchMedia
  for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k]
})

const open = async () => {
  const { DarkPool, AuthContext } = M
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><DarkPool /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await screen.findByText('DARK POOL SCANNER')
  fireEvent.click(screen.getByRole('button', { name: /Above Zone/ }))
  await wait(100)
}
const rowOf = t => screen.getAllByTitle(/^Click to/).find(r => r.textContent.includes(t))
const rest = async t => {
  const el = rowOf(t), e = createEvent.pointerOver(el, { bubbles: true, clientX: 40, clientY: 40 })
  if (e.pointerType !== 'mouse') Object.defineProperty(e, 'pointerType', { value: 'mouse' })
  act(() => { fireEvent(el, e) })
  await wait(M.WARM + 400)
}
const holdServer = () => { let go; const promise = new Promise(r => { go = r }); held = { promise, go } }
const shown = () => pricesIn(lib, document.body)

describe('a dark pool row with its real chart', () => {
  test('C1 a row the mouse rested on opens whole, in the click, with nothing more from the server', async () => {
    await open()
    await rest('AMD')
    expect(asked.length, 'NON-VACUITY: the rest asked for its days').toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set(['AMD']))
    holdServer()
    fireEvent.click(rowOf('AMD'))
    await waitFor(() => expect(shown()).toEqual([PRICE.AMD]), { timeout: 3000 })
    const chart = lib.charts.at(-1), first = chart.drawn.at(-1)
    expect(first.split(',').length, 'the whole answer, not a first piece of it').toBe(1000)
    held.go(); held = null
    await wait(1500)
    expect(new Set(chart.drawn.slice(chart.drawn.indexOf(first))).size, 'the candles changed after they were first shown').toBe(1)
  }, 60000)

  test('CONTROL with its switch off the same click waits for the server', async () => {
    M.sw.__setListPressForTests('darkpool', false)
    await open()
    await rest('NVDA')
    expect(asked).toEqual([])
    holdServer()
    fireEvent.click(rowOf('NVDA'))
    await wait(1500)
    expect(shown()).toEqual([])
    held.go(); held = null
    await waitFor(() => expect(shown()).toEqual([PRICE.NVDA]), { timeout: 5000 })
  }, 60000)
})
