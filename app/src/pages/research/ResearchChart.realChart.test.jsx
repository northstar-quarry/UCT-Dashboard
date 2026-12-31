/**
 * The research page with its REAL chart (ResearchChart.jsx, 2026-12-28): the real page, header search, ChartPane, double buffer and bar store. The
 * drawing library is a stand-in that keeps each chart's candles. A "frame" is where the browser would paint: after the key's own task.
 *   B1 a ticker typed in the header is drawn while it is typed: Enter flips to it in its own task, whole, one paint, with the page's address
 *      still to come; the page follows, and so does Back
 *   B2 a pick before its drawing is up is an ordinary switch, and the page still follows
 *   B3 another tab open (no chart): the address changes in Enter's own task, as before
 *   B4 its switch off, a metered line, or no mouse (a phone): the code for two is not loaded, one chart that follows the page, nothing read ahead of Enter
 *   B5 every indicator hidden (Alt+Shift+I) on one ticker is hidden on the next and on the one after
 * Mutation proof: the header without its typed doors -> B1 red; the pick not handed to the chart -> B1 red; `arrived()` never called -> B1 red (Back);
 * `heard()` ignored -> B3 red; the switch, the line, the mouse not asked -> B4 red; the layers without the
 * widget's choices (chart/useSoloLayers.jsx) -> B5 red.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { hiddenIn, pricesIn } from '../../testing/chartLibrary'
import { loadWithBarStore } from '../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false }) }))
vi.mock('../../components/mobile/StockContext', () => ({ default: () => null }))

const two = { loaded: 0 }
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { NVDA: 100, AMD: 90, SPY: 500 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
let M, asked
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); lib.charts.length = 0; asked = []; two.loaded = 0; mouse(true)
  // (registered again for each page load: a `vi.mock` factory's answer outlives the module reset, and the next page would get the last one's chart)
  vi.doMock('./ResearchChart', async orig => { two.loaded += 1; return await orig() })
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    asked.push(url)
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    return answer(t ? { ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false } : {})
  })
})
afterEach(async () => {
  await wait(600); cleanup(); delete navigator.connection; if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia
  for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k]
})
/** The page, a new load of it (its switch and its line are read once). */
const open = async (path = '/research/NVDA', prepare = () => {}) => {
  prepare()
  M = await loadWithBarStore(true, async () => {
    const [page, auth, nf, dbm] = await Promise.all([import('./ResearchPage'), import('../../context/AuthContext'), import('../../components/chart/neighborFrames'), import('../../components/chart/doubleBuffer')])
    return { Page: page.default, AuthContext: auth.AuthContext, nf, dbm }
  })
  M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true)
  const Where = () => { const go = useNavigate(); return <button data-testid="where" onClick={() => go(-1)}>{useLocation().pathname}</button> }
  const { Page, AuthContext } = M
  render(<MemoryRouter initialEntries={[path]}><AuthContext.Provider value={{ user: { id: 'member-a' }, isPaid: true }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <Where /><Routes><Route path="/research/:sym" element={<Page />} /></Routes></SWRConfig></AuthContext.Provider></MemoryRouter>)
}
const where = () => screen.getByTestId('where').textContent
const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const pricesOf = el => (el ? pricesIn(lib, el) : [])
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const bars = () => [...new Set(asked.map(u => /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(u)?.[1]).filter(Boolean))]
const field = () => screen.getByLabelText('Search symbol or company')
const type = async t => {
  fireEvent.click(screen.getByRole('button', { name: /click to search a different ticker/ }))
  fireEvent.change(field(), { target: { value: t } })
}
const enter = () => fireEvent.keyDown(field(), { key: 'Enter' }) // (React's work of the event is done when this returns, and no timer or frame has run)
const hideOrShowAll = async () => { fireEvent.keyDown(document.body, { key: 'I', code: 'KeyI', altKey: true, shiftKey: true }); await wait(400) }
const hidden = () => hiddenIn(lib, layer('front'))

describe('the research page with its real chart', () => {
  test('B1 a typed ticker is on screen in its Enter', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await waitFor(() => expect(pricesOf(layer('shadow')), 'built ahead, on a ticker nobody named').toEqual([PRICE.SPY]), { timeout: 15000 })
    await wait(1500)
    const ahead = asked.filter(u => /SPY/.test(u)).map(u => u.replace(/\?.*/, '')).sort()
    const charts = lib.charts.length
    await type('AMD')
    await waitFor(() => expect(pricesOf(layer('shadow')), `drawn while it is typed, ${why()}`).toEqual([PRICE.AMD]), { timeout: 15000 })
    await wait(500)
    const prepared = layer('shadow'), was = stats().flips
    enter()
    expect([layer('front') === prepared, pricesOf(layer('front')), stats().flips - was, where()], why()).toEqual([true, [PRICE.AMD], 1, '/research/NVDA'])
    const shown = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), drew = shown.drawn.length
    await wait(1500)
    expect(where()).toBe('/research/AMD')
    expect([pricesOf(layer('front')), new Set(shown.drawn.slice(drew - 1)).size, stats().flips - was, lib.charts.length], 'one paint, no other chart').toEqual([[PRICE.AMD], 1, 1, charts])
    expect(two.loaded, 'NON-VACUITY: the code for two is counted').toBe(1)
    fireEvent.click(screen.getByTestId('where')) // Back
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 15000 })
    expect(where()).toBe('/research/NVDA')
    expect([...new Set(ahead)], "what the hidden chart's own ticker asks for: its days, its facts, its price").toEqual(['/api/bars-history/SPY', '/api/bars/SPY', '/api/delisted/SPY', '/api/live-prices', '/api/ticker-ipo/SPY', '/api/ticker-meta/SPY'])
  }, 300_000)

  test('B5 every indicator hidden stays hidden on the next two tickers', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('shadow'))).toEqual([PRICE.SPY]), { timeout: 30000 })
    expect(hidden()).toBe(0)
    await hideOrShowAll()
    expect(hidden(), 'NON-VACUITY: the key hides them').toBeGreaterThan(0)
    for (const t of ['AMD', 'NVDA']) {
      const was = stats().flips
      await type(t)
      await waitFor(() => expect(pricesOf(layer('shadow')), `drawn while it is typed, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
      await wait(500)
      enter()
      expect([pricesOf(layer('front')), stats().flips - was], why()).toEqual([[PRICE[t]], 1])
      expect(hidden(), t).toBeGreaterThan(0)
      await wait(1500)
      expect([where(), hidden() > 0]).toEqual([`/research/${t}`, true])
    }
  }, 300_000)

  test('B2 Enter before the drawing is up', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await type('AMD'); enter()
    await waitFor(() => expect([pricesOf(layer('front')), where()]).toEqual([[PRICE.AMD], '/research/AMD']), { timeout: 15000 })
  }, 300_000)

  test('B3 with no chart on the page the address changes at once', async () => {
    await open('/research/NVDA?section=news')
    await screen.findByRole('button', { name: /click to search a different ticker/ }, { timeout: 30000 })
    await type('AMD'); enter()
    expect(where()).toBe('/research/AMD')
  }, 300_000)

  test.each([['its switch off', () => localStorage.setItem('uct.listPress.research', '0')],
    ['a metered line', () => Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })],
    ['no mouse', () => mouse(false)]])('B4 %s: one chart, and nothing ahead of Enter', async (_name, prepare) => {
    await open('/research/NVDA', prepare)
    await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.NVDA]), { timeout: 30000 })
    await type('AMD')
    await wait(1500)
    expect([layer('front'), bars(), two.loaded]).toEqual([null, ['NVDA'], 0])
    enter()
    expect(where()).toBe('/research/AMD')
    await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.AMD]), { timeout: 15000 })
  }, 300_000)
})
