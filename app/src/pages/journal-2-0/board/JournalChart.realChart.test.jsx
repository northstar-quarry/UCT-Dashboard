/**
 * A Journal board's chart, the REAL one (board/JournalChart.jsx, 2026-12-29): the Charts board's own widget, double buffer and bar store, following the
 * trade that is clicked. The drawing library is a stand-in that keeps each chart's candles.
 *   J1 the toolbar hidden, and every indicator hidden, stay so on the next trade's chart and on the one after, whichever of its two charts shows it
 * Mutation proof: the widget's two layers without its choices (pages/charts/widgets/ChartWidget.jsx) -> J1 red.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { hiddenIn, pricesIn } from '../../../testing/chartLibrary'
import { loadWithBarStore } from '../../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../../../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { SPY: 500, AMD: 90, ARM: 85, AVGO: 70 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
let M
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [chart, link, auth, nf, dbm] = await Promise.all([import('./JournalChart'), import('../lib/boardChart'), import('../../../context/AuthContext'),
      import('../../../components/chart/neighborFrames'), import('../../../components/chart/doubleBuffer')])
    return { JournalChart: chart.default, ...link, AuthContext: auth.AuthContext, nf, dbm }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  localStorage.clear(); lib.charts.length = 0
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests()
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    return answer(t ? { ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false } : /\/api\/j2\/positions/.test(url) ? { positions: [] } : {})
  })
})
afterEach(async () => { await wait(600); cleanup(); for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k] })

const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const front = () => layer('front') || screen.getByTestId('journal-chart')
const shows = t => waitFor(() => expect(pricesIn(lib, front())).toEqual([PRICE[t]]), { timeout: 20000 })
const button = name => [...front().querySelectorAll('button')].filter(b => b.getAttribute('aria-label') === name).length

test('J1 what the member hid on a trade\'s chart stays hidden on the next two', async () => {
  const { JournalChart, BoardChartContext, createPickStore, AuthContext } = M
  const store = createPickStore()
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' }, isPaid: true }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <BoardChartContext.Provider value={{ store, follows: true }}><JournalChart id="c1" /></BoardChartContext.Provider></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await shows('SPY')
  await wait(1000)
  expect([button('Hide toolbar'), hiddenIn(lib, front())], 'NON-VACUITY: a toolbar, and nothing hidden').toEqual([1, 0])
  fireEvent.click([...front().querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Hide toolbar'))
  fireEvent.keyDown(document.body, { key: 'I', code: 'KeyI', altKey: true, shiftKey: true })
  await wait(400)
  const both = () => [button('Hide toolbar'), button('Show toolbar'), hiddenIn(lib, front()) > 0]
  expect(both()).toEqual([0, 1, true])
  for (const [id, t] of ['AMD', 'ARM', 'AVGO'].entries()) {
    act(() => { store.pick({ sym: t, id }) })
    await shows(t)
    expect(both(), `${t}, as it is shown`).toEqual([0, 1, true])
    await wait(1000)
    expect(both(), t).toEqual([0, 1, true])
  }
}, 120000)
