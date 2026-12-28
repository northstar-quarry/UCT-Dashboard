/**
 * The screener board with the REAL chart on it (2026-12-28; nextStock.test.jsx has a stand-in): the real list, ChartWidget, ChartPane,
 * StockChart, double buffer and bar store. Only the drawing library is a stand-in, one that keeps each chart's candles and view.
 * A "frame" is where the browser would paint: after the press's own task.
 *   F1 an arrow to the next stock shows the chart that was drawn before it: a flip, in the press's task, whole (its candles, its name
 *      and no other stock's), and nothing about the candles changes afterwards: one paint
 *   F2 a click on a stock the mouse rested on, the same
 *   F3 (the real half of nextStock R8) the list's refresh in a session, both charts on a stock with a pivot line: the chart widget is not
 *      rendered, and neither chart sets a series or a line again. (At 69f96d3dfb the widget was rendered for every answer of the
 *      scan; the charts under it set nothing even then, because the pane compares its props by what they say.)
 *   CONTROL with the switch off the same arrow is no flip
 * Mutation proof: useNameNextRows' `on` false -> F1 red; `rowPointer` not handed to the list -> F2 red; usePivotLines.js as it was at
 * 69f96d3dfb (a new array of lines for every answer of the scan) -> F3 red.
 */
import { act, cleanup, createEvent, fireEvent, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pinWallClock } from '../../../../testing/pinnedWallClock'
import { loadWithBarStore } from '../../../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [], live: false, asks: 0, lines: 0 }))
vi.mock('lightweight-charts', async importOriginal => {
  const real = await importOriginal()
  const seriesOf = (chart, type) => {
    const s = {
      kind: type === real.CandlestickSeries ? 'candle' : 'other', points: [],
      setData: d => { chart.sets += 1; s.points = Array.isArray(d) ? d.map(p => ({ ...p })) : []; if (s.kind === 'candle') chart.drawn.push(closes(s)) },
      update: p => { chart.sets += 1; const last = s.points.at(-1); if (last && String(last.time) === String(p.time)) s.points[s.points.length - 1] = { ...p }; else s.points.push({ ...p }); if (s.kind === 'candle') chart.drawn.push(closes(s)) },
      data: () => s.points, applyOptions: () => {}, options: () => ({}), priceScale: () => ({ applyOptions: () => {}, options: () => ({ autoScale: true }), width: () => 60 }),
      createPriceLine: o => { chart.lines += 1; return { applyOptions: () => {}, options: () => o } }, removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, getPane: () => ({ paneIndex: () => 0, getSeries: () => [] }), priceFormatter: () => ({ format: x => String(x) }),
      dataByIndex: () => null, barsInLogicalRange: () => null, subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    chart.series.push(s)
    return s
  }
  const closes = s => s.points.filter(p => Number.isFinite(p.close)).map(p => p.close).join()
  return { ...real, createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }), createChart: box => {
    const chart = { box, series: [], drawn: [], sets: 0, lines: 0, range: null, told: new Set() }
    lib.charts.push(chart)
    const add = type => seriesOf(chart, type)
    return {
      addSeries: add, addCandlestickSeries: () => add(real.CandlestickSeries), addHistogramSeries: () => add(null), addLineSeries: () => add(null), addAreaSeries: () => add(null), addBarSeries: () => add(null),
      removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, options: () => ({ autoScale: true }), width: () => 60 }), options: () => ({}),
      timeScale: () => ({
        applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: r => { chart.range = r ? { from: r.from, to: r.to } : null; for (const h of [...chart.told]) h(chart.range) },
        getVisibleLogicalRange: () => chart.range, setVisibleRange: () => {}, getVisibleRange: () => null, scrollToPosition: () => {}, scrollPosition: () => 0,
        subscribeVisibleLogicalRangeChange: h => chart.told.add(h), unsubscribeVisibleLogicalRangeChange: h => chart.told.delete(h), subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
        subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0, resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => 24,
      }),
      paneSize: () => ({ width: 600, height: 300 }), panes: () => [{ getHeight: () => 300, setHeight: () => {}, getStretchFactor: () => 1, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], paneIndex: () => 0 }],
      subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
      setCrosshairPosition: () => {}, clearCrosshairPosition: () => {}, resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'), chartElement: () => document.createElement('div'), autoSizeActive: () => false,
    }
  } }
})
vi.mock('../../../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../../../../lib/priceStreamManager', () => ({
  subscribe: () => () => {}, getSnapshot: () => NO_PRICES, getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
const NO_PRICES = vi.hoisted(() => ({ prices: {}, staleSymbols: new Set(), connected: false }))
vi.mock('../../../../utils/barsIDB', async orig => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../../charts/CompareRotation', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
// The chart widget asks for its stock's line in its own render: how many times it was asked is how many times it was rendered.
vi.mock('../../focus/setupLine', async orig => { const real = await orig(); return { ...real, pivotLine: (...a) => { lib.lines += 1; return real.pivotLine(...a) } } })
// A session's refresh is every 15 s and off in tests (useScreenerScan.js defaultIsLive): here it is quick, and on when asked for.
vi.mock('../../hooks/useScreenerScan', async orig => {
  const real = await orig()
  return { ...real, default: (spec, o) => real.default(spec, { ...o, refreshMs: 200, isLive: () => lib.live, together: false }) }
})

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))

const PRICE = { NVDA: 100, AMD: 90, ARM: 85, AVGO: 80, QCOM: 75 }, DAYS = { NVDA: 1200, AMD: 900, ARM: 1000, AVGO: 1100, QCOM: 1000 }
const days = (t, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < DAYS[t]; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: PRICE[t], h: PRICE[t] + 2, l: PRICE[t] - 2, c: PRICE[t], v: 1e6 })
  }
  return out
}
const listed = () => Object.keys(PRICE).map(ticker => ({ ticker, company: `${ticker} Inc`, price: PRICE[ticker], chg_pct_1d: 1, rs_rank: 90, ...(ticker === 'AMD' || ticker === 'ARM' ? { base_pivot_px: PRICE[ticker] + 5, base_render: 'Flat Base' } : {}) }))

const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
let M
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [ws, auth, prefs, counts, harness, fixture, nf, dbm, pb, bv, sw, pc, rp, model] = await Promise.all([import('../ScreenerWorkspace'), import('../../../../context/AuthContext'), import('../../../../hooks/usePreferences'), import('../../focus/useLazyCounts'), import('../../focus/__tests__/rsHarness'), import('../../focus/__tests__/rsScreensFixture'), import('../../../../components/chart/neighborFrames'), import('../../../../components/chart/doubleBuffer'), import('../../../../components/chart/pressBoard'), import('../../../../components/chart/boardVisibility'), import('../../../../components/chart/listPressSwitch'), import('../../../../lib/pressClock'), import('../../../../components/chart/useRowPress'), import('../boardModel'),
      import('../../../charts/widgets/ChartWidget'), import('../../../../components/chart/pane/ChartPane')])
    return { ScreenerWorkspace: ws.default, AuthContext: auth.AuthContext, prefs, counts, ...harness, ONE: fixture.PLAIN_STARTERS[0], fixture, nf, dbm, pb, bv, sw, pc, rp, PREF: model.WORKSPACE_PREF }
  })
}, 300_000)
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  M.counts.__resetCountCache(); M.prefs.__resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); M.resetNet()
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests(); M.pb.__resetPressBoardForTests(); M.bv.__resetPressRenderForTests(); M.pc.__resetPressClockForTests()
  lib.charts.length = 0; lib.live = false; lib.asks = 0; lib.lines = 0
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  const { ONE } = M
  M.net.starters = M.fixture.PLAIN_STARTERS
  M.net.scan = () => listed()
  M.net.prefs = { [M.PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [
    { id: 'w-c', type: 'chart', x: 0, y: 0, w: 14, h: 20, color: 'A' },
    { id: 'w-r', type: 'screenResults', x: 14, y: 0, w: 10, h: 20, color: 'A', opts: { spec: ONE.spec, screen: { id: ONE.id, name: ONE.name, kind: 'starter', spec: ONE.spec } } },
  ] }] }) }
  M.pin([ONE.id])
  M.installFetch()
  const screener = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u), t = /\/api\/bars\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (t) return answer({ ticker: t, tf: 'D', bars: PRICE[t] ? days(t) : [], newest_bar_is_forming: false })
    if (url.startsWith('/api/screener/scan')) lib.asks += 1
    if (url === '/api/screener/scan/batch') return answer({ scans: JSON.parse(o.body).specs.map(() => ({ rows: listed(), total: 5, page: 1 })) })
    return /^\/api\/(screener|auth\/preferences|watchlists|exports)/.test(url) ? screener(u, o) : answer({})
  })
})
afterEach(async () => { lib.live = false; await wait(600); cleanup(); M.sw.__setListPressForTests('screener', null); for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k] })

const layer = role => document.querySelector(`[data-db-layer="${role}"]`)
const chartIn = el => lib.charts.filter(c => el?.contains(c.box)).at(-1)
const pricesOf = el => [...new Set((chartIn(el)?.series.filter(s => s.kind === 'candle').at(-1)?.points || []).map(p => p.close).filter(Number.isFinite))]
// The stocks a layer names, in anything it says: the words an element holds itself, its title, its label. (Not the words for a screen
// reader alone, which are rewritten 600 ms after a change settles: ChartSpokenSummary.)
const named = el => {
  const said = [...(el?.querySelectorAll('*') || [])].filter(x => !x.closest('.sr-only'))
    .flatMap(x => [x.getAttribute('title'), x.getAttribute('aria-label'), ...[...x.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue)])
  return Object.keys(PRICE).filter(t => said.some(words => new RegExp(`\\b${t}\\b`).test(words || '')))
}
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const rowOf = t => within(document.querySelector('[data-widget-id="w-r"]')).getByTestId(`focus-row-${t}`)
const open = async () => {
  const { ScreenerWorkspace, AuthContext } = M
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.NVDA]), { timeout: 20000 })
}
/** The chart ahead has drawn `t` and is ready to be shown. */
const ahead = t => waitFor(() => { expect(pricesOf(layer('shadow')), `the chart ahead, ${why()}`).toEqual([PRICE[t]]); expect(named(layer('shadow'))).toEqual([t]) }, { timeout: 15000 }).then(() => wait(500))
/** One press; what the frame after it shows, then what the shown chart's candles did in the next second and a half. */
const press = async (fire, t) => {
  const prepared = layer('shadow'), was = stats().flips
  fire() // (React's work of the event is done when this returns, and no timer or frame has run: the press's own task)
  const frame = { front: layer('front') === prepared, prices: pricesOf(layer('front')), named: named(layer('front')) }
  const chart = chartIn(layer('front')), from = chart.drawn.length
  await wait(1500)
  expect(stats().flips - was, `no flip: ${why()}`).toBe(1)
  expect(frame, 'the first frame').toEqual({ front: true, prices: [PRICE[t]], named: [t] })
  expect(new Set(chart.drawn.slice(from - 1)).size, 'the candles changed after the first frame').toBe(1)
}

describe('the screener board with its real chart', () => {
  test('F1 an arrow shows the chart that was drawn ahead, whole, once', async () => {
    await open()
    await ahead('AMD')
    const list = document.querySelector('[data-focus-list]')
    act(() => list.focus())
    await press(() => fireEvent.keyDown(list, { key: 'ArrowDown' }), 'AMD')
    await ahead('ARM')
    await press(() => fireEvent.keyDown(list, { key: 'ArrowDown' }), 'ARM')
  }, 90000)

  test('F2 a click on a stock the mouse rested on, the same', async () => {
    await open()
    await ahead('AMD')
    act(() => { const e = createEvent.pointerOver(rowOf('AVGO'), { bubbles: true, clientX: 40, clientY: 40 }); if (e.pointerType !== 'mouse') Object.defineProperty(e, 'pointerType', { value: 'mouse' }); fireEvent(rowOf('AVGO'), e) })
    await ahead('AVGO')
    await press(() => fireEvent.click(rowOf('AVGO')), 'AVGO')
  }, 90000)

  test("F3 the list's refresh draws neither chart again", async () => {
    await open()
    await ahead('AMD')
    fireEvent.keyDown(document.querySelector('[data-focus-list]'), { key: 'ArrowDown' })
    await ahead('ARM') // both charts are on a stock with a pivot line now
    expect(chartIn(layer('front')).lines, 'NON-VACUITY: the line is drawn').toBeGreaterThan(0)
    expect(chartIn(layer('shadow')).lines).toBeGreaterThan(0)
    await wait(1500)
    const drawn = () => [layer('front'), layer('shadow')].map(el => { const c = chartIn(el); return [c.sets, c.lines] })
    const was = drawn(), asks = lib.asks, rendered = lib.lines
    expect(rendered, 'NON-VACUITY: the widget asks for its lines').toBeGreaterThan(0)
    lib.live = true
    await wait(1200)
    lib.live = false
    expect(lib.asks - asks, 'NON-VACUITY: the list was asked for again').toBeGreaterThanOrEqual(3)
    expect(drawn()).toEqual(was)
    expect(lib.lines - rendered, 'the chart widget was rendered for a list that says the same').toBe(0)
  }, 90000)

  test('CONTROL with the switch off the arrow draws the chart it lands on', async () => {
    M.sw.__setListPressForTests('screener', false)
    await open()
    await wait(2500)
    fireEvent.keyDown(document.querySelector('[data-focus-list]'), { key: 'ArrowDown' })
    await waitFor(() => expect(pricesOf(layer('front'))).toEqual([PRICE.AMD]), { timeout: 15000 })
    expect(stats().flips).toBe(0)
  }, 90000)
})
