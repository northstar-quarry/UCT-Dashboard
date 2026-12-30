/**
 * A Journal board's trades with the REAL chart beside them (2026-12-30; journalRows.test.jsx has a stand-in): the real list, chart card, ChartWidget,
 * ChartPane, StockChart, double buffer and bar store. The drawing library is a stand-in that keeps each chart's candles and price lines.
 * A "picture" is all a trade puts on its chart: the candles, its lines, the candle of its day. A frame is where the browser would paint: after the click's
 * own task.
 *   R1 a click on a trade the mouse rested on is a flip in the click's own task, and that frame has the whole picture: the trade's In and Out, not the Entry
 *      and Stop of the position that is open in the same stock, and its day marked. The hidden chart had all of it before the click; nothing is drawn after it
 *   R2 of two trades in one stock, the mouse on one and then on the other: the click shows the second, the same way; and the first one's row, clicked while its
 *      stock is on screen, changes the lines and the day of the chart that is there
 *   R3 the second of them clicked before the mouse has rested on it: the chart never shows its stock with the first one's lines, and ends at its own picture
 *   CONTROL with the switch off the same click is no flip, and ends at the same picture
 * Mutation proof: `offer` dropped (the lines and the day only after the click) -> R1, R2 red; markDayFor not read by ChartWidget -> R1 red; the lane not
 * there -> R1 red; a layer not told of another trade of its stock -> R2 red.
 */
import { act, cleanup, createEvent, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { pricesIn } from '../../../testing/chartLibrary'
import { loadWithBarStore } from '../../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../../../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../Watchlists', () => ({ default: () => null }))
vi.mock('../../charts/CompareRotation', () => ({ default: () => null }))

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { NVDA: 100, AMD: 90, ARM: 85, SPY: 500, QQQ: 400 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
const T = (id, symbol, entryDate, entryPrice, exitPrice) => ({ id, symbol, side: 'Long', shares: 10, entryDate, exitDate: '2026-11-06', entryPrice, exitPrice, pnlDollar: 10, pnlDollarNet: 10, result: 'Win' })
const TRADES = [T('t1', 'AMD', '2026-10-20', 88, 95), T('t2', 'AMD', '2026-11-02', 91, 86), T('t3', 'ARM', '2026-10-21', 70, 84)]
const HELD = [{ id: 'h1', symbol: 'NVDA', side: 'Long', shares: 60, entryPrice: 97, stopPrice: 92, entryDate: '2026-10-05' }, { id: 'h2', symbol: 'ARM', side: 'Long', shares: 5, entryPrice: 80, stopPrice: 75, entryDate: '2026-10-06' }]

let M, store
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [chart, trades, log, link, auth, prefs, nf, dbm, pb, bv, sw, pc] = await Promise.all([import('./JournalChart'), import('../components/TradesTable'), import('../lib/tradeLog'), import('../lib/boardChart'),
      import('../../../context/AuthContext'), import('../../../hooks/usePreferences'), import('../../../components/chart/neighborFrames'), import('../../../components/chart/doubleBuffer'), import('../../../components/chart/pressBoard'),
      import('../../../components/chart/boardVisibility'), import('../../../components/chart/listPressSwitch'), import('../../../lib/pressClock'), import('../../charts/widgets/ChartWidget'), import('../../../components/chart/pane/ChartPane')])
    return { JournalChart: chart.default, TradesTable: trades.default, COLUMNS: log.TRADE_COLUMNS, link, AuthContext: auth.AuthContext, prefs, nf, dbm, pb, bv, sw, pc }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  localStorage.clear(); sessionStorage.clear(); lib.charts.length = 0
  localStorage.setItem('uct.listPress.journal', '1'); M.sw.__setListPressForTests('journal', null)
  M.prefs.__resetRevisionStateForTests()
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests(); M.pb.__resetPressBoardForTests(); M.bv.__resetPressRenderForTests(); M.pc.__resetPressClockForTests()
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  store = M.link.createPickStore()
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (t) return answer({ ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false })
    return answer(url.startsWith('/api/j2/positions') ? { positions: HELD } : {})
  })
})
afterEach(async () => { await wait(600); cleanup(); M.sw.__setListPressForTests('journal', null); for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k] })

const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const chartIn = el => lib.charts.filter(c => el?.contains(c.box)).at(-1)
const candles = el => chartIn(el)?.series.filter(s => s.kind === 'candle').at(-1)?.points || []
/** The days whose candle has a colour of its own (every candle here opens and closes at one price: they are all of one colour). */
const painted = points => { const most = points.find(p => p.color)?.color; return points.filter(p => p.color && p.color !== most).map(p => String(p.time)) }
/** Everything a trade puts on a chart, as it stands. */
const picture = el => ({
  candles: el ? pricesIn(lib, el) : [],
  lines: [...(chartIn(el)?.held || [])].map(l => l.options()).filter(o => ['In', 'Out', 'Entry', 'Stop'].includes(o.title)).map(o => `${o.title} ${o.price}`),
  day: painted(candles(el)),
})
const TRADE = { t1: { candles: [90], lines: ['In 88', 'Out 95'], day: ['2026-10-20'] }, t2: { candles: [90], lines: ['In 91', 'Out 86'], day: ['2026-11-02'] }, t3: { candles: [85], lines: ['In 70', 'Out 84'], day: ['2026-10-21'] } }
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const spot = id => document.querySelector(`tr[data-picks-chart*='"id":"${id}"'] td:nth-child(2)`)
let x = 40
const rest = id => act(() => {
  x += 9
  const e = createEvent.pointerOver(spot(id), { bubbles: true, clientX: x, clientY: 40 })
  for (const [k, v] of [['pointerType', 'mouse'], ['clientX', x], ['clientY', 40]]) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  fireEvent(spot(id), e)
})
const open = async () => {
  const { JournalChart, TradesTable, COLUMNS, AuthContext, link } = M
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><link.BoardChartContext.Provider value={{ store, follows: true }}>
    <div data-jboard=""><TradesTable trades={TRADES} columns={COLUMNS} hrefOf={t => `/trade/${t.id}`} onOption={() => {}} /><JournalChart id="c1" /></div>
  </link.BoardChartContext.Provider></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await waitFor(() => expect(picture(layer('front'))).toEqual({ candles: [100], lines: ['Entry 97', 'Stop 92'], day: [] }), { timeout: 20000 })
}
/** The mouse rests on a trade until the hidden chart has all of it. */
const ahead = async id => {
  rest(id)
  await waitFor(() => expect(picture(layer('shadow')), `the chart ahead, ${why()}`).toEqual(TRADE[id]), { timeout: 15000 })
  await wait(500)
}
/** Its click: what the first frame shows, then whether anything on that chart was drawn again in the next second and a half. */
const click = async id => {
  const prepared = layer('shadow'), was = stats().flips
  fireEvent.click(spot(id)) // (React's work of the event is done when this returns, and no timer or frame has run)
  const frame = { front: layer('front') === prepared, ...picture(layer('front')) }
  const chart = chartIn(layer('front')), from = chart.drawn.length, made = chart.lines
  await wait(1500)
  expect(stats().flips - was, `no flip: ${why()}`).toBe(1)
  expect(frame, 'the first frame').toEqual({ front: true, ...TRADE[id] })
  expect([picture(layer('front')), new Set(chart.drawn.slice(from - 1)).size, chart.lines - made], 'drawn again after the first frame').toEqual([TRADE[id], 1, 0])
}

describe("a Journal board's trades with their real chart", () => {
  test('R1 a trade the mouse rested on is on screen in the click, whole, once', async () => {
    await open()
    await ahead('t1')
    expect(picture(layer('front')).lines, 'the chart shown is as it was').toEqual(['Entry 97', 'Stop 92'])
    await click('t1')
    await ahead('t3')
    await click('t3')
  }, 90000)

  test('R2 of two trades in one stock, the one clicked', async () => {
    await open()
    await ahead('t1')
    await ahead('t2')
    await click('t2')
    const shown = layer('front'), was = stats().flips
    fireEvent.click(spot('t1'))
    expect([layer('front') === shown, picture(shown)]).toEqual([true, TRADE.t1])
    await wait(1000)
    expect([picture(layer('front')), stats().flips - was]).toEqual([TRADE.t1, 0])
  }, 90000)

  test('R3 a trade clicked before the mouse has rested on it never shows the other one of its stock', async () => {
    await open()
    await ahead('t1')
    rest('t2')
    fireEvent.click(spot('t2'))
    const seen = []
    const look = () => { const p = picture(layer('front')); if (p.candles.includes(90) && JSON.stringify(p) !== JSON.stringify(seen.at(-1))) seen.push(p) }
    look()
    const first = seen.length
    for (let i = 0; i < 60; i++) { await wait(25); look() }
    expect([first, seen], 'in the click, whole, and as it stays').toEqual([1, [TRADE.t2]])
  }, 90000)

  test('CONTROL with its switch off the same click draws the chart it lands on', async () => {
    localStorage.clear(); M.sw.__setListPressForTests('journal', null)
    await open()
    rest('t1')
    await wait(2000)
    fireEvent.click(spot('t1'))
    await waitFor(() => expect(picture(layer('front'))).toEqual(TRADE.t1), { timeout: 15000 })
    expect(stats().flips).toBe(0)
  }, 90000)
})
