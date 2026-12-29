// ⚡⚡ (2026-12-28, the review of #6671, findings 2 and 5) THE REAL CHART THROUGH THE FRESHEN. The press's freshener
// (useDoubleBuffer `run`) runs a hidden layer's WAITING re-render as one synchronous pass, frames the layer, asks the
// unchanged proof and swaps. Its unit rails drive a mocked chart that reports from a layout effect. Here the real
// StockChart reads the real bar store inside a hidden CURRENT layer (the double buffer's), over the library double of
// StockChart.thinNameAppend (the library's own rules: the right offset counted from the newest real bar, kept when a
// bar is appended to a view that shows the newest one, and a set range applied at its next draw):
//   R1 (C5 of the review) the server's answer lands while the layer is hidden, its re-render waits (hasPendingCurrent),
//      and `runSyncPass(() => flushSync(() => flushCurrentNow(layer)))` draws the store's rows of now AND REPORTS them
//      before it returns: a chart that reported a task later would have every freshen refused (and stopped for 20 s)
//   R2 (finding 2) THE VIEW A FRESHENED SWAP SHOWS IS THE VIEW A REACT SWITCH DRAWS. A daily chart drawn hidden before
//      today's bar is pinned with a reserve for the session it does not hold. The freshen draws today's bar and the
//      reserve goes; the pass states its view again, for the library's next draw, as the distance from the newest bar it
//      had. Right after the pass the chart READS at its pin; once the library has drawn it stands a reserve's width left
//      of it. Framed as useDoubleBuffer's `run` frames it (mirrorNow: doubleBuffer mirrorFrameFor with `restate`, then
//      the chart's restoreView) and then shown, it ends on the visible range the front chart ends on when React switches
//      it to a symbol whose rows hold today's bar
//   R3 CONTROL: the same press without that frame leaves the newest bar a reserve's width left of the pin, and nothing
//      moves it afterwards (the quiet task after a hidden pass skips a layer that became the front)
// The frame's own arithmetic is doubleBuffer.test.js; that `run` states it between the flush and the proof is
// useDoubleBuffer.freshen.test.jsx F13. All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, empties: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const W = 600
  const ts = {
    points: [], base: null, rightOffset: 0, barSpacing: 6, opts: { shiftVisibleRangeOnNewBar: true },
    subs: new Set(),
  }
  T.ts = ts
  const isWs = (p) => p && p.open === undefined && p.value === undefined
  const recompute = () => {
    const oldPts = ts.points
    const oldBase = ts.base
    const set = new Set()
    let newBase = null
    for (const s of T.series) for (const p of s.__data) set.add(p.time)
    const pts = [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))   // (daily times are date strings)
    for (const s of T.series) {
      for (let i = s.__data.length - 1; i >= 0; i--) {
        if (!isWs(s.__data[i])) { const ix = pts.indexOf(s.__data[i].time); if (newBase == null || ix > newBase) newBase = ix; break }
      }
    }
    const same = oldPts.length === pts.length && oldPts.every((t, i) => t === pts[i])
    if (oldPts.length && pts.length && oldBase != null && newBase != null) {
      const to = oldBase + ts.rightOffset
      const from = to - W / ts.barSpacing + 1
      const lastVisible = oldBase >= from && oldBase <= to
      const leftShift = pts[0] < oldPts[0]
      // LWC compares base INDEXES; with a prepend the old base moves right by the prepend count.
      const prepended = leftShift ? pts.indexOf(oldPts[0]) : 0
      const added = newBase > oldBase + prepended
      const needShift = lastVisible && !same && ts.opts.shiftVisibleRangeOnNewBar
      if (added && !leftShift && !needShift) ts.rightOffset -= (newBase - oldBase)
    }
    ts.points = pts
    ts.base = newBase
  }
  const makeSeries = (ctor, options) => {
    const s = {
      __ctor: ctor, __options: { ...(options || {}) }, __data: [],
      setData: (d) => { if (!(d || []).length && s.__ctor === real.CandlestickSeries) T.empties.push(Date.now()); s.__data = [...(d || [])]; recompute() },
      update: (p, historical) => {
        if (!p) return
        const i = s.__data.findIndex(d => d.time === p.time)
        if (historical) { if (i < 0) throw new Error('missing'); s.__data[i] = p; return }
        const last = s.__data[s.__data.length - 1]
        if (last && p.time < last.time) throw new Error('Cannot update oldest data')
        if (last && last.time === p.time) s.__data = [...s.__data.slice(0, -1), p]
        else s.__data = [...s.__data, p]
        recompute()
      },
      applyOptions: (o) => { Object.assign(s.__options, o || {}) },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => s.__options,
      moveToPane: () => {}, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      dataByIndex: () => null, data: () => s.__data, barsInLogicalRange: () => null,
      priceFormatter: () => ({ format: (p) => String(p) }),
    }
    T.series.push(s)
    return s
  }
  const range = () => {
    if (ts.base == null) return null
    const to = ts.base + ts.rightOffset
    return { from: to - W / ts.barSpacing + 1, to }
  }
  const timeScale = new Proxy({
    applyOptions: (o) => { Object.assign(ts.opts, o || {}); if (o && Number.isFinite(o.barSpacing)) ts.barSpacing = o.barSpacing },
    // ⭐ as the library does it: a set range waits for its next draw (model `_internal_setTargetLogicalRange`), in PLACES on
    // the axis as it is then
    setVisibleLogicalRange: (range) => {
      ts.target = range
      requestAnimationFrame(() => {
        if (ts.target !== range || ts.base == null) return
        ts.target = null
        ts.barSpacing = W / (range.to - range.from + 1)
        ts.rightOffset = range.to - ts.base
      })
    },
    timeToIndex: (t) => { const ix = ts.points.indexOf(t); return ix < 0 ? null : ix },
    getVisibleLogicalRange: () => range(),
    getVisibleRange: () => null, setVisibleRange: () => {}, fitContent: () => {},
    scrollToPosition: (p) => { ts.rightOffset = p }, scrollPosition: () => ts.rightOffset,
    timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    options: () => ({ ...ts.opts, barSpacing: ts.barSpacing, rightOffset: ts.rightOffset }),
    width: () => W, height: () => 40,
    barSpacing: () => ts.barSpacing,
  }, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : () => undefined) })
  const chart = {
    addSeries: (ctor, options) => makeSeries(ctor, options),
    addCustomSeries: (_i, options) => makeSeries('custom', options),
    removeSeries: (s) => { const i = T.series.indexOf(s); if (i >= 0) T.series.splice(i, 1); recompute() },
    applyOptions: (o) => { if (o?.timeScale) Object.assign(ts.opts, o.timeScale) },
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    paneSize: () => ({ width: W, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [0, 1, 2, 3].map(() => ({
      getHeight: () => 300, setHeight: () => {}, getHTMLElement: () => document.createElement('div'),
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    })),
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return { ...real, createChart: (_el, o) => { if (o?.timeScale) Object.assign(ts.opts, o.timeScale); return chart }, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
vi.mock('../utils/barsIDB', async (orig) => {
  const real = await orig()
  return { ...real, idbGet: async () => null, idbPut: async () => {} }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
// The push stream is NOT mocked away: tests drive Writer B through the captured onBar.
vi.mock('../hooks/useRealtimeBars', () => ({ default: ({ onBar }) => { T.onBar = onBar; return T.push || {} } }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
HTMLCanvasElement.prototype.getContext = function getContext() {
  const ctx = { canvas: null, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: () => {} }), getImageData: () => ({ data: [] }) }
  for (const m of ['clearRect', 'fillRect', 'strokeRect', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'stroke', 'fill', 'save', 'restore', 'setLineDash', 'translate', 'scale', 'rotate', 'setTransform', 'quadraticCurveTo', 'bezierCurveTo', 'ellipse', 'rect', 'clip', 'drawImage', 'putImageData']) ctx[m] = () => {}
  return ctx
}

// Wed 2026-11-11 12:47:20 ET (EST = UTC-5): mid-session. Today's daily bar is forming; yesterday's is the newest sealed one.
const NOW_ISO = '2026-11-11T17:47:20Z'
const clock = pinWallClock(NOW_ISO)
afterAll(() => clock.restore())
const TODAY = '2026-11-11', YDAY = '2026-11-10'

let StockChart, BoardVisibilityContext, createBoardVisibility, hasPendingCurrent, flushCurrentNow, runSyncPass
let LayerPaintContext, mirrorFrameFor, mirrorStillFits, getBarStore, keyOf
let _real = null

/** weekday ISO dates, oldest first, ending at `last` (inclusive) */
function weekdays(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out.reverse()
}
// a price that depends on the DAY only: every copy of a day is the same bar
const dayBar = (t) => {
  const k = Math.floor(Date.parse(`${t}T00:00:00Z`) / 86400000)
  const c = 20 + (k % 400) * 0.25
  return { t, o: c, h: c + 1, l: c - 1, c, v: 1000 }
}
const ROWS = 400
/** the newest day the server holds for a symbol (default: today) */
const lastDay = {}
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const h = /\/api\/bars-history\/([^?]+)/.exec(u)
    if (h) return Promise.resolve(ok({ ticker: h[1], tf: 'D', sealed: true, last_sealed: YDAY, bars: weekdays(ROWS, YDAY).map(dayBar) }))
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    if (!m) return Promise.resolve(ok({}))
    if (m[2] !== 'D') return Promise.resolve(ok({ ticker: m[1], tf: m[2], bars: [] }))
    const last = lastDay[m[1]] || TODAY
    // (the same first row whatever the newest day: today's answer is yesterday's rows and one more)
    return new Promise((res) => setTimeout(() => res(ok({ ticker: m[1], tf: 'D', bars: weekdays(last === TODAY ? ROWS + 1 : ROWS, last).map(dayBar) })), 20))
  }))
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
const candle = () => T.series.find((s) => s.__ctor === _real.CandlestickSeries)
const realCandles = () => (candle()?.__data || []).filter((p) => p.open !== undefined)
const dayOf = (t) => (typeof t === 'string' ? t.slice(0, 10) : t && typeof t === 'object' ? `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}` : String(t))
const newestDay = () => dayOf(realCandles().at(-1)?.time)
const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v)
/** the view's right edge counted from the newest real candle, in the library's own places (what the member sees) */
const gap = () => r3(T.ts.rightOffset)
const viewOf = (api) => { const m = api.getDateMeta(); return { fromRight: r3(m.frame.fromRight), toRight: r3(m.frame.toRight), width: r3(m.frame.fromRight - m.frame.toRight), reserve: m.pinReserve ?? null, rows: m.rows } }
/** a new chart on the library double (one chart at a time: the double holds one axis) */
function resetLib() {
  cleanup()
  T.series.length = 0
  // (the double's axis exists once the library has been imported: with the chart)
  if (T.ts) { T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6; T.ts.target = null }
}

beforeEach(async () => {
  clock.retarget(NOW_ISO)
  resetLib()
  for (const k of Object.keys(lastDay)) delete lastDay[k]
  _real = await vi.importActual('lightweight-charts')
  try { localStorage.clear(); localStorage.setItem('barspack.version', YDAY); localStorage.setItem('uct.intradayLoadAnchor.enabled', '1') } catch { /* jsdom has it */ }
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default
  expect(mod.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  ;({ BoardVisibilityContext, createBoardVisibility, hasPendingCurrent, flushCurrentNow, runSyncPass } = await import('./chart/boardVisibility'))
  ;({ LayerPaintContext } = await import('./chart/layerPaint'))
  ;({ mirrorFrameFor, mirrorStillFits } = await import('./chart/doubleBuffer'))
  ;({ getBarStore } = await import('../data/barStore'))
  ;({ keyOf } = await import('../data/barStore/types'))
}, 60_000)   // (the cold import of StockChart)

function Pane({ sym, vis = null, onReport = null, onApi }) {
  const chart = <StockChart sym={sym} tf="D" backgroundWarm={false} forceExtendedHours={false} onDateNavApi={onApi} />
  if (!vis) return chart
  return (
    <LayerPaintContext.Provider value={onReport}>
      <BoardVisibilityContext.Provider value={vis}>{chart}</BoardVisibilityContext.Provider>
    </LayerPaintContext.Provider>
  )
}

/** The double buffer's hidden layer: a CURRENT layer, hidden from its mount, whose chart draws `sym` as the server holds
 *  it BEFORE today's bar and reports. */
async function mountHidden(sym) {
  resetLib()
  lastDay[sym] = YDAY
  serve()
  const reports = []
  const box = { api: null }
  const vis = createBoardVisibility({ layer: true, current: true })
  vis.state = 'hidden'
  const view = render(<Pane sym={sym} vis={vis} onReport={(r) => reports.push(r)} onApi={(a) => { if (a) box.api = a }} />)
  const drew = await until(() => reports.some((r) => r.sym === sym) && realCandles().length > 50 && newestDay() === YDAY, 12_000)
  expect(drew, `NON-VACUITY: the hidden layer drew ${sym} through ${YDAY} and reported (candles ${realCandles().length}, newest ${newestDay()}, reports ${reports.length})`).toBe(true)
  await wait(800)   // (its split pass ended, the store at rest)
  expect(hasPendingCurrent(vis), 'NON-VACUITY: nothing waits on the layer at rest').toBe(false)
  lastDay[sym] = TODAY   // (whatever the store asks from here on, the server holds today's bar)
  return { sym, key: keyOf({ sym, tf: 'D' }), vis, view, reports, api: () => box.api }
}

/** THE PRESS. Today's bar lands in the store while the layer is hidden (its re-render WAITS), and the freshener runs:
 *  that re-render as ONE synchronous pass (useDoubleBuffer `run`), the layer framed against the front (`frontMeta`: the
 *  fix of finding 2; null: not framed), then shown as the swap shows it. Everything in `seen` is read INSIDE the press,
 *  before the synchronous pass's caller gets control back. */
function press(x, { frontMeta = null } = {}) {
  const reg = getBarStore().registry
  let seen = null
  act(() => {
    const before = { reports: x.reports.length, candles: realCandles().length, bars: x.reports.at(-1)?.bars?.length ?? 0 }
    reg.dispatch(x.key, { type: 'rest-full', key: x.key, gen: reg.getSnapshot(x.key).gen, payload: { ticker: x.sym, tf: 'D', bars: weekdays(ROWS + 1, TODAY).map(dayBar) } })
    const pending = hasPendingCurrent(x.vis)
    const drawnBefore = newestDay()
    const apiWas = x.api()
    const gapWas = gap()
    let ran = 0
    runSyncPass(() => flushSync(() => { ran = flushCurrentNow(x.vis) }))
    seen = {
      pending, drawnBefore, ran,
      reports: x.reports.length - before.reports, report: x.reports.at(-1), barsWas: before.bars,
      candles: realCandles().length - before.candles, newest: newestDay(), stillPending: hasPendingCurrent(x.vis), framed: null,
      // (diagnostics) what the chart says of itself right after the pass, before any draw
      after: (() => { try { const m = x.api().getDateMeta(); return { ...viewOf(x.api()), plot: m.plotWidthPx ?? null, gapWas, gap: gap(), sameApi: x.api() === apiWas } } catch (e) { return String(e) } })(),
    }
    if (frontMeta) {
      // useDoubleBuffer mirrorNow, as `run` calls it between the flush and the proof (restated: mirrorFrameFor `restate`)
      const f = mirrorFrameFor(frontMeta, x.api().getDateMeta(), { tf: 'D', restate: true })
      seen.framed = f ? { fromRight: r3(f.fromRight), toRight: r3(f.toRight) } : false
      if (f && mirrorStillFits(f, frontMeta)) x.api().restoreView(f)
    }
    // the swap (useDoubleBuffer `apply`): the layer shown, its bars proved the store's
    x.vis.showsCurrent = true
    try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false }
  })
  return seen
}

/** THE REACT SWITCH of the same press: the front chart on FRT (drawn through today), re-rendered with a symbol whose
 *  rows hold today's bar. Returns the front's view before the press (what the mirror reads) and the view it ends on. */
async function reactSwitch() {
  resetLib()
  serve()
  let api = null
  const onApi = (a) => { if (a) api = a }
  const view = render(<Pane sym="FRT" onApi={onApi} />)
  expect(await until(() => realCandles().length > 50 && newestDay() === TODAY, 12_000), `NON-VACUITY: the front drew FRT through ${TODAY} (candles ${realCandles().length}, newest ${newestDay()})`).toBe(true)
  await wait(800)
  const frontMeta = api.getDateMeta()
  expect(frontMeta?.frame, 'NON-VACUITY: the front is framed').toBeTruthy()
  const front = { ...viewOf(api), gap: gap() }
  view.rerender(<Pane sym="NRM" onApi={onApi} />)
  await wait(1500)
  expect(newestDay(), 'NON-VACUITY: the switched chart drew through today').toBe(TODAY)
  const normal = { ...viewOf(api), gap: gap() }
  return { frontMeta, front, normal }
}

/** The hidden layer on `sym`, framed once at rest as the quiet task after its report frames it (useDoubleBuffer mirrorSoon). */
async function hiddenFramed(sym, frontMeta) {
  const x = await mountHidden(sym)
  expect(x.api()?.getDateMeta?.()?.frame, 'NON-VACUITY: the hidden chart reports its frame').toBeTruthy()
  const f0 = mirrorFrameFor(frontMeta, x.api().getDateMeta(), { tf: 'D' })
  if (f0 && mirrorStillFits(f0, frontMeta)) act(() => { x.api().restoreView(f0) })
  await wait(200)
  return { x, atRest: { ...viewOf(x.api()), gap: gap() } }
}

describe('the real StockChart through the press freshener', () => {
  it('R1 a waiting re-render run as one synchronous pass draws the store rows of now and reports before it returns', async () => {
    const x = await mountHidden('SYN')
    const seen = press(x)
    expect(seen.drawnBefore, 'NON-VACUITY: the hidden chart had not drawn today yet').toBe(YDAY)
    expect(seen.pending, 'NON-VACUITY: the hidden layer re-render was waiting when the freshen ran').toBe(true)
    expect(seen.ran, 'the flush ran nothing').toBeGreaterThan(0)
    expect(seen.newest, 'the pass did not draw the new bar inside the call').toBe(TODAY)
    expect(seen.candles).toBe(1)
    expect(seen.reports, 'the chart did not report inside the synchronous pass: every freshen would be refused').toBeGreaterThan(0)
    expect(seen.report.sym).toBe('SYN')
    expect(seen.report.bars.length, 'the report is not of the rows the store holds now').toBe(seen.barsWas + 1)
    expect(seen.stillPending, 'work was left waiting on the layer').toBe(false)
    // ...and nothing of it is drawn or reported again afterwards
    const reports = x.reports.length, n = realCandles().length
    await wait(600)
    expect(x.reports.length, 'reported again after the press').toBe(reports)
    expect(realCandles().length).toBe(n)
  }, 60_000)

  it('R2 a freshened swap ends on the visible range a React switch gives for the same press', async () => {
    const { frontMeta, front, normal } = await reactSwitch()
    expect(normal.width, 'NON-VACUITY: the React switch keeps the front width').toBeCloseTo(front.width, 1)
    const { x, atRest } = await hiddenFramed('FSH', frontMeta)
    expect(atRest.reserve, 'NON-VACUITY: the hidden layer is pinned with a reserve for the session it does not hold yet').toBeGreaterThan(0)
    expect(atRest.gap, 'NON-VACUITY: ...so its newest bar stands that much left of where the front has its own').toBeGreaterThan(normal.gap + 0.5)
    const seen = press(x, { frontMeta })
    expect(seen.ran).toBeGreaterThan(0)
    expect(seen.reports).toBeGreaterThan(0)
    // right after its pass, before the library has drawn, the chart READS at the pin: the frame its pass stated is not
    // applied yet. A mirror that wrote only when the chart read off its pin wrote nothing here (the first fix of finding 2)
    expect(seen.after.gap, `NON-VACUITY: before the draw the chart reads at its pin (g${seen.after.gap}, the React switch g${normal.gap})`).toBeCloseTo(normal.gap, 1)
    expect(mirrorFrameFor(frontMeta, { ...frontMeta, frame: { ...frontMeta.frame }, pinReserve: 0 }, { tf: 'D' }), 'NON-VACUITY: unrestated, a chart that reads at its pin is given no frame').toBe(null)
    expect(seen.framed, 'the freshened layer was not framed').toBeTruthy()
    expect(seen.framed.toRight, `the frame is not the pin a React switch gives (${normal.toRight})`).toBeCloseTo(normal.toRight, 1)
    await wait(400)   // (the library draws: the stated range is applied)
    const fresh = { ...viewOf(x.api()), gap: gap() }
    const said = `freshened ${JSON.stringify(fresh)} against the React switch ${JSON.stringify(normal)}`
    expect(fresh.gap, `the newest bar is not where a React switch pins it: ${said}`).toBeCloseTo(normal.gap, 1)
    expect(fresh.width, `another width: ${said}`).toBeCloseTo(normal.width, 1)
    expect(fresh.toRight, said).toBeCloseTo(normal.toRight, 1)
    expect(fresh.fromRight, said).toBeCloseTo(normal.fromRight, 1)
  }, 90_000)

  it('R3 CONTROL: without the frame the freshened layer keeps the reserve it no longer has', async () => {
    const { frontMeta, normal } = await reactSwitch()
    const { x, atRest } = await hiddenFramed('CTL', frontMeta)
    const seen = press(x)   // not framed
    expect(seen.ran).toBeGreaterThan(0)
    await wait(400)
    const bare = { ...viewOf(x.api()), gap: gap() }
    const c = (v) => `g${v.gap} r${v.reserve}`
    const said = `not framed ${c(bare)}, right after the pass ${c(seen.after)}, at rest ${c(atRest)}, the React switch ${c(normal)}`
    expect(seen.after.gap, `NON-VACUITY: right after its pass the chart reads at the pin. ${said}`).toBeCloseTo(normal.gap, 1)
    expect(bare.reserve, `NON-VACUITY: today is drawn, the reserve went: ${said}`).toBe(0)
    expect(bare.gap - normal.gap, `the chart re-pinned by itself: the frame in the press would be for nothing. ${said}`).toBeGreaterThan(0.5)
    // ...and nothing moves it afterwards: the layer is the front, and the mirror never frames the front
    await wait(1500)
    expect(gap() - normal.gap, 'it was re-pinned later: a second picture after the swap').toBeGreaterThan(0.5)
  }, 90_000)
})
