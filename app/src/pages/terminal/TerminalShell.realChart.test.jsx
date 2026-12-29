/**
 * The Terminal with its REAL chart (2026-12-28; panels/ChartPanel.rows.test.jsx has a stand-in): the real shell, price chart, double buffer and
 * bar store. The list beside it is three of the kit's ticker cells (PanelSymbol), as most Terminal lists draw them; the drawing library is a
 * stand-in that keeps each chart's candles. A "frame" is where the browser would paint: after the click's own task.
 *   V1 a click on a ticker the mouse rested on shows the chart that was drawn ahead of it: a flip, in the click's own task, whole (its candles
 *      and no other ticker's), and nothing about the candles changes afterwards: one paint. And again from there. The chart ahead was built before
 *      any ticker was named, and no other is ever built
 *   V2 a click that comes before its press's drawing has begun ends that drawing: the click's own work goes first
 *   V3 every indicator hidden (Alt+Shift+I) on one ticker is hidden on the next and on the one after, and shown again the same way
 *   CONTROL with its switch off the same click is no flip
 * Mutation proof: the panel's body without the list's handlers -> V1 red; the chart's lane not registered -> V1 red; soloRowClicked() out of the
 * shell's publishSymbol -> V2 red; the layers without the widget's choices (chart/useSoloLayers.jsx) -> V3 red.
 */
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../testing/pinnedWallClock'
import { hiddenIn, pricesIn } from '../../testing/chartLibrary'
import { loadWithBarStore } from '../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async orig => (await import('../../testing/chartLibrary')).chartLibrary(await orig(), lib))
vi.mock('./panels', async orig => {
  const [real, chart, cell] = await Promise.all([orig(), import('./panels/ChartPanel'), import('../../components/terminal/PanelSymbol')])
  const Cell = cell.default
  const List = () => <div data-testid="the-list">{['AMD', 'ARM', 'NVDA'].map(t => <Cell key={t} sym={t} />)}</div>
  const Other = () => null
  return { ...real, PANEL_IMPORTERS: {}, panelComponent: name => (name === 'Chart' ? chart.default : name === 'Movers' ? List : Other) }
})
vi.mock('../../components/terminal/SecurityHeadline', () => ({ default: () => null }))
vi.mock('./L0Strip', () => ({ default: () => null }))
vi.mock('../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { NVDA: 100, AMD: 90, ARM: 85, SPY: 500 }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}

let M, prefs
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [shell, auth, real, layout, nf, dbm, pb, bv, sw, pc, rp] = await Promise.all([import('./TerminalShell'), import('../../context/AuthContext'), import('../../hooks/usePreferences'), import('./boardModel'), import('../../components/chart/neighborFrames'), import('../../components/chart/doubleBuffer'), import('../../components/chart/pressBoard'), import('../../components/chart/boardVisibility'), import('../../components/chart/listPressSwitch'), import('../../lib/pressClock'), import('../../components/chart/useRowPress')])
    return { TerminalShell: shell.default, AuthContext: auth.AuthContext, real, DEFAULT_LAYOUT: layout.DEFAULT_LAYOUT, nf, dbm, pb, bv, sw, pc, REST: rp.ROW_HOVER_REST_MS, KEY_QUIET: rp.ROW_HOVER_KEY_QUIET_MS }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  localStorage.clear(); sessionStorage.clear(); lib.charts.length = 0
  M.real.__resetRevisionStateForTests()
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests(); M.pb.__resetPressBoardForTests(); M.bv.__resetPressRenderForTests(); M.pc.__resetPressClockForTests()
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  prefs = {
    terminal_layout: JSON.stringify({ ...M.DEFAULT_LAYOUT, count: 2, focus: 0, closed: [], panels: [
      { id: 'p1', code: 'MOST', channel: 'A', sym: null, args: [] }, { id: 'p2', code: 'GP', channel: 'A', sym: null, args: [] }] }),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA' }),
  }
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (t) return answer({ ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false })
    if (url.startsWith('/api/auth/preferences')) {
      if (o?.method === 'POST') { const { key, value } = JSON.parse(o.body); prefs = { ...prefs, [key]: value }; return answer({ ok: true }) }
      return answer({ ...prefs })
    }
    return answer({})
  })
})
afterEach(async () => { await wait(600); cleanup(); M.sw.__setListPressForTests('terminal', null); for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k] })

const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const pricesOf = el => (el ? pricesIn(lib, el) : [])
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const rowOf = t => screen.getByTestId('the-list').querySelector(`[data-testid="panel-symbol-${t}"]`)
const open = async () => {
  const { TerminalShell, AuthContext } = M
  render(<MemoryRouter initialEntries={['/terminal']}><AuthContext.Provider value={{ user: { id: 'member-a' }, cohorts: ['terminal-next'], isPaid: true }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><TerminalShell /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
}
const pointer = (type, t) => act(() => {
  const el = rowOf(t), e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40 })
  for (const [k, v] of [['pointerType', 'mouse'], ['button', 0]]) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  fireEvent(el, e)
})
const rest = t => pointer('pointerOver', t)
/** Rest on `t`, then click it: what the frame after the click shows, then what its candles did in the next second and a half. */
const pick = async t => {
  rest(t)
  await waitFor(() => expect(pricesOf(layer('shadow')), `the chart ahead, ${why()}`).toEqual([PRICE[t]]), { timeout: 15000 })
  await wait(500)
  const prepared = layer('shadow'), was = stats().flips
  fireEvent.click(rowOf(t)) // (React's work of the event is done when this returns, and no timer or frame has run)
  const frame = { front: layer('front') === prepared, prices: pricesOf(layer('front')) }
  const chart = lib.charts.filter(c => layer('front').contains(c.box)).at(-1), from = chart.drawn.length
  await wait(1500)
  expect(stats().flips - was, `no flip: ${why()}`).toBe(1)
  expect(frame, 'the first frame').toEqual({ front: true, prices: [PRICE[t]] })
  expect(new Set(chart.drawn.slice(from - 1)).size, 'the candles changed after the first frame').toBe(1)
}
/** The key, then a moment: a mouse that rests on a ticker counts again only after KEY_QUIET ms without a key (chart/useRowAsk.js), and `pick` rests first. */
const hideOrShowAll = async () => { fireEvent.keyDown(document.body, { key: 'I', code: 'KeyI', altKey: true, shiftKey: true }); await wait(M.KEY_QUIET + 200) }
const hidden = () => hiddenIn(lib, layer('front'))

describe('the Terminal with its real chart', () => {
  test('V1 a ticker the mouse rested on is on screen in the click', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('shadow')), 'built ahead, on a ticker nobody named').toEqual([PRICE.SPY]), { timeout: 15000 })
    const charts = lib.charts.length
    await pick('AMD')
    await pick('ARM')
    expect(lib.charts.length, 'built for a pick').toBe(charts)
  }, 90000)

  test('V2 a click before the drawing its press asked for ends that drawing', async () => {
    await open()
    pointer('pointerDown', 'AMD')
    fireEvent.click(rowOf('AMD'))
    expect(M.pb.pressBoardStats().clickDrop).toBe(1)
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.AMD]), { timeout: 15000 })
  }, 90000)

  test('V3 every indicator hidden stays hidden on the next two tickers, and comes back the same way', async () => {
    await open()
    await waitFor(() => expect(pricesOf(layer('shadow'))).toEqual([PRICE.SPY]), { timeout: 15000 })
    expect(hidden()).toBe(0)
    await hideOrShowAll()
    expect(hidden(), 'NON-VACUITY: the key hides them').toBeGreaterThan(0)
    for (const t of ['AMD', 'ARM']) { await pick(t); expect(hidden(), t).toBeGreaterThan(0) }
    await hideOrShowAll()
    expect(hidden()).toBe(0)
    for (const t of ['AMD', 'NVDA']) { await pick(t); expect(hidden(), `${t}, shown again`).toBe(0) }
  }, 120000)

  test('CONTROL with its switch off the same click draws the chart it lands on', async () => {
    M.sw.__setListPressForTests('terminal', false)
    await open()
    rest('AMD')
    await wait(2000)
    expect(layer('shadow')).toBeNull()
    fireEvent.click(rowOf('AMD'))
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.AMD]), { timeout: 15000 })
    expect(stats().flips).toBe(0)
  }, 90000)
})
