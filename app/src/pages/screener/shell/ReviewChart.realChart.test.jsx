/**
 * Review charts with its REAL chart (ReviewChart.jsx, 2026-12-28; ScreenerReviewOverlay.test.jsx has a stand-in): the real overlay, chart, double
 * buffer and bar store. The drawing library is a stand-in that keeps each chart's candles. A "frame" is where the browser would paint: after the key's
 * own task.
 *   A1 the next chart is drawn before its key: Down flips to it in the key's own task, whole, one paint; again; and Up, once the walk has turned
 *   A2 nothing is named before this chart is up, and what is read ahead of the member is the next ticker's days alone
 *   A3 its switch off, a metered line, a touch screen: one chart, nothing read ahead
 *   A4 the indicator list a member opened in full ("+N more") on one ticker is open on the next and on the one after. (Chart keys do nothing in a dialog,
 *      utils/modalOpen.js, and this chart has no toolbar, so hiding every indicator cannot be asked of it.)
 *   A5 (2026-12-31, SCREENS1231: drawn ahead once, and never again) a list behind the overlay has named the rows around the same ticker: the next chart is
 *      there before its key all the same, on every step
 *   A6 the key and the "Next chart" button as the browser sends them, outside `act`: the picture and its name are in the press's own frame
 *   A7 CONTROL its switch off (uct.solo.ownFrame): a task later
 * Mutation proof: `|| built` out of useSoloLayers.jsx `settled` -> A5 red; useOwnFrame out of ReviewChart.jsx -> A6 red; its switch ignored -> A7 red.
 * Mutation proof: useNameNextRows out of it -> A1 red; `on: layers.settled` -> `on: true` -> A2 red; the switch, the line, the device not asked -> A3 red; the
 * layers without the widget's choices (chart/useSoloLayers.jsx) -> A4 red.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { pricesIn } from '../../../testing/chartLibrary'
import { loadWithBarStore } from '../../../testing/barStoreModes'
import { frameOf } from '../../../testing/ownTask'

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
const PRICE = { NVDA: 100, AMD: 90, ARM: 85, AVGO: 70 }
const LIST = Object.keys(PRICE)
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
let M, asked, holdBars
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [overlay, auth, nf, dbm, pb, bv, sw, of] = await Promise.all([import('./ScreenerReviewOverlay'), import('../../../context/AuthContext'),
      import('../../../components/chart/neighborFrames'), import('../../../components/chart/doubleBuffer'), import('../../../components/chart/pressBoard'),
      import('../../../components/chart/boardVisibility'), import('../../../components/chart/listPressSwitch'), import('../../../components/chart/useOwnFrame')])
    return { Overlay: overlay.default, AuthContext: auth.AuthContext, nf, dbm, pb, bv, sw, of }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  localStorage.clear(); lib.charts.length = 0; lib.paneHeight = undefined; asked = []; holdBars = null
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests(); M.pb.__resetPressBoardForTests(); M.bv.__resetPressRenderForTests()
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (t) { asked.push(t); if (holdBars) await holdBars }
    return answer(t ? { ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false } : {})
  })
})
afterEach(async () => {
  await wait(600); cleanup(); M.sw.__setListPressForTests('review', null); M.of.__setSoloOwnFrameForTests(null); delete navigator.connection
  for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k]
})

const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const pricesOf = el => (el ? pricesIn(lib, el) : [])
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const open = () => {
  const { Overlay, AuthContext } = M
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Overlay symbols={LIST} open onClose={() => {}} /></SWRConfig></AuthContext.Provider></MemoryRouter>)
}
/** Wait for `t` to stand ahead, press, and read what the frame after the key shows; then what its candles did in the next second. */
const step = async (key, t) => {
  await waitFor(() => expect(pricesOf(layer('shadow')), `the chart ahead, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
  await wait(500)
  const prepared = layer('shadow'), was = stats().flips
  fireEvent.keyDown(window, { key }) // (React's work of the event is done when this returns, and no timer or frame has run)
  const frame = { front: layer('front') === prepared, prices: pricesOf(layer('front')), flips: stats().flips - was }
  const shown = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), drew = shown?.drawn.length
  await wait(1000)
  return { ...frame, after: pricesOf(layer('front')), again: shown ? new Set(shown.drawn.slice(drew - 1)).size : null }
}
const FLIP = t => ({ front: true, prices: [PRICE[t]], flips: 1, after: [PRICE[t]], again: 1 })
/** The indicator list of the chart on screen: its button (none when every row fits), and is it open. */
const more = () => layer('front')?.querySelector('[data-study-more]')
const opened = () => more()?.getAttribute('aria-expanded') ?? 'no button'

describe('Review charts', () => {
  test('A1 the next chart is there before its key', async () => {
    open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
    expect(await step('ArrowDown', 'AMD'), why()).toEqual(FLIP('AMD'))
    expect(await step(' ', 'ARM'), why()).toEqual(FLIP('ARM'))
    expect(screen.getByText('3 / 4')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowUp' }) // (the walk turns: this one may be an ordinary switch)
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.AMD]), { timeout: 5000 })
    expect(await step('ArrowUp', 'NVDA'), why()).toEqual(FLIP('NVDA'))
  }, 300_000)

  test('A4 the indicator list opened in full stays open on the next two tickers', async () => {
    lib.paneHeight = 130 // (a low chart: two of the four averages' rows fit)
    open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
    await waitFor(() => expect(opened(), layer('front')?.querySelector('[data-chrome="chart-legend"]')?.outerHTML.slice(0, 1500)).toBe('false'), { timeout: 5000 })
    await act(async () => { fireEvent.click(more()) })
    await wait(500)
    expect(opened(), 'NON-VACUITY: the button opens it').toBe('true')
    expect(await step('ArrowDown', 'AMD'), why()).toEqual(FLIP('AMD'))
    expect(opened(), 'AMD').toBe('true')
    expect(await step('ArrowDown', 'ARM'), why()).toEqual(FLIP('ARM'))
    expect(opened(), 'ARM').toBe('true')
    await act(async () => { fireEvent.click(more()) })
    await wait(500)
    expect(opened(), 'closed again').toBe('false')
    expect(await step('ArrowDown', 'AVGO'), why()).toEqual(FLIP('AVGO'))
    expect(opened(), 'AVGO').toBe('false')
  }, 300_000)

  test('A5 with a list behind it that named the same rows, every step is there before its key', async () => {
    M.nf.publishScanNeighbors('NVDA', ['AMD'])
    open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
    for (const t of ['AMD', 'ARM', 'AVGO']) expect(await step('ArrowDown', t), `${t}: ${why()}`).toEqual(FLIP(t))
  }, 300_000)

  /** The chart ahead of the press is up; the press alone; then what its candles did in the next second. */
  const press = async (t, fire) => {
    await waitFor(() => expect(pricesOf(layer('shadow')), `the chart ahead, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
    await wait(500)
    const prepared = layer('shadow'), was = stats().flips
    const frame = await frameOf(fire, () => ({ front: layer('front') === prepared, prices: pricesOf(layer('front')), flips: stats().flips - was, name: screen.queryByText(/^\d \/ 4$/)?.textContent }))
    const shown = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), drew = shown.drawn.length
    await wait(1000)
    return { ...frame, after: pricesOf(layer('front')), again: new Set(shown.drawn.slice(drew - 1)).size, inAll: stats().flips - was }
  }
  const down = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  const next = () => screen.getByLabelText('Next chart').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

  test('A6 (red first) the picture is in the press\'s own frame, and nothing moves after', async () => {
    open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
    for (const [t, fire, name] of [['AMD', down, '2 / 4'], ['ARM', next, '3 / 4'], ['AVGO', down, '4 / 4']]) {
      expect(await press(t, fire), `${t}: ${why()}`).toEqual({ ...FLIP(t), name, inAll: 1 })
    }
  }, 300_000)

  test('A7 CONTROL its switch off: the same press shows it a task later', async () => {
    M.of.__setSoloOwnFrameForTests(false)
    open()
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
    expect(await press('AMD', down), why()).toMatchObject({ front: false, prices: [PRICE.NVDA], flips: 0, after: [PRICE.AMD], inAll: 1 })
  }, 300_000)

  test('A2 nothing before this chart is up, then the next one alone', async () => {
    let let_in; holdBars = new Promise(r => { let_in = r })
    open()
    await wait(1500)
    expect([[...new Set(asked)], layer('shadow')], 'idle, and nothing drawn yet').toEqual([['NVDA'], null])
    holdBars = null; let_in()
    await waitFor(() => expect(pricesOf(layer('shadow')), why()).toEqual([PRICE.AMD]), { timeout: 15000 })
    await wait(500)
    expect([...new Set(asked)]).toEqual(['NVDA', 'AMD'])
  }, 300_000)

  test('A3 with its switch off, on a metered line, on a touch screen: one chart', async () => {
    for (const set of [() => M.sw.__setListPressForTests('review', false),
      () => { M.sw.__setListPressForTests('review', null); Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } }) },
      () => { delete navigator.connection; M.dbm.__setDoubleBufferForTests(false) }]) {
      set(); lib.charts.length = 0; asked = []
      open()
      await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.NVDA]), { timeout: 20000 })
      await wait(1200)
      expect([layer('front'), [...new Set(asked)]]).toEqual([null, ['NVDA']])
      fireEvent.keyDown(window, { key: 'ArrowDown' })
      await waitFor(() => expect(pricesOf(document.body)).toEqual([PRICE.AMD]), { timeout: 5000 })
      cleanup()
    }
  }, 300_000)
})
