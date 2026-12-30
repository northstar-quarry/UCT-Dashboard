/**
 * THE GRID'S ONE HIDDEN CHART (2026-12-30, GOAL1230R: a ticker typed into a Multi Chart cell was on screen after 66 ms; gridTypedLayer.js,
 * CellChartLayers.jsx). The real grid, cells, ticker search, charts, double buffer and bar store; the drawing library is a stand-in that
 * keeps each chart's candles. A "frame" is where the browser would paint: after Enter's own task.
 *   G1 the ticker is drawn while it is typed: Enter flips to it in its own task, whole, one paint; no other cell renders or draws
 *   G2 the keyboard goes to another cell while a ticker is being drawn: the hidden chart goes with it, the first cell keeps its chart
 *   G3 two cells on one ticker: only the one typed into prepares, and only it changes
 *   G4 typed, then Escape: the chart stays, nothing stands named, and nothing flips later
 *   G5 the synced crosshair and range reach and leave the front chart alone, before a flip and after it
 *   G6 a flip writes no setting: neither the main chart's look nor a preference, and the grid keeps the ticker alone
 *   G7 the pointer crossing the grid renders no chart and moves no hidden one
 *   G8 the hidden chart asks the grid's shared price axis for nothing until it is the front
 *   G9 another timeframe: the hidden chart follows it, and the next Enter flips on it
 *   G10 what the cell and the grid reach the chart by (the date, the toolbar's doors) is the front one's after a flip
 *   G11 a hidden chart that broke: the cell keeps its chart, and Enter is an ordinary switch
 *   G12 switch off, double buffer off, a touch screen's tier or little memory: one chart a cell, and Enter is an ordinary switch
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { pricesIn } from '../../../testing/chartLibrary'
import { loadWithBarStore } from '../../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
const H = vi.hoisted(() => ({ prefs: {}, writes: [], given: new Map(), cell: {}, share: new Map(), went: [], renders: [], broken: null, registry: { current: new Map() } }))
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
vi.mock('../../../hooks/useLivePrices', () => { const none = { prices: {} }; return { default: () => none } })
vi.mock('../WorkspaceContext', () => { const w = { chartsTheme: null, chartApiById: H.registry }; return { useWorkspace: () => w } })
vi.mock('./groupsApi', () => ({ fetchPeers: async () => ({}), fetchGroups: async () => [], fetchGroupTop: async () => ({ rows: [], total: 8 }) }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => {
  const setPref = (...a) => { H.writes.push(a) }
  return { ...(await orig()), default: () => ({ prefs: H.prefs, setPref, loading: false }) }
})
// one entry a StockChart render, by ticker
vi.mock('../../../components/chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { H.renders.push(o.sym); return real.useNeighborFrames(o) } }
})
// what the grid's cell would hand its one chart
vi.mock('./CellChartLayers', async (orig) => {
  const Real = (await orig()).default
  return { default: (p) => { H.cell[p.cellId] = p.children.props; return <Real {...p} /> } }
})
// what each layer's chart is given: `c0|1` is the second layer of the first cell
vi.mock('../../../components/chart/pane/StableStockChart', async (orig) => {
  const { useContext, useMemo, useRef } = await import('react')
  const { AxisShareContext } = await import('../../../components/chart/axisFitContext')
  const Real = (await orig()).default
  return { default: (p) => {
    const k = `${p.chartId}|${String(p.noticeScope).split('|')[1]}`
    H.given.set(k, p)
    H.share.set(k, useContext(AxisShareContext))
    if (H.broken && H.broken === p.sym) throw new Error('a broken chart')
    const tell = useRef(null)
    tell.current = p.onDateNavApi
    const onDateNavApi = useMemo(() => (api) => tell.current(api && { ...api, goToDate: () => { H.went.push(k) } }), [])
    return <><i hidden data-given={k} /><Real {...p} onDateNavApi={onDateNavApi} /></>
  } }
})

const clock = pinWallClock('2026-11-10T16:00:00Z') // a Tuesday, 11:00 in New York
afterAll(() => clock.restore())
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const PRICE = { NVDA: 100, AMD: 90, ARM: 85, AVGO: 70, TSLA: 200, META: 300, SPY: 500, QQQ: 400 }
const UNIVERSE = { v: 't', symbols: Object.keys(PRICE), pop: Object.keys(PRICE).map((_, i) => i + 1) }
const days = (price, out = []) => {
  for (const d = new Date(Date.UTC(2026, 10, 9)); out.length < 1000; d.setUTCDate(d.getUTCDate() - 1)) {
    if (d.getUTCDay() % 6) out.unshift({ t: d.toISOString().slice(0, 10), o: price, h: price + 2, l: price - 2, c: price, v: 1e6 })
  }
  return out
}
let M, mc
beforeAll(async () => {
  M = await loadWithBarStore(true, async () => {
    const [grid, state, auth, nf, dbm, pb, bv, sw, uni] = await Promise.all([import('./MultiChartGrid'), import('./useMultiChartState'), import('../../../context/AuthContext'),
      import('../../../components/chart/neighborFrames'), import('../../../components/chart/doubleBuffer'), import('../../../components/chart/pressBoard'),
      import('../../../components/chart/boardVisibility'), import('../../../components/chart/pressSwitch'), import('../../../lib/tickerUniverse')])
    return { Grid: grid.default, useState: state.default, AuthContext: auth.AuthContext, nf, dbm, pb, bv, sw, uni }
  })
}, 300_000)
const box = { clientWidth: 1200, clientHeight: 800, offsetWidth: 600, offsetHeight: 400 }
const at = k => (k.startsWith('offset') ? HTMLElement : Element).prototype
const own = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(at(k), k)]))
beforeEach(() => {
  expect(M.__barStore, 'the charts read the bar store').toBe(true)
  localStorage.clear(); lib.charts.length = 0
  Object.assign(H, { prefs: {}, writes: [], cell: {}, went: [], renders: [], broken: null }); H.given.clear(); H.share.clear(); H.registry.current.clear()
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests()
  M.pb.__resetPressBoardForTests(); M.sw.__setGridTypedLayerForTests(true); M.uni.__resetTickerUniverseForTests()
  for (const [k, value] of Object.entries(box)) Object.defineProperty(at(k), k, { configurable: true, get: () => value })
  globalThis.fetch = vi.fn(async u => {
    const url = String(u), t = /\/api\/bars(?:-history)?\/([A-Z]+)/.exec(url)?.[1]
    const answer = body => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
    if (/\/api\/ticker-universe\/(common|etfs)/.test(url)) return answer({ ready: false })
    if (url.includes('/api/ticker-universe')) return answer(UNIVERSE)
    if (url.includes('/api/ticker-search')) return answer({ results: [] })
    return answer(t ? { ticker: t, tf: 'D', bars: PRICE[t] ? days(PRICE[t]) : [], newest_bar_is_forming: false } : {})
  })
})
afterEach(async () => {
  await wait(300); cleanup(); M.sw.__setGridTypedLayerForTests(null); delete navigator.deviceMemory
  for (const [k, d] of Object.entries(own)) if (d) Object.defineProperty(at(k), k, d); else delete at(k)[k]
})

const cellEl = id => document.querySelector(`[data-grid-cell-id="${id}"]`)
const layer = (id, role) => cellEl(id)?.querySelector(`[data-db-layer="${role}"]`) ?? null
const keyOf = el => el?.querySelector('[data-given]')?.getAttribute('data-given') ?? null
const frontOf = id => H.given.get(keyOf(layer(id, 'front')))
const hiddenOf = id => H.given.get(keyOf(layer(id, 'shadow')))
const pricesOf = el => (el ? pricesIn(lib, el) : [])
const chartIn = el => lib.charts.filter(c => el?.contains(c.box)).at(-1)
const stats = () => M.dbm.doubleBufferStats()
const why = () => JSON.stringify(stats().log?.slice(-3))
const input = () => screen.getByRole('textbox', { name: 'Search symbol or company' })
const IDS = ['c0', 'c1', 'c2', 'c3']
const writeMain = vi.fn()

function Host() { mc = M.useState(); return <M.Grid mc={mc} writeMainChart={writeMain} mainChartSource={null} /> }
const open = async (syms = ['NVDA', 'AMD', 'ARM', 'AVGO'], more = {}) => {
  writeMain.mockClear()
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x2', cells: syms.map((sym, i) => ({ id: IDS[i], sym, tf: 'D' })), ...more }) }
  render(<MemoryRouter><M.AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Host /></SWRConfig></M.AuthContext.Provider></MemoryRouter>)
  for (const [i, s] of syms.entries()) await waitFor(() => expect(pricesOf(layer(IDS[i], 'front') || cellEl(IDS[i])), `cell ${i}`).toEqual([PRICE[s]]), { timeout: 20000 })
  await wait(500)
}
/** The keyboard into a cell, as a click on its chart leaves it; then its hidden chart is built. */
const focus = async (id) => {
  act(() => { cellEl(id).querySelector('[tabindex="0"][class*="cellChart"]').focus() })
  await wait(50)
}
const built = id => waitFor(() => expect(pricesOf(layer(id, 'shadow')).length, `a hidden chart in ${id}`).toBe(1), { timeout: 15000 })
const type = async (id, text) => {
  fireEvent.keyDown(cellEl(id).querySelector('[tabindex="0"][class*="cellChart"]'), { key: text[0].toLowerCase() })
  for (let n = 1; n <= text.length; n++) { fireEvent.change(input(), { target: { value: text.slice(0, n).toLowerCase() } }); await wait(30) }
}
const drawn = (id, s) => waitFor(() => expect(pricesOf(layer(id, 'shadow')), `${s} drawn ahead in ${id}, ${why()}`).toEqual([PRICE[s]]), { timeout: 15000 })
/** Enter, and what the frame after it shows. (React's work of the event is done when this returns, and no timer or frame has run.) */
const enter = (id) => {
  const prepared = layer(id, 'shadow'), was = stats().flips
  H.renders = []
  fireEvent.keyDown(input(), { key: 'Enter' })
  return { front: !!prepared && layer(id, 'front') === prepared, prices: pricesOf(layer(id, 'front')), flips: stats().flips - was, renders: [...new Set(H.renders)] }
}
const FLIP = s => ({ front: true, prices: [PRICE[s]], flips: 1, renders: [] })
const typed = async (id, s) => { await type(id, s); await drawn(id, s); await wait(400); return enter(id) }

describe('a ticker typed into a cell of the grid', () => {
  it('G1 is there before Enter, and no other cell hears of it', async () => {
    await open()
    expect(document.querySelectorAll('[data-db-layer="shadow"]').length, 'nobody is typing').toBe(0)
    await focus('c0'); await built('c0')
    expect(IDS.filter(id => layer(id, 'shadow')), 'one hidden chart in the grid').toEqual(['c0'])
    const others = () => ['c1', 'c2', 'c3'].map(id => [chartIn(cellEl(id)).sets, chartIn(cellEl(id)).drawn.length])
    const was = others(), charts = lib.charts.length
    expect(await typed('c0', 'TSLA'), why()).toEqual(FLIP('TSLA'))
    const c = chartIn(layer('c0', 'front')), n = c.drawn.length
    await wait(1000)
    expect(new Set(c.drawn.slice(n - 1)).size, 'one picture').toBe(1)
    expect(mc.state.cells.map(x => x.sym)).toEqual(['TSLA', 'AMD', 'ARM', 'AVGO'])
    expect([others(), lib.charts.length, IDS.map(id => !!layer(id, 'shadow'))]).toEqual([was, charts, [true, false, false, false]])
    expect(await typed('c0', 'META'), `again: ${why()}`).toEqual(FLIP('META'))
  }, 300_000)

  it('G2 the keyboard moves to another cell while the ticker is being drawn', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'META')
    await focus('c1')
    await built('c1')
    await waitFor(() => expect(layer('c0', 'shadow')).toBe(null), { timeout: 5000 })
    expect(M.nf.typedNextFor('NVDA'), 'nothing stands named for the cell that was left').toBe(null)
    expect(await typed('c1', 'TSLA'), why()).toEqual(FLIP('TSLA'))
    await wait(300)
    expect([pricesOf(layer('c0', 'front')), mc.state.cells.map(x => x.sym)]).toEqual([[PRICE.NVDA], ['NVDA', 'TSLA', 'ARM', 'AVGO']])
  }, 300_000)

  it('G3 two cells on one ticker: the one typed into', async () => {
    await open(['NVDA', 'NVDA', 'ARM', 'AVGO'])
    await focus('c1'); await built('c1')
    await type('c1', 'TSLA'); await drawn('c1', 'TSLA')
    expect(IDS.filter(id => layer(id, 'shadow'))).toEqual(['c1'])
    await wait(400)
    expect(enter('c1'), why()).toEqual(FLIP('TSLA'))
    await wait(500)
    expect([pricesOf(layer('c0', 'front')), layer('c0', 'shadow'), mc.state.cells.map(x => x.sym)]).toEqual([[PRICE.NVDA], null, ['NVDA', 'TSLA', 'ARM', 'AVGO']])
  }, 300_000)

  it('G4 typed, then Escape', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA')
    expect(M.nf.typedNextFor('NVDA'), 'NON-VACUITY: it was named').toBe('TSLA')
    const flips = stats().flips
    fireEvent.keyDown(input(), { key: 'Escape' })
    await wait(800)
    expect([M.nf.typedNextFor('NVDA'), pricesOf(layer('c0', 'front')), stats().flips - flips, mc.state.cells[0].sym]).toEqual([null, [PRICE.NVDA], 0, 'NVDA'])
    expect(await typed('c0', 'META'), `the next one: ${why()}`).toEqual(FLIP('META'))
  }, 300_000)

  it('G5 crosshair and range: to and from the front chart, before a flip and after', async () => {
    await open(undefined, { syncCrosshair: true, syncTimeRange: true })
    await focus('c0'); await built('c0')
    const hear = (id, i) => { const got = { cross: [], range: [] }, p = H.given.get(`${id}|${i}`); p.subscribeCrosshair(x => got.cross.push(x)); p.subscribeTimeRange(x => got.range.push(x)); return got }
    const round = async (say) => {
      const c0 = [hear('c0', 0), hear('c0', 1)], c1 = hear('c1', keyOf(layer('c1', 'front')).at(-1))
      await say(); await wait(60)
      return { c0: c0.map(g => [g.cross.length, g.range.length]), c1: [c1.cross.filter(Boolean).length, c1.range.length] }
    }
    const spoken = p => act(async () => { p.onCrosshairMove({ time: '2026-11-09' }); p.onTimeRangeChange({ from: 1, to: 2 }, { memberMoved: true }) })
    const check = async (label) => {
      const f = Number(keyOf(layer('c0', 'front')).at(-1))
      const only = [[0, 0], [0, 0]]; only[f] = [1, 1]
      expect(await round(() => spoken(frontOf('c1'))), `${label}: heard`).toEqual({ c0: only, c1: [0, 0] })
      await wait(300)   // (the other cell's hold on the shared range is over)
      expect((await round(() => spoken(frontOf('c0')))).c1, `${label}: said`).toEqual([1, 1])
      await wait(300)
      expect((await round(() => spoken(hiddenOf('c0')))).c1, `${label}: the hidden one said`).toEqual([0, 0])
      await wait(300)
    }
    await check('before')
    const was = keyOf(layer('c0', 'front'))
    expect((await typed('c0', 'TSLA')).front, why()).toBe(true)
    expect(keyOf(layer('c0', 'front')), 'NON-VACUITY: the other layer').not.toBe(was)
    await wait(600)
    await check('after')
  }, 300_000)

  it('G6 writes no setting', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    act(() => { hiddenOf('c0').onSettingsPersist({ from: 'the hidden chart' }) })
    H.writes = []
    expect(enter('c0'), why()).toEqual(FLIP('TSLA'))
    await wait(1500)
    expect(writeMain).not.toHaveBeenCalled()
    expect([...new Set(H.writes.map(w => w[0]))]).toEqual(['multichart_state'])
    expect(JSON.parse(H.writes.at(-1)[1]).cells[0]).toEqual({ id: 'c0', sym: 'TSLA', tf: 'D' })
    act(() => { frontOf('c0').onSettingsPersist({ from: 'the front' }) })
    expect(writeMain, 'CONTROL: an edit on the chart in front is the main chart\'s').toHaveBeenCalledWith({ from: 'the front' })
  }, 300_000)

  it('G7 the pointer crossing the grid', async () => {
    await open()
    await focus('c0'); await built('c0'); await wait(500)
    H.renders = []
    for (const id of ['c1', 'c2', 'c3', 'c0', 'c2']) { fireEvent.pointerEnter(cellEl(id).parentElement); await wait(30) }
    expect([H.renders, IDS.filter(id => layer(id, 'shadow'))]).toEqual([[], ['c0']])
  }, 300_000)

  it('G8 the shared price axis', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    const told = [], hid = keyOf(layer('c0', 'shadow')), id = {}
    H.share.get(keyOf(layer('c1', 'front'))).subscribe(w => told.push(w))
    H.share.get(hid).report(id, 540)
    expect(told, 'hidden: it asks for nothing').toEqual([])
    expect(enter('c0'), why()).toEqual(FLIP('TSLA'))
    expect(told[0], 'the front: the column is as wide as it needs').toBe(540)
    // ...and the chart it replaced no longer sets the column
    const front = H.share.get(keyOf(layer('c0', 'front'))), back = {}
    front.report(back, 900)
    expect((await typed('c0', 'META')).front, why()).toBe(true)
    expect(H.share.get(keyOf(layer('c1', 'front'))).get()).toBeLessThan(900)
  }, 300_000)

  it('G9 another timeframe with a ticker standing ready', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA')
    const bars = role => chartIn(layer('c0', role)).series.filter(s => s.kind === 'candle').at(-1).points.length
    const daily = bars('shadow')
    act(() => { mc.updateCellAt(0, { ...mc.state.cells[0], tf: 'W' }) })
    await waitFor(() => { expect(bars('front')).toBeLessThan(daily); expect(bars('shadow'), why()).toBeLessThan(daily) }, { timeout: 15000 })
    await wait(500)
    expect(enter('c0'), why()).toEqual(FLIP('TSLA'))
    expect(bars('front')).toBeLessThan(daily)
  }, 300_000)

  it('G10 the doors of the cell lead to the chart in front', async () => {
    await open()
    await focus('c0'); await built('c0')
    const doors = () => {
      H.registry.current.get([...H.registry.current.keys()].find(k => k.includes('c0'))).agent.goToDate(1)
      return [H.went.at(-1), H.cell.c0.toolbarApiRef.current === frontOf('c0').toolbarApiRef.current && !!frontOf('c0').toolbarApiRef.current]
    }
    expect(doors()).toEqual([keyOf(layer('c0', 'front')), true])
    const was = keyOf(layer('c0', 'front'))
    expect((await typed('c0', 'TSLA')).front, why()).toBe(true)
    await wait(300)
    expect(doors()).toEqual([keyOf(layer('c0', 'front')), true])
    expect(H.went.at(-1), 'NON-VACUITY: the other layer').not.toBe(was)
  }, 300_000)

  it('G11 a hidden chart that broke', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    H.broken = 'TSLA'
    act(() => { mc.updateCellAt(0, { ...mc.state.cells[0], tf: 'W' }) })   // (any render of it)
    await waitFor(() => expect(layer('c0', 'shadow').querySelector('[role="alert"]')).toBeTruthy(), { timeout: 5000 })
    expect(layer('c0', 'front').querySelector('[role="alert"]')).toBe(null)
    expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.NVDA])
    H.broken = null
    expect(enter('c0').front, 'never the broken one').toBe(false)
    await waitFor(() => expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
    quiet.mockRestore()
  }, 300_000)

  it.each([
    ['its switch off', () => M.sw.__setGridTypedLayerForTests(false)],
    ['the double buffer off, or a touch screen', () => M.dbm.__setDoubleBufferForTests(false)],
    ['4 GB of memory', () => { Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 4 }) }],
  ])('G12 one chart a cell with %s', async (_, set) => {
    set()
    await open()
    await focus('c0')
    await type('c0', 'TSLA'); await wait(600)
    expect(document.querySelectorAll('[data-db-layer]').length).toBe(0)
    expect(M.nf.typedNextFor('NVDA')).toBe(null)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(pricesOf(cellEl('c0'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
    expect(stats().flips).toBe(0)
  }, 300_000)
})
