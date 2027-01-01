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
 *   G8 the hidden chart asks the grid's shared price axis for nothing until it is the front; the column keeps its width for the one that left
 *   G9 another timeframe: the hidden chart follows it, and the next Enter flips on it
 *   G10 what the cell and the grid reach the chart by (the date, the toolbar's doors) is the front one's after a flip
 *   G11 a hidden chart that broke: the cell keeps its chart, and Enter is an ordinary switch
 *   G12 a setting or a timeframe changed: what the hidden chart said before it, or while it still draws the one before, is no reason to flip
 *   G13 each chart has its own ticker's next earnings date, and the cell's header stats are the front chart's
 *   G15-G18 (2026-12-31, GOAL1230H: the picture came one or two frames after Enter's own) the same Enter as the browser sends it, outside
 *       `act`: whatever React leaves for a task of its own has not run when the frame is painted
 *   G14 switch off, the lasting axis share off, double buffer off, a touch screen's tier or little memory: one chart a cell, and Enter is an ordinary switch
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { pricesIn } from '../../../testing/chartLibrary'
import { loadWithBarStore } from '../../../testing/barStoreModes'

const lib = vi.hoisted(() => ({ charts: [] }))
const H = vi.hoisted(() => ({ prefs: {}, writes: [], given: new Map(), cell: {}, share: new Map(), went: [], renders: [], broken: null, mute: false, said: new Map(), tell: new Map(), atTf: null, stats: [], moved: [], wide: new Map(), axis: new Map(), registry: { current: new Map() } }))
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
  const { cloneElement } = await import('react')
  const onHeaderCustomStats = (r) => { H.stats.push(r) }
  return { default: (p) => { H.cell[p.cellId] = p.children.props; return <Real {...p}>{cloneElement(p.children, { onHeaderCustomStats })}</Real> } }
})
// a view another cell sent, once a layer has followed it: the double buffer is told
vi.mock('../../../components/chart/useSoloLayers', async (orig) => {
  const real = await orig()
  return { ...real, useSoloLayers: (o) => { const l = real.useSoloLayers(o); return { ...l, db: { ...l.db, viewChanged: (i) => { H.moved.push(i); l.db.viewChanged(i) } } } } }
})
// what each layer's chart is given: `c0|1` is the second layer of the first cell
vi.mock('../../../components/chart/pane/StableStockChart', async (orig) => {
  const { useContext, useLayoutEffect, useMemo, useRef } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  const { AxisShareContext } = await import('../../../components/chart/axisFitContext')
  const Real = (await orig()).default
  return { default: (p) => {
    const k = `${p.chartId}|${String(p.noticeScope).split('|')[1]}`
    H.given.set(k, p)
    // the shared price axis as this chart has it; `wide`: the width its labels need, over what the stand-in library says
    const share = useContext(AxisShareContext)
    const shares = useMemo(() => share && { ...share, report: (id, w) => { H.axis.set(k, x => share.report(id, x)); share.report(id, H.wide.get(k) ?? w) } }, [share])
    H.share.set(k, share)
    if (H.broken && H.broken === p.sym) throw new Error('a broken chart')
    // what this layer's chart reports as drawn (`mute`: kept back, as one that has not drawn yet)
    const report = useContext(LayerPaintContext)
    const heard = useMemo(() => (r) => { if (H.mute) return; H.said.set(k, r); report(r) }, [report])
    useLayoutEffect(() => { H.tell.set(k, report) })
    useLayoutEffect(() => { H.atTf?.(k, p.tf) }, [p.tf])
    const tell = useRef(null)
    tell.current = p.onDateNavApi
    const onDateNavApi = useMemo(() => (api) => tell.current(api && { ...api, goToDate: () => { H.went.push(k) } }), [])
    return <><i hidden data-given={k} /><AxisShareContext.Provider value={shares}><LayerPaintContext.Provider value={heard}><Real {...p} onDateNavApi={onDateNavApi} /></LayerPaintContext.Provider></AxisShareContext.Provider></>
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
  Object.assign(H, { prefs: {}, writes: [], cell: {}, went: [], renders: [], broken: null, mute: false, atTf: null, stats: [], moved: [] }); H.given.clear(); H.said.clear(); H.tell.clear(); H.wide.clear(); H.axis.clear(); H.share.clear(); H.registry.current.clear()
  M.nf.__resetScanForTests(); M.nf.__setNeighborFramesForTests(true); M.dbm.__setDoubleBufferForTests(true); M.dbm.__resetDoubleBufferStatsForTests()
  M.pb.__resetPressBoardForTests(); M.sw.__setGridAxisKeepForTests(true); M.sw.__setGridTypedLayerForTests(true); M.sw.__setGridOwnFrameForTests(true); M.uni.__resetTickerUniverseForTests()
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
  await wait(300); cleanup(); M.sw.__setGridOwnFrameForTests(null); M.sw.__setGridTypedLayerForTests(null); M.sw.__setGridAxisKeepForTests(null); delete navigator.deviceMemory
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

let setLook
function Host() { mc = M.useState(); const [look, set] = useState(null); setLook = set; return <M.Grid mc={mc} writeMainChart={writeMain} mainChartSource={look} /> }
const open = async (syms = ['NVDA', 'AMD', 'ARM', 'AVGO'], more = {}) => {
  writeMain.mockClear()
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x2', cells: syms.map((sym, i) => ({ id: IDS[i], sym, tf: 'D' })), ...more }) }
  render(<MemoryRouter><M.AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Host /></SWRConfig></M.AuthContext.Provider></MemoryRouter>)
  for (const [i, s] of syms.entries()) await waitFor(() => expect(pricesOf(layer(IDS[i], 'front') || cellEl(IDS[i])), `cell ${i}`).toEqual([PRICE[s]]), { timeout: 20000 })
  await wait(500)
}
/** The keyboard into a cell, as a click on its chart leaves it. */
const focus = async (id) => {
  const el = cellEl(id).querySelector('[tabindex="0"][class*="cellChart"]')
  fireEvent.pointerDown(el); fireEvent.mouseDown(el)
  act(() => { el.focus() })
  fireEvent.pointerUp(el); fireEvent.mouseUp(el); fireEvent.click(el)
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
/** Enter as the browser sends it, and what the frame of that very press shows: the event's own task and its microtasks, nothing after them. */
const enterAlone = async (id) => {
  const prepared = layer(id, 'shadow'), was = stats().flips, env = globalThis.IS_REACT_ACT_ENVIRONMENT
  H.renders = []
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    for (let n = 0; n < 20; n++) await Promise.resolve()
    return { front: !!prepared && layer(id, 'front') === prepared, prices: pricesOf(layer(id, 'front')), flips: stats().flips - was, renders: [...new Set(H.renders)], cell: H.cell[id].sym }
  } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = env }
}
const ready = async (id, s) => { await type(id, s); await drawn(id, s); await wait(400) }

describe('a ticker typed into a cell of the grid', () => {
  it('G1 is there before Enter, and no other cell hears of it', async () => {
    await open()
    expect(document.querySelectorAll('[data-db-layer="shadow"]').length, 'nobody is typing').toBe(0)
    expect(document.querySelectorAll('[data-axis-kept][data-typed-layer]').length, 'the measurement can see both').toBe(1)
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
    fireEvent.mouseDown(input().closest('[class*="backdrop"]'))   // (a click beside the search closes it)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search symbol or company' })).toBe(null))
    await focus('c1')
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
    H.moved = []
    await round(() => spoken(frontOf('c1')))
    expect([...new Set(H.moved)], 'the hidden one is kept at the view the front followed to').toEqual([Number(was.at(-1))])
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    act(() => { frontOf('c0').onCrosshairMove({ time: '2026-11-09' }) })
    const c1 = hear('c1', keyOf(layer('c1', 'front')).at(-1))
    expect(enter('c0').front, why()).toBe(true)
    expect(keyOf(layer('c0', 'front')), 'NON-VACUITY: the other layer').not.toBe(was)
    expect(c1.cross, 'the line of the chart that went is taken off').toEqual([null])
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
    const kept = [H.writes.at(-1)[1]].map(v => (typeof v === 'string' ? JSON.parse(v) : v).cells[0])[0]
    expect([kept.sym, kept.tf, kept.settings ?? null, kept.chartType ?? null]).toEqual(['TSLA', 'D', null, null])
    act(() => { frontOf('c0').onSettingsPersist({ from: 'the front' }) })
    expect(writeMain, 'CONTROL: an edit on the chart in front is the main chart\'s').toHaveBeenCalledWith({ from: 'the front' })
  }, 300_000)

  it('G7 the pointer crossing the grid', async () => {
    await open()
    await focus('c0'); await built('c0')
    // (about 7 s after it opened every chart of a grid renders once by itself, pointer or none, and on a slow machine that falls into the
    // crossing: a second one is clean then. A crossing that renders charts does it each time.)
    for (let n = 0; n < 3 && (n === 0 || H.renders.length); n++) {
      await wait(500)
      H.renders = []
      for (const id of ['c1', 'c2', 'c3', 'c0', 'c2']) { for (const el of [cellEl(id).parentElement, cellEl(id)]) { fireEvent.pointerEnter(el); fireEvent.mouseEnter(el) } await wait(30) }
      expect(IDS.filter(id => layer(id, 'shadow'))).toEqual(['c0'])
    }
    expect(H.renders).toEqual([])
  }, 300_000)

  it('G8 the shared price axis', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    const told = [], hid = keyOf(layer('c0', 'shadow')), c1 = H.share.get(keyOf(layer('c1', 'front')))
    const needs = (k, w) => { H.wide.set(k, w); H.axis.get(k)(w) }
    c1.subscribe(w => told.push(w))
    needs(hid, 540)
    expect(told, 'hidden: it asks for nothing').toEqual([])
    expect(enter('c0'), why()).toEqual(FLIP('TSLA'))
    expect([told[0], c1.get()], 'the front: the column is as wide as it needs').toEqual([540, 540])
    // ...and the chart it replaced no longer sets the column
    needs(hid, 900)
    expect(c1.get()).toBe(900)
    expect((await typed('c0', 'META')).front, why()).toBe(true)
    await wait(300)
    // (pressSwitch `uct.grid.axisStill`: while somebody looks it stands still, and no other cell hears a word)
    expect([c1.get(), told.at(-1)]).toEqual([900, 900])
    expect(document.querySelectorAll('[data-axis-still]').length, 'the measurement can see it').toBe(1)
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try { act(() => { document.dispatchEvent(new Event('visibilitychange')) }); await wait(1300) } finally { seen.mockRestore() }
    expect(c1.get(), 'the page in the background').toBe(60)
  }, 300_000)

  it('G8b its switch off: the column narrows in the press', async () => {
    M.sw.__setGridAxisStillForTests(false)
    try {
      await open()
      await focus('c0'); await built('c0')
      const c1 = H.share.get(keyOf(layer('c1', 'front'))), front = keyOf(layer('c0', 'front'))
      H.wide.set(front, 900); H.axis.get(front)(900)
      expect([c1.get(), document.querySelectorAll('[data-axis-still]').length]).toEqual([900, 0])
      expect((await typed('c0', 'META')).front, why()).toBe(true)
      await wait(300)
      expect(c1.get()).toBe(60)
    } finally { M.sw.__setGridAxisStillForTests(null) }
  }, 300_000)

  it('G9 another timeframe with a ticker standing ready', async () => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA')
    const bars = role => chartIn(layer('c0', role)).series.filter(s => s.kind === 'candle').at(-1).points.length
    const daily = bars('shadow')
    let late = null
    H.atTf = (k, tf) => { if (tf === 'W' && k === keyOf(layer('c0', 'front'))) late = hiddenOf('c0').tf }
    act(() => { mc.updateCellAt(0, { ...mc.state.cells[0], tf: 'W' }) })
    expect(late, 'the chart on screen is drawn at it first').toBe('D')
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
    expect(doors(), 'in the flip itself').toEqual([keyOf(layer('c0', 'front')), true])
    await wait(300)
    expect(doors(), 'and after it').toEqual([keyOf(layer('c0', 'front')), true])
    expect(H.went.at(-1), 'NON-VACUITY: the other layer').not.toBe(was)
  }, 300_000)

  it('G11 a hidden chart that broke', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    H.broken = 'TSLA'
    act(() => { mc.setSyncCrosshair(!mc.state.syncCrosshair) })   // (any render of the cell; how its charts look is the same)
    await waitFor(() => expect(layer('c0', 'shadow').querySelector('[role="alert"]')).toBeTruthy(), { timeout: 5000 })
    expect(layer('c0', 'front').querySelector('[role="alert"]')).toBe(null)
    expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.NVDA])
    H.broken = null
    expect(enter('c0').front, 'never the broken one').toBe(false)
    await waitFor(() => expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
    quiet.mockRestore()
  }, 300_000)

  it.each([
    ['a setting', () => setLook({ candleStyle: 'x' }), () => {}],
    // (a live price's pass of the timeframe before, between the two)
    ['a timeframe', () => mc.updateCellAt(0, { ...mc.state.cells[0], tf: 'W' }), (k, tf) => { const h = keyOf(layer('c0', 'shadow')); if (tf === 'W' && k !== h && k.startsWith('c0')) H.tell.get(h)(H.said.get(h)) }],
  ])('G12 %s changed, and the hidden chart has not drawn it', async (_, change, between) => {
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA'); await wait(400)
    H.mute = true; H.atTf = between
    act(change)
    await wait(100)
    expect(enter('c0').front, why()).toBe(false)
    H.mute = false; H.atTf = null
    await waitFor(() => expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
  }, 300_000)

  it('G13 each chart its own earnings date, the header the front chart\'s stats', async () => {
    const DATES = { NVDA: '2026-11-19', TSLA: '2026-12-02' }
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => {
      const t = /\/(NVDA|TSLA)\b/.exec(String(u))?.[1], r = await plain(u, o)
      return t && !/\/api\/bars/.test(String(u)) ? { ...r, json: async () => ({ next_earnings: DATES[t] }) } : r
    })
    await open()
    await focus('c0'); await built('c0')
    await type('c0', 'TSLA'); await drawn('c0', 'TSLA')
    await waitFor(() => expect([frontOf('c0'), hiddenOf('c0')].map(p => p.nextEarningsHint)).toEqual([DATES.NVDA, DATES.TSLA]), { timeout: 5000 })
    await wait(400)
    H.stats = []
    act(() => { hiddenOf('c0').onHeaderCustomStats({ of: 'TSLA' }) })
    expect(H.stats, 'hidden').toEqual([])
    expect(enter('c0'), why()).toEqual(FLIP('TSLA'))
    expect(H.stats, 'shown').toEqual([{ of: 'TSLA' }])
    act(() => { frontOf('c0').onHeaderCustomStats({ of: 'TSLA', now: 2 }) })
    expect(H.stats.length, 'and what it says from then on').toBe(2)
  }, 300_000)

  it('G15 (red first) is on screen in the press\'s own frame, its name with it, and nothing moves after', async () => {
    await open()
    await focus('c0'); await built('c0')
    await ready('c0', 'TSLA')
    expect(await enterAlone('c0'), why()).toEqual({ ...FLIP('TSLA'), cell: 'TSLA' })
    const c = chartIn(layer('c0', 'front')), n = c.drawn.length, flips = stats().flips
    await wait(1000)
    expect([new Set(c.drawn.slice(n - 1)).size, stats().flips - flips, pricesOf(layer('c0', 'front'))]).toEqual([1, 0, [PRICE.TSLA]])
    expect(mc.state.cells.map(x => x.sym)).toEqual(['TSLA', 'AMD', 'ARM', 'AVGO'])
    // the next one, back to the ticker that was there, and one that nobody drew: never the chart before last in between
    await ready('c0', 'META')
    expect(await enterAlone('c0'), `again: ${why()}`).toEqual({ ...FLIP('META'), cell: 'META' })
    await wait(300)
    await ready('c0', 'NVDA')
    expect(await enterAlone('c0'), `and back: ${why()}`).toEqual({ ...FLIP('NVDA'), cell: 'NVDA' })
    H.mute = true
    await type('c0', 'QQQ')
    const seen = [(await enterAlone('c0')).prices]
    H.mute = false
    await waitFor(() => { seen.push(pricesOf(layer('c0', 'front'))); expect(seen.at(-1)).toEqual([PRICE.QQQ]) }, { timeout: 5000 })
    expect([...new Set(seen.flat())].filter(p => ![PRICE.NVDA, PRICE.QQQ].includes(p))).toEqual([])
  }, 300_000)

  it('G16 CONTROL its switch off: the press leaves it to React\'s second render, a task later', async () => {
    M.sw.__setGridOwnFrameForTests(false)
    await open()
    await focus('c0'); await built('c0')
    await ready('c0', 'TSLA')
    expect(await enterAlone('c0'), why()).toMatchObject({ front: false, prices: [PRICE.NVDA], flips: 0 })
    await waitFor(() => expect(pricesOf(layer('c0', 'front'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
    expect(stats().flips).toBe(1)
  }, 300_000)

  it('G17 every place in the mount queue taken: on screen already, it waits for none, and its name comes with it', async () => {
    await open()
    await focus('c0'); await built('c0')
    await ready('c0', 'TSLA')
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn((u, o) => (/\/api\/bars(?:-history)?\/(META|SPY|QQQ)/.test(String(u)) ? new Promise(() => {}) : plain(u, o)))
    act(() => { ['META', 'SPY', 'QQQ'].forEach((sym, i) => mc.updateCellAt(i + 1, { ...mc.state.cells[i + 1], sym })) })
    await wait(50)
    expect(await enterAlone('c0'), why()).toEqual({ ...FLIP('TSLA'), cell: 'TSLA' })
  }, 300_000)

  it('G18 Groups mode, where the list decides what the cell gets: nothing is shown ahead of it', async () => {
    await open()
    act(() => { mc.setGroupsMode(true) })
    await focus('c0'); await built('c0')
    await ready('c0', 'TSLA')
    expect(await enterAlone('c0'), why()).toMatchObject({ front: false, prices: [PRICE.NVDA], flips: 0 })
  }, 300_000)

  it.each([
    ['its switch off', () => M.sw.__setGridTypedLayerForTests(false)],
    ['the lasting axis share off', () => M.sw.__setGridAxisKeepForTests(false)],
    ['the double buffer off, or a touch screen', () => M.dbm.__setDoubleBufferForTests(false)],
    ['4 GB of memory', () => { Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 4 }) }],
  ])('G14 one chart a cell with %s', async (_, set) => {
    set()
    await open()
    await focus('c0')
    await type('c0', 'TSLA'); await wait(600)
    expect(document.querySelectorAll('[data-db-layer], [data-typed-layer]').length).toBe(0)
    expect(M.nf.typedNextFor('NVDA')).toBe(null)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(pricesOf(cellEl('c0'))).toEqual([PRICE.TSLA]), { timeout: 5000 })
    expect(stats().flips).toBe(0)
  }, 300_000)
})
