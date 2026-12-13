// ⭐ (2026-12-12, the extended-hours device sweep, ROADMAP-100 section 3: ESI / EGP / LKQ / VOD / WTFC) A FRAME THE
// DOUBLE BUFFER'S MIRROR WRITES (restoreView) IS STATED FROM THE NEWEST CANDLE ON THE AXIS AS IT IS, NOT IN CANDLE INDEXES.
//
// Measured: five weekly views flipped in 8 bars LEFT of their pin (the newest bar 1.88 bars past the right edge, the
// width the front's), then moved 8 bars right when the next answer re-pinned them. The library numbers its LOGICAL
// indices over every series' points; while a hidden chart's axis still holds points the candles do not (the previous
// timeframe's or symbol's series not yet replaced: a split hidden pass's remainder), the newest candle sits k slots
// right of its candle index. restoreView set `lastIdx - toRight` as a LOGICAL range, so the library stored a right
// offset k bars short, and when those points went the view slid k bars left. (getDateMeta reads its frame in the same
// candle indexes, so the mirror saw the hidden chart k bars off its pin and wrote, which is when it happened.)
// The fix restates the written frame as a distance from the newest real candle (timeToIndex), exactly as updateChart's
// pass and settleOnMetaLanded already do. The stand-in is tfFlipLockedParity's (the library's rightOffset rules) with
// the axis's timeToIndex. All prices are synthetic.
import { it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
// (R1/R2) the plot's width is the widget's (`baseW`) less the price axis (`axisOf(points)`: a test's labels per
// timeframe); with `lag` the axis is laid out a frame AFTER the data changes, as the library lays out in its paint, so a
// pass right after setData still reads the old width. A range wider than the plot holds at `minBarSpacing` is clamped
// with its right edge kept, as the library clamps it.
const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, baseW: 600, axisOf: null, lag: false }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const ts = {
    points: [], base: null, rightOffset: 0, barSpacing: 6, opts: { shiftVisibleRangeOnNewBar: true },
    subs: new Set(), W: 600,
  }
  T.ts = ts
  const layout = () => { ts.W = T.baseW - (T.axisOf ? T.axisOf(ts.points.length) : 0) }
  const relayout = () => { if (T.lag) setTimeout(layout, 16); else layout() }
  const isWs = (p) => p && p.open === undefined && p.value === undefined
  const recompute = () => {
    const oldPts = ts.points
    const oldBase = ts.base
    const set = new Set()
    let newBase = null
    for (const s of T.series) for (const p of s.__data) set.add(p.time)
    const pts = [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const s of T.series) {
      for (let i = s.__data.length - 1; i >= 0; i--) {
        if (!isWs(s.__data[i])) { const ix = pts.indexOf(s.__data[i].time); if (newBase == null || ix > newBase) newBase = ix; break }
      }
    }
    const same = oldPts.length === pts.length && oldPts.every((t, i) => t === pts[i])
    if (oldPts.length && pts.length && oldBase != null && newBase != null) {
      const to = oldBase + ts.rightOffset
      const from = to - ts.W / ts.barSpacing + 1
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
    relayout()
  }
  const makeSeries = (ctor, options) => {
    const s = {
      __ctor: ctor, __options: { ...(options || {}) }, __data: [],
      setData: (d) => { s.__data = [...(d || [])]; recompute() },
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
      dataByIndex: (i) => (Number.isInteger(i) && i >= 0 ? s.__data[i] ?? null : null), data: () => s.__data, barsInLogicalRange: () => null,
      priceFormatter: () => ({ format: (p) => String(p) }),
    }
    T.series.push(s)
    return s
  }
  const range = () => {
    if (ts.base == null) return null
    const to = ts.base + ts.rightOffset
    return { from: to - ts.W / ts.barSpacing + 1, to }
  }
  const timeScale = new Proxy({
    applyOptions: (o) => { Object.assign(ts.opts, o || {}); if (o && Number.isFinite(o.barSpacing)) ts.barSpacing = o.barSpacing },
    setVisibleLogicalRange: ({ from, to }) => {
      if (ts.base == null) return
      ts.barSpacing = Math.max(ts.opts.minBarSpacing > 0 ? ts.opts.minBarSpacing : 0.5, ts.W / (to - from + 1))
      ts.rightOffset = to - ts.base
    },
    getVisibleLogicalRange: () => range(),
    // the axis's own index of a time (every series' points, as the library numbers them): null when it holds none
    timeToIndex: (t) => { const i = ts.points.indexOf(t); return i < 0 ? null : i },
    getVisibleRange: () => null, setVisibleRange: () => {}, fitContent: () => {},
    scrollToPosition: (p) => { ts.rightOffset = p }, scrollPosition: () => ts.rightOffset,
    timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    options: () => ({ ...ts.opts, barSpacing: ts.barSpacing, rightOffset: ts.rightOffset }),
    width: () => ts.W, height: () => 40,
    barSpacing: () => ts.barSpacing,
  }, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : () => undefined) })
  const chart = {
    addSeries: (ctor, options) => makeSeries(ctor, options),
    addCustomSeries: (_i, options) => makeSeries('custom', options),
    removeSeries: (s) => { const i = T.series.indexOf(s); if (i >= 0) T.series.splice(i, 1); recompute() },
    applyOptions: (o) => { if (o?.timeScale) Object.assign(ts.opts, o.timeScale) },
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    paneSize: () => ({ width: ts.W, height: 300 }),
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

// Sat 2026-12-12 13:27 ET: the weekend after the last weekly bar (Fri 12-11) closed, as in the sweep
const NOW_ISO = '2026-12-12T18:27:20Z'
const clock = pinWallClock(NOW_ISO)
afterAll(() => clock.restore())

const { default: StockChart } = await import('./StockChart')
const { memClear } = await import('../utils/barsMemCache')
const { mirrorFrameFor } = await import('./chart/doubleBuffer')

function weeks(n) {
  const out = []
  const end = Date.UTC(2026, 11, 11)   // Friday 2026-12-11, the newest weekly bar
  for (let i = n - 1; i >= 0; i--) {
    const k = i % 11
    out.push({ t: new Date(end - i * 7 * 86400000).toISOString().slice(0, 10), o: 50 + k * 0.2, h: 52 + k * 0.2, l: 48 + k * 0.1, c: 51 + k * 0.15, v: 5000 + k })
  }
  return out
}
function serve(rows) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    if (!u.includes('/api/bars/')) return Promise.resolve(ok({}))
    return new Promise((res) => setTimeout(() => res(ok({ ticker: 'SYN', tf: 'W', bars: rows })), 30))
  }))
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const r3 = (v) => Math.round(v * 1000) / 1000
// the view's right edge counted from the newest candle, in the library's own logical indexes (what the member sees)
const gapOnAxis = () => r3(T.ts.rightOffset)
// the 8 points the axis holds that the candles do not: the previous series' days inside the last weeks (not Fridays)
const STRAY = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-01', '2026-12-07', '2026-12-08']
const stray = { __data: STRAY.map((t) => ({ time: t, value: 50 })) }
const touch = () => { const s = T.series.find((x) => x !== stray && x.__data.length); s.setData(s.__data) }   // the library recomputes its axis

beforeEach(() => {
  cleanup(); memClear()
  T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6
  T.baseW = 600; T.ts.W = 600
  localStorage.clear()
})

it('a mirror write while the axis holds points the candles do not leaves the view at the pin once they go', async () => {
  serve(weeks(1210))
  let api = null
  render(<StockChart sym="SYN" tf="W" backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} />)
  await wait(600)
  const pinned = api.getDateMeta()
  expect(pinned && pinned.frame, 'the weekly chart framed').toBeTruthy()
  const gap = gapOnAxis()
  expect(gap, 'pinned: the newest candle a margin from the right edge').toBeGreaterThan(1)
  expect(r3(-pinned.frame.toRight), 'the frame it reports is that margin').toBe(gap)
  // CONTROL: on a clean axis the mirror of a front at the same pin writes nothing
  const front = { ...pinned, frame: { ...pinned.frame } }
  expect(mirrorFrameFor(front, pinned, { tf: 'W' }), 'nothing to mirror on a clean axis').toBe(null)

  // the previous series' points arrive on the axis (the library keeps the view on the newest bar: still the pin)
  T.series.push(stray); touch()
  expect(gapOnAxis(), 'the library kept the pin as the axis grew').toBe(gap)
  // the double buffer's mirror, as useDoubleBuffer runs it (mirrorNow: mirrorFrameFor, then restoreView)
  const f = mirrorFrameFor(front, api.getDateMeta(), { tf: 'W' })
  if (f) act(() => { api.restoreView(f) })
  expect(gapOnAxis(), 'the frame the mirror wrote is the pin on the axis as it is').toBe(gap)
  // the stray points go (the pass that replaces that series)
  T.series.splice(T.series.indexOf(stray), 1); touch()
  expect(gapOnAxis(), 'the view stayed at the pin (it slid 8 bars left before the fix)').toBe(gap)
  cleanup()
}, 20000)

it('restoreView states its frame from the newest candle whatever else the axis holds', async () => {
  serve(weeks(1210))
  let api = null
  render(<StockChart sym="SYN" tf="W" backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} />)
  await wait(600)
  const m = api.getDateMeta()
  const want = { fromRight: 70, toRight: -5 }   // a frame 5 bars right of the newest candle, 75 across
  T.series.push(stray); touch()
  act(() => { api.restoreView(want) })
  expect(gapOnAxis(), 'the newest candle 5 bars from the right edge, on the axis as it is').toBe(5)
  T.series.splice(T.series.indexOf(stray), 1); touch()
  expect(gapOnAxis(), 'and still, once the stray points went').toBe(5)
  expect(m.rows, 'the rows').toBe(1210)
  cleanup()
}, 20000)

// ⭐ (2026-12-12 sweep, group B: CLF / SF daily views on a linked board flipped in with the newest candle's logical index
// 385 / 430 past its row, the view blank) THE FRAME A CHART REPORTS IS COUNTED IN ITS CANDLES, WHATEVER ELSE THE AXIS
// HOLDS. getDateMeta read the library's logical view against `rows - 1`: with k points the candles do not hold on the axis,
// a pinned chart reported itself k bars off its pin, so the mirror wrote over a chart that was where it should be and a
// lock's frame check (doubleBuffer viewParity `view-frame`) read the wrong distance (StockChart candleFrameOf).
it('the frame getDateMeta reports is the pin while the axis holds points the candles do not', async () => {
  serve(weeks(1210))
  let api = null
  render(<StockChart sym="SYN" tf="W" backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} />)
  await wait(600)
  const pinned = api.getDateMeta()
  const want = { fromRight: r3(pinned.frame.fromRight), toRight: r3(pinned.frame.toRight) }
  T.series.push(stray); touch()
  expect(gapOnAxis(), 'NON-VACUITY: the library kept the pin as the axis grew').toBe(r3(-pinned.frame.toRight))
  const m = api.getDateMeta()
  expect({ fromRight: r3(m.frame.fromRight), toRight: r3(m.frame.toRight) }, 'the frame it reports (8 bars off before the fix)').toEqual(want)
  expect(mirrorFrameFor({ ...pinned, frame: { ...pinned.frame } }, m, { tf: 'W' }), 'nothing for the mirror to write').toBe(null)
  T.series.splice(T.series.indexOf(stray), 1); touch()
  const m2 = api.getDateMeta()
  expect({ fromRight: r3(m2.frame.fromRight), toRight: r3(m2.frame.toRight) }, 'and on the clean axis').toEqual(want)
  cleanup()
}, 20000)
