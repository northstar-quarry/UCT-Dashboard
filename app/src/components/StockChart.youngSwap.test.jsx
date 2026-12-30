// ⛔⛔ (2026-12-29, chart/shadowWhole wholeWithoutJoin) A YOUNG STOCK'S CHART, SWAPPED TO, IS THE CHART THE NORMAL SWITCH DRAWS,
// AND NOTHING MOVES AFTERWARDS. The press now shows a finished hidden chart that is shorter than its view when its rows are
// proved to be the symbol's whole series. Here the REAL StockChart on the REAL library members run (testing/
// stockChartLibraryTrace.js) and the real bar store: a front chart on an old name, a hidden layer that went from that name to
// a young one (35 months, 30 weeks, 40 days), prepared as the double buffer prepares it (doubleBuffer mirrorFrameFor, the
// chart's restoreView), then shown as the double buffer shows it. The same press on a page without the hidden layer is the
// normal switch: the front chart re-rendered with the young name.
//   Y1 for M, W and D, at the default view and at a view the member zoomed (a lock, 150 bars wide): the same rows in every series, the same
//      visible range, the same price range, and the same drawing, call for call
//   Y2 the server's own answer lands two seconds after the swap (the device's whole copy was drawn): nothing on screen changes
//   Y3 CONTROL the deep history still due, or failed: the proof refuses this very chart
// All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// a Saturday: every session is closed, nothing forms
const clock = pinWallClock('2026-12-05T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

/** `n` closed periods of `tf`, oldest first */
function periods(tf, n) {
  const out = []
  const d = new Date(tf === 'M' ? '2026-12-01T00:00:00Z' : '2026-12-04T00:00:00Z')
  while (out.length < n) {
    if (tf !== 'D' || d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10))
    if (tf === 'M') d.setUTCMonth(d.getUTCMonth() - 1)
    else d.setUTCDate(d.getUTCDate() - (tf === 'W' ? 7 : 1))
  }
  return out.reverse()
}
const YOUNG = { M: 35, W: 30, D: 40 }
const bar = (sym) => (t) => {
  const i = Math.floor(Date.parse(`${t}T00:00:00Z`) / 86_400_000)
  const base = sym === 'OLD' ? 40 : 23
  const c = base + Math.sin(i / 37) * 6 + (i % 13) * 0.07
  return { t, o: +(c - 0.3).toFixed(2), h: +(c + 0.9).toFixed(2), l: +(c - 1.1).toFixed(2), c: +c.toFixed(2), v: 1000 + ((i * 7919) % 90000) }
}
const rowsOf = (sym, tf) => periods(tf, sym === 'OLD' ? 300 : YOUNG[tf]).map(bar(sym))
const unix = (t) => Date.parse(`${t}T00:00:00Z`) / 1000

const study = (defId, target = 'pane') => ({ instanceId: `t:${defId}`, defId, inputs: {}, hidden: false, placement: { target } })
const BOARD = Object.freeze({ indicatorInstances: [study('rsi'), study('macd'), study('atr'), study('bb', 'price')] })
const noop = () => {}

/** A page. `young`: what the server says of the young name: 'hangs' (the device's copy alone), 'due', 'failed' */
async function load(young) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return Promise.resolve(r) }
    const m = /\/api\/bars(-history)?\/([^?/]+)/.exec(u)
    if (!m) return ok({})
    const sym = m[2]
    const tf = /[?&]tf=([^&]+)/.exec(u)?.[1] || 'D'
    if (sym !== 'OLD' && sym !== 'YNG') return new Promise(() => {})
    if (sym === 'YNG' && young === 'hangs') return new Promise(() => {})
    if (m[1]) {
      if (sym === 'YNG' && young === 'due') return new Promise(() => {})
      if (sym === 'YNG') return Promise.reject(new Error('edge down'))
      return ok({ ticker: sym, tf, sealed: true, last_sealed: '2026-12-04', bars: rowsOf(sym, tf) })
    }
    return ok({ ticker: sym, tf, bars: rowsOf(sym, tf) })
  }))
  localStorage.clear()
  localStorage.setItem('uct.barsHistory.enabled', '1')
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    db: await import('./chart/doubleBuffer'),
    barsNowFor: (await import('./chart/useDoubleBuffer')).barsNowFor,
    whole: (await import('./chart/shadowWhole')).wholeWithoutJoin,
    complete: (await import('../data/barStore/prefetch')).historyComplete,
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  return M
}
const keyFor = (M, tf) => M.chartKeyFor({ sym: 'YNG', resolvedTf: tf, showExtended: false, replayCutoff: null, hasOverride: false })
const dispatch = (M, tf, type, payload) => { const key = keyFor(M, tf); M.store.registry.dispatch(key, { type, key, gen: M.store.registry.getSnapshot(key).gen, payload }) }
/** The device's copy of the young name, its whole series, in the store (as the device reader lands it and stamps it). */
function deviceCopy(M, tf) {
  const rows = rowsOf('YNG', tf).map((b) => ({ ...b, t: unix(b.t) }))
  const through = unix('2026-12-05')
  const key = keyFor(M, tf)
  vi.spyOn(M.store.persist, 'deviceThroughOf').mockImplementation((k) => (k === key ? through : null))
  vi.spyOn(M.store.persist, 'deviceWhole').mockImplementation((k) => k === key && M.store.registry.peek(key)?.bars?.[0]?.t === rows[0].t)
  M.store.registry.acquire(key)
  dispatch(M, tf, M.ACTION.DEVICE_HIT, { sym: 'YNG', bars: rows, saved_at: Date.now() - 3_600_000, through })
}
/** What one chart holds and shows: every series' rows and price range, the visible range, the drawing. */
function shown(M, chart) {
  const series = [...S.live.values()].filter((x) => x.chart === chart).map(({ s, kind }) => {
    let scale = null
    try { const r = s.priceScale().getVisibleRange(); scale = r && [+r.from.toFixed(6), +r.to.toFixed(6)] } catch { scale = 'n/a' }
    return `${kind} ${JSON.stringify(scale)} ${JSON.stringify(s.data(), (k, v) => (typeof v === 'number' ? +v.toFixed(9) : v))}`
  }).sort()
  const r = chart.timeScale().getVisibleLogicalRange()
  return { series, range: r && [+r.from.toFixed(4), +r.to.toFixed(4)], canvas: M.rec.drawingOf(chart) }
}
const candlesOf = (chart) => [...S.live.values()].find((x) => x.chart === chart && x.kind === 'candle')?.s.data().filter((p) => p.open !== undefined) || []
async function settle(pred, what) {
  const t0 = performance.now()
  while (!pred()) { if (performance.now() - t0 > 25_000) throw new Error(`never: ${what} (${S.charts.map((c) => candlesOf(c).length)} candles, library calls ${S.calls.length})`); await wait(20) }
  let n = S.calls.length
  for (let quiet = 0; quiet < 6;) { await wait(50); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}

/** One chart of the board: the front (no layer) or the hidden layer. */
function chartOf(M, tf, { layer = null, reports = null, box }) {
  const chart = (sym) => <M.StockChart sym={sym} tf={tf} backgroundWarm={false} forceExtendedHours={false} settingsOverride={BOARD} onSettingsPersist={noop} onDateNavApi={(a) => { if (a) box.api = a }} />
  return layer ? (sym) => (
    <M.LayerPaintContext.Provider value={(r) => reports.push(r)}>
      <M.vis.BoardVisibilityContext.Provider value={layer}>{chart(sym)}</M.vis.BoardVisibilityContext.Provider>
    </M.LayerPaintContext.Provider>
  ) : chart
}
/** The member's zoom on the front: 150 bars wide, the newest bar a little in from the right edge. */
const zoom = (box, tf) => act(() => {
  const lock = { anchorFrac: 0.9, width: 150, tf, top: null, bottom: null }
  box.api.restoreView({ fromRight: 0.9 * 150, toRight: -0.1 * 150, locked: true, lock })
})

/** The board with a hidden layer, its young chart drawn, reported and framed; not yet shown. */
async function hidden(M, tf, zoomed) {
  const F = { api: null }, H = { api: null }, reports = []
  const layer = M.vis.createBoardVisibility({ layer: true, current: true })
  layer.state = 'hidden'
  const front = chartOf(M, tf, { box: F })
  const hid = chartOf(M, tf, { layer, reports, box: H })
  render(front('OLD'))
  await settle(() => S.charts.length === 1 && candlesOf(S.charts[0]).length >= 200, 'the front drew the old name')
  if (zoomed) { zoom(F, tf); await settle(() => true, '') }
  const view = render(hid('OLD'))
  await settle(() => S.charts.length === 2 && candlesOf(S.charts[1]).length >= 200, 'the hidden layer drew the old name')
  view.rerender(hid('YNG'))
  await settle(() => Math.abs(candlesOf(S.charts[1]).length - YOUNG[tf]) <= 1 && reports.at(-1)?.sym === 'YNG', 'the hidden layer drew the young name and reported')
  const meta = () => [F.api.getDateMeta(), H.api.getDateMeta()]
  for (let i = 0; i < 3; i++) {                              // (the quiet task after each report: useDoubleBuffer mirrorSoon)
    const [fm, hm] = meta()
    const f = M.db.mirrorFrameFor(fm, hm, { tf })
    if (!f) break
    act(() => { H.api.restoreView(f) })
    await settle(() => true, '')
  }
  const [fm, hm] = meta()
  return { layer, reports, view: M.db.viewParity(fm, hm, { tf }), report: { ...reports.at(-1) }, chart: S.charts[1] }
}
/** The double buffer's show. */
const show = (layer) => { layer.showsCurrent = true; try { layer.flip('visible') } finally { layer.showsCurrent = false } }

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load('hangs') }, 60_000)   // (the cold import)

describe("a young stock's hidden chart, shown by the swap", () => {
  for (const tf of ['M', 'W', 'D']) {
    for (const zoomed of [false, true]) {
      it(`Y1 + Y2 ${tf}, ${zoomed ? 'the member zoomed' : 'the default view'}: what the normal switch draws, and still so after the server's answer`, async () => {
        const M = await load('hangs')
        deviceCopy(M, tf)
        const x = await hidden(M, tf, zoomed)
        expect(x.view, 'NON-VACUITY: shortness is the only difference').toBe('view-short')
        expect(M.barsNowFor(x.report)).toBe(x.report.bars)
        expect(M.complete('YNG', tf), 'NON-VACUITY: the old proof alone refuses it').toBe(false)
        expect(M.whole(x.report)).toBe(true)
        let atSwap = null
        act(() => { show(x.layer); atSwap = shown(M, x.chart) })
        expect(x.layer.state).toBe('visible')
        expect(atSwap.canvas.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(300)
        // Y2 the server's own answer, two seconds later (the same rows: a device pack is the server's own series)
        await wait(300)
        act(() => { dispatch(M, tf, M.ACTION.REST_FULL, { ticker: 'YNG', tf, bars: rowsOf('YNG', tf), history_from: rowsOf('YNG', tf)[0].t }) })
        expect(M.store.registry.peek(keyFor(M, tf)).restSeen ?? true, 'NON-VACUITY: it landed').toBeTruthy()
        await settle(() => true, '')
        const later = shown(M, x.chart)
        expect(later.series, 'a series got other rows or another price range after the swap').toEqual(atSwap.series)
        expect(later.range).toEqual(atSwap.range)
        expect(later.canvas, 'the picture moved after the swap').toEqual(atSwap.canvas)

        // the same press through the normal switch
        const N = await load('hangs')
        deviceCopy(N, tf)
        const box = { api: null }
        const front = chartOf(N, tf, { box })
        const view = render(front('OLD'))
        await settle(() => S.charts.length === 1 && candlesOf(S.charts[0]).length >= 200, 'the front drew the old name')
        if (zoomed) { zoom(box, tf); await settle(() => true, '') }
        view.rerender(front('YNG'))
        await settle(() => Math.abs(candlesOf(S.charts[0]).length - YOUNG[tf]) <= 1, 'the normal switch drew the young name')
        const normal = shown(N, S.charts[0])
        expect(atSwap.series, 'other rows or another price range than the normal switch').toEqual(normal.series)
        expect(atSwap.range, 'another view than the normal switch').toEqual(normal.range)
        expect(atSwap.canvas).toEqual(normal.canvas)
      }, 120_000)
    }
  }

  for (const young of ['due', 'failed']) {
    it(`Y3 CONTROL the deep history ${young === 'due' ? 'still due' : 'failed'}: the proof refuses the same chart`, async () => {
      const M = await load(young)
      const x = await hidden(M, 'M', false)
      expect(x.view, 'NON-VACUITY: the same short chart').toBe('view-short')
      expect(M.whole(x.report)).toBe(false)
    }, 120_000)
  }
})
