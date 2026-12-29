/**
 * A ticker's popup with the REAL chart in it (2026-12-28; TickerPopup.ahead.test.jsx has a stand-in): the real popup, ChartPane, StockChart and bar
 * store, on a page that warms no list. The device's copy is a stand-in that answers as the device's worker does, a little after it is asked; the
 * server answers nothing at all. The drawing library is a stand-in that keeps each chart's candles.
 *   D1 a ticker the mouse rested on, held by the device: the click draws the chart whole, from the device's copy, in its own work (the first popup
 *      of the page load); nothing about its candles changes afterwards. The hover asked the server for the two reads that
 *      chart makes, and the click sends neither again
 *   D2 the same for a mover whose ROW the mouse rested on, the pointer never having been on the ticker
 *   D2 CONTROL its switch off: the row's read is answered and saved in this browser, and the click sends it again all the same
 *   CONTROL its switch off: the same click has no candle to draw, and the hover's read went out for nothing
 * Mutation proof: the row's handler off, or its switch ignored -> D2, D2 CONTROL red; the hover's days not asked for -> D1 red; asked of the older module -> D1 red.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../testing/pinnedWallClock'
import { pricesIn } from '../testing/chartLibrary'
import { loadWithBarStore } from '../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
const dev = vi.hoisted(() => ({ rows: null, read: new Set(), LAG: 40 }))
vi.mock('lightweight-charts', async orig => (await import('../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../data/deviceStore/switch', async orig => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async orig => ({ ...(await orig()), deviceSource: () => {
  const copy = (s, tf) => (tf === 'D' && dev.rows[s] ? { rows: dev.rows[s], through: dev.rows[s].at(-1).t, savedAt: Date.now(), formingT: null } : null)
  return {
    peek: (s, tf) => (dev.read.has(`${s} ${tf}`) ? copy(s, tf) : null),
    read: (s, tf) => new Promise(r => setTimeout(() => { dev.read.add(`${s} ${tf}`); r(copy(s, tf)) }, dev.LAG)),
  }
} }))
vi.mock('../hooks/useTweetFeed', () => ({ default: () => ({ data: [] }) }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
// (the copies saved in this browser: a box both modules write and read)
const saved = vi.hoisted(() => new Map())
vi.mock('../utils/barsIDB', async orig => ({ ...(await orig()), idbPut: async () => {},
  idbGet: async (s, tf) => saved.get(`${s} ${tf}`) || null,
  idbPutMonotonic: async (s, tf, bars, o) => { if (!o?.segment) saved.set(`${s} ${tf}`, { bars, lastT: bars.at(-1).t, savedAt: Date.now() }); return bars } }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: () => {}, suspend: () => {} }) }))

const clock = pinWallClock('2026-11-14T15:00:00Z') // a Saturday: Friday's row is the newest there is
afterAll(() => clock.restore())
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const N = 1000, PRICE = { AMD: 90 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 13)); out.length < N; d.setUTCDate(d.getUTCDate() - 1)) if (d.getUTCDay() % 6) out.unshift({ t: d.getTime() / 1000, o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  return out
}
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
let M, asked, answers
const load = async off => {
  localStorage.clear()
  localStorage.setItem('barspack.version', 'x') // (a browser that has its packs: utils/prefetchBars.js holds the older reads until then)
  if (off) localStorage.setItem('uct.tickerPopup.warm', '0')
  M = await loadWithBarStore(true, async () => {
    const [popup, utils, ahead, movers] = await Promise.all([import('./TickerPopup'), import('../test-utils'), import('./popupAhead'), import('./MoversSidebar'), import('./chart/pane/ReadyChartPane').then(m => m.loadChartPane())])
    return { TickerPopup: popup.default, MoversSidebar: movers.default, renderWithProviders: utils.renderWithProviders, REST: ahead.POPUP_REST_MS }
  })
  expect(M.__barStore, 'the chart reads the bar store').toBe(true)
}
beforeEach(() => {
  asked = []; answers = false; saved.clear(); mouse(true); lib.charts.length = 0; dev.read.clear(); dev.rows = { AMD: days(PRICE.AMD) }
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u)
    if (/\/api\/bars/.test(url)) { asked.push(url); if (!answers || !/\/bars\/AMD/.test(url)) return new Promise(() => {}) }
    return { ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => (/\/api\/bars/.test(url) ? { symbol: 'AMD', tf: 'D', bars: days(PRICE.AMD).slice(-600) } : {}), text: async () => '{}' }
  })
})
afterEach(async () => { cleanup(); await wait(100); if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia; for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k] })

const open = () => {
  const { TickerPopup, renderWithProviders } = M
  renderWithProviders(<TickerPopup sym="AMD" />)
}
const chart = () => lib.charts.at(-1)
const path = u => u.replace(/^.*\/api/, '')
const OWN_TWO = [expect.stringMatching(/^\/bars-history\/AMD\?tf=D&(?!.*warm=1)/), expect.stringMatching(/^\/bars\/AMD\?tf=D&(?!.*warm=1)/)]

describe("a ticker's popup with its real chart, on a page that warms no list", () => {
  test('D1 the click draws it whole from the device', async () => {
    await load()
    open()
    fireEvent.mouseEnter(screen.getByTestId('ticker-AMD'))
    await wait(M.REST + dev.LAG + 200)
    expect(dev.read.has('AMD D'), "NON-VACUITY: the hover read the device's copy").toBe(true)
    expect(asked.map(path).sort(), "and asked the server for the chart's own two reads").toEqual(OWN_TWO)
    fireEvent.click(screen.getByTestId('ticker-AMD')) // (React's work of the click is done when this returns, and no timer or frame has run)
    expect(pricesIn(lib, document.body), 'drawn in the click').toEqual([PRICE.AMD])
    const first = chart().drawn.at(-1)
    expect(first.split(',').length, 'whole').toBe(N)
    await wait(1200)
    expect(new Set(chart().drawn.slice(chart().drawn.indexOf(first))).size, 'one paint').toBe(1)
    expect(asked.map(path).filter(p => /AMD\?tf=D/.test(p)).sort(), 'the click sends neither again').toEqual(OWN_TWO)
  }, 300_000)

  const rail = async () => {
    M.renderWithProviders(<M.MoversSidebar data={{ ripping: [{ sym: 'AMD', pct: '+1.00%' }], drilling: [] }} />)
    fireEvent.pointerEnter(screen.getByTestId('ticker-AMD')) // (the row hears the pointer, the ticker the mouse)
    await wait(M.REST + dev.LAG + 400)
  }
  const DAYS = '/bars/AMD?tf=D&bars=600'

  test("D2 a mover's row, rested on: its popup is drawn by the click", async () => {
    await load()
    await rail()
    expect(asked.map(path).sort()).toEqual(OWN_TWO)
    fireEvent.click(screen.getByTestId('ticker-AMD'))
    expect(pricesIn(lib, document.body)).toEqual([PRICE.AMD])
    await wait(1200)
    expect(asked.map(path).filter(p => p === DAYS).length, 'its days, once').toBeLessThanOrEqual(1)
  }, 300_000)

  test('CONTROL with its switch off the click has nothing to draw', async () => {
    await load(true)
    open()
    fireEvent.mouseEnter(screen.getByTestId('ticker-AMD'))
    await wait(1800)
    expect(dev.read.has('AMD D')).toBe(false)
    expect(asked.map(path), 'the read nobody takes').toEqual([expect.stringMatching(/^\/bars\/AMD\?tf=D&bars=\d+&warm=1$/)])
    fireEvent.click(screen.getByTestId('ticker-AMD'))
    expect(pricesIn(lib, document.body)).toEqual([])
    await waitFor(() => expect(pricesIn(lib, document.body)).toEqual([PRICE.AMD]), { timeout: 5000 })
  }, 300_000)

  // (last: its answered warms go on in the background, into whatever test came next)
  test("D2 CONTROL with the switch off the row's read is sent again by the click", async () => {
    answers = true
    await load(true)
    await rail()
    const sent = () => asked.map(path).filter(p => p === DAYS) // (this address alone: an earlier case's background warms go on into this one)
    expect(sent()).toEqual([DAYS])
    expect([...saved.keys()], 'NON-VACUITY: answered and saved').toContain('AMD D')
    fireEvent.click(screen.getByTestId('ticker-AMD'))
    expect(pricesIn(lib, document.body)).toEqual([])
    await waitFor(() => expect(sent()).toEqual([DAYS, DAYS]), { timeout: 5000 })
  }, 300_000)
})
