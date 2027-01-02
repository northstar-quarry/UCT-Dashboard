// (2027-01-02, `uct.press.handScale`) A PRICE SCALE DRAGGED BY HAND: the prepared chart stands exactly as the normal switch leaves it, on the REAL
// component. Before, every press of a member who had once dragged the scale was the full redraw.
//   NORMAL: the chart the member dragged, pressed to another ticker (or timeframe): the dragged range is let go, the next candles fit between the
//     proportions the drag left (the view lock's top / bottom).
//   FLIP:   a chart of that ticker mounted before the drag, prepared with the mirror's frame (restoreView), as useDoubleBuffer does: viewParity /
//     tfViewParity must say 'ok', and its scale, its frame and its lock must be NORMAL's.
// The library stand-in is StockChart.tfFlipLockedParity's, with a price scale that keeps its options and a pane that maps prices to pixels.
// All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
// (R1/R2) the plot's width is the widget's (`baseW`) less the price axis (`axisOf(points)`: a test's labels per
// timeframe); with `lag` the axis is laid out a frame AFTER the data changes, as the library lays out in its paint, so a
// pass right after setData still reads the old width. A range wider than the plot holds at `minBarSpacing` is clamped
// with its right edge kept, as the library clamps it.
// THE PRICE SCALE (this file's own): a store per scale id, `autoScale` and `scaleMargins` as the library keeps them; `px` = what the pane shows,
// top to bottom, in prices: the visible candles between the margins while on autoScale, a dragged range until then (`drag`).
const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, baseW: 600, axisOf: null, lag: false, scales: {}, drag: null }))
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
  const H = 300
  const scaleOf = (id) => {
    const st = (T.scales[id] ||= { autoScale: true, scaleMargins: { top: 0.2, bottom: 0.1 } })
    return {
      options: () => ({ ...st, scaleMargins: { ...st.scaleMargins } }), width: () => 50,
      applyOptions: (o) => { const { scaleMargins: m, ...rest } = o || {}; Object.assign(st, rest); if (m) st.scaleMargins = { ...st.scaleMargins, ...m }; if (id === 'right' && o?.autoScale) T.drag = null },
    }
  }
  T.scaleOf = scaleOf
  const candles = () => T.series.find((x) => x.__data.some((d) => d.open !== undefined))
  const px = () => {
    if (T.drag) return T.drag
    const r = range(), d = candles()?.__data.filter((x) => x.open !== undefined) || []
    const seen = r ? d.filter((_, i) => i >= Math.ceil(r.from) && i <= r.to) : d
    if (!seen.length) return null
    const hi = Math.max(...seen.map((x) => x.high)), lo = Math.min(...seen.map((x) => x.low)), m = scaleOf('right').options().scaleMargins
    const k = (hi - lo) / (1 - m.top - m.bottom)
    return { top: hi + m.top * k, bottom: lo - m.bottom * k }
  }
  T.px = px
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
      priceScale: () => scaleOf(s.__options.priceScaleId ?? 'right'),   // ('' = an overlay's own scale: the volume, the future axis)
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: (p) => { const v = px(); return v ? H * (v.top - p) / (v.top - v.bottom) : null },
      coordinateToPrice: (y) => { const v = px(); return v ? v.top - (y / H) * (v.top - v.bottom) : null },
      options: () => s.__options,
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
    applyOptions: (o) => { if (o?.timeScale) Object.assign(ts.opts, o.timeScale); if (o?.rightPriceScale) scaleOf('right').applyOptions(o.rightPriceScale) },
    priceScale: (id) => scaleOf(id ?? 'right'),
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
  return { ...real, createChart: (_el, o) => { if (o?.timeScale) Object.assign(ts.opts, o.timeScale); if (o?.rightPriceScale) scaleOf('right').applyOptions(o.rightPriceScale); return chart }, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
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

// Wed 2026-11-11 12:47:20 ET (EST = UTC-5) — mid-session, mid-bucket on every tf.
const NOW_ISO = '2026-11-11T17:47:20Z'
const clock = pinWallClock(NOW_ISO)
afterAll(() => clock.restore())

const { default: StockChart } = await import('./StockChart')
const { memPut, memClear } = await import('../utils/barsMemCache')
const { bucketStartUnix } = await import('./chart/barTime')

const et = (d, h, m) => Math.floor(Date.UTC(2026, 10, d, h + 5, m) / 1000)
const NOW = Math.floor(Date.parse(NOW_ISO) / 1000)
// Synthetic 1m truth: Tue 11-10 full RTH + Wed 11-11 09:30 → the minute forming now.
// A deterministic zig-zag so each bucket has a distinct O/H/L/C and wick.
function truth1m(asOf = NOW) {
  const out = []
  const day = (d, endT) => {
    for (let t = et(d, 9, 30); t < Math.min(et(d, 16, 0), endT + 1); t += 60) {
      const k = (t / 60) % 97
      const base = 50 + (k % 13) * 0.1 - (k % 7) * 0.05
      const o = base, c = base + ((k % 3) - 1) * 0.07
      out.push({ t, o, h: Math.max(o, c) + 0.03 + (k % 5) * 0.01, l: Math.min(o, c) - 0.03 - (k % 4) * 0.01, c, v: 100 + k })
    }
  }
  // (R5) `priorDays`: earlier full sessions (Nov 2-9, weekdays), so a 240m / 45m chart has rows enough to frame a lock
  for (const d of PRIOR_DAYS.slice(PRIOR_DAYS.length - priorDays)) day(d, et(d, 16, 0))
  day(10, et(10, 16, 0)); day(11, asOf)
  return out
}
const PRIOR_DAYS = [2, 3, 4, 5, 6, 9]
let priorDays = 0
function agg(bars, tf) {
  if (tf === '1') return bars.map(b => ({ ...b }))
  const m = new Map()
  for (const b of bars) {
    const s = bucketStartUnix(b.t, Number(tf), { grid: 'session' })
    const a = m.get(s)
    if (!a) m.set(s, { t: s, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })
    else { a.h = Math.max(a.h, b.h); a.l = Math.min(a.l, b.l); a.c = b.c; a.v += b.v }
  }
  return [...m.values()].sort((x, y) => x.t - y.t)
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

// (R3) D and W rows of their own shape, each ending BEFORE the period now developing (Tue 11-10; the week of 11-02), so
// each timeframe has a developing-slot reserve (StockChart _intradayLoadReserve: D counts the missing sessions, W one slot)
function days(n = 300) {
  const out = []
  const end = Date.UTC(2026, 10, 10)
  for (let i = n - 1; i >= 0; i--) {
    const k = i % 17
    out.push({ t: new Date(end - i * 86400000).toISOString().slice(0, 10), o: 50 + k * 0.1, h: 51 + k * 0.1, l: 49 + k * 0.05, c: 50.5 + k * 0.08, v: 1000 + k })
  }
  return out
}
function weeks(n = 120) {
  const out = []
  const end = Date.UTC(2026, 10, 2)   // a Monday: the week before this one
  for (let i = n - 1; i >= 0; i--) {
    const k = i % 11
    out.push({ t: new Date(end - i * 7 * 86400000).toISOString().slice(0, 10), o: 50 + k * 0.2, h: 52 + k * 0.2, l: 48 + k * 0.1, c: 51 + k * 0.15, v: 5000 + k })
  }
  return out
}
let served = {}   // (R3) a test's own D / W rows, served as well as cached
let deepWhole = false   // (R10) the deep history holds the served rows and nothing more: a young ticker
const rowsOf = (tf) => (served[tf] || (tf === 'D' ? days() : tf === 'W' ? weeks() : agg(truth1m(), tf)))
let latency = 30   // (R1) the network's answer time: slow enough that the switch's settling commit lands after the axis layout
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const deepTf = (u.match(/[?&]tf=([^&]+)/) || [])[1] || 'D'
    if (/\/api\/bars-history\//.test(u)) return Promise.resolve(ok({ ticker: u.match(/bars-history\/([^/?]+)/)[1], tf: deepWhole ? deepTf : 'D', sealed: true, bars: deepWhole ? rowsOf(deepTf) : days() }))
    if (!u.includes('/api/bars/')) return new Promise((res) => setTimeout(() => res(ok({})), latency))   // (R1) metadata lands late too
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    const since = (u.match(/[?&]since=(\d+)/) || [])[1]
    // BBB: another price level (each answer under its own name: the chart refuses another ticker's)
    const all = m[1] === 'BBB' ? rowsOf(m[2]).map((x) => ({ ...x, o: x.o * 3, h: x.h * 3, l: x.l * 3, c: x.c * 3 })) : rowsOf(m[2])
    const body = since && typeof all[0]?.t === 'number' ? { ticker: m[1], tf: m[2], delta: true, bars: all.filter(b => (m[1] === 'BBB' ? b.t >= Number(since) - 300 : b.t > Number(since))) } : { ticker: m[1], tf: m[2], bars: all }
    return new Promise((res) => setTimeout(() => res(ok(body)), latency))
  }))
}

const { tfMirrorFrameFor, tfViewParity, viewParity, mirrorFrameFor } = await import('./chart/doubleBuffer')

const { __setPressHandScaleForTests } = await import('./chart/pressSwitch')
const { LayerPaintContext } = await import('./chart/layerPaint')

const KEY = 'uct.charts.viewLock.hand-scale-rail'
const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v)
// every series' values, as a set (the two charts create their series in another order) and to 1e-9: a moving average
// built up across the normal switch's passes differs from one computed in one pass by float noise (1e-14) alone
const seriesData = () => T.series.map((s) => JSON.stringify(s.__data, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e9) / 1e9 : v))).sort()
const viewOf = (api) => {
  const m = api.getDateMeta()
  return { fromRight: r3(m.frame.fromRight), toRight: r3(m.frame.toRight), locked: m.frame.locked, lock: m.frame.lock }
}

beforeEach(() => {
  clock.retarget(NOW_ISO)
  cleanup(); memClear()
  T.push = null; T.onBar = null
  T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6
  T.baseW = 600; T.axisOf = null; T.lag = false; T.ts.W = 600
  T.scales = {}; T.drag = null
  served = {}
  deepWhole = false
  latency = 30
  priorDays = 0
  settings = null
  localStorage.clear()
  for (const v of ['v1', 'v2']) localStorage.setItem(`uct.charts.viewLockHeal.${v}`, '{}')   // the once-per-device clean-up of stored scales has run
  try { localStorage.setItem('barspack.version', '2026-11-10') } catch { /* */ }
  // the developing-slot reserve ON (it is a bucketed gate; R3 needs it, and every case is decided under one setting)
  try { localStorage.setItem('uct.intradayLoadAnchor.enabled', '1') } catch { /* */ }
})

let settings = null   // the member's chart settings of a test, one stable object
/** The widget, as ChartsWorkspace mounts it: newest at the right on a symbol switch, its own view lock. */
async function mount(sym, tf, paint = null) {
  serve()
  let api = null
  const so = settings
  const el = (s, t) => <LayerPaintContext.Provider value={paint}><StockChart sym={s} tf={t} backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} settingsOverride={so} onSettingsPersist={so ? () => {} : null} /></LayerPaintContext.Provider>
  const view = render(el(sym, tf))
  await wait(500)
  return { view, api: () => api, meta: () => api.getDateMeta(), press: async (s, t) => { view.rerender(el(s, t)); await wait(700) } }
}
/** A drag of the price axis: pressed on it, moved, let go. Until then the library has the candles in a band `squeeze` times as high as the pane's. */
async function drag(c, squeeze = 3) {
  const host = c.view.container.querySelector('[data-guide="chart.plot"]')
  const ev = (type, y) => new MouseEvent(type, { bubbles: true, clientX: 0, clientY: y })
  await act(async () => {
    host.dispatchEvent(ev('pointerdown', 100))
    window.dispatchEvent(ev('pointermove', 160))
    const v = T.px(), mid = (v.top + v.bottom) / 2, half = ((v.top - v.bottom) / 2) * squeeze
    T.scaleOf('right').applyOptions({ autoScale: false })
    T.drag = { top: mid + half, bottom: mid - half }
    host.dispatchEvent(ev('pointerup', 160))
  })
  await wait(80)
}
/** A wheel step that has moved the newest candle `bars` to the right (off the edge: into the past) by the time the chart measures its view. */
async function scroll(c, bars) {
  act(() => { T.ts.rightOffset -= bars; fireEvent.wheel(c.view.container.querySelector('[data-guide="chart.plot"]')) })
  await wait(80)
}
const stood = (c) => {
  const o = T.scaleOf('right').options(), v = c.meta().vert
  return { autoScale: o.autoScale, top: r3(o.scaleMargins.top), bottom: r3(o.scaleMargins.bottom), pinned: v.pinned, held: v.held, view: viewOf(c.api()) }
}
/** The next chart of the same page: the library's state new, the browser's storage as the last one left it. */
const next = (lock) => {
  cleanup(); memClear()
  T.series.length = 0; T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6; T.scales = {}; T.drag = null
  if (lock === null) localStorage.removeItem(KEY); else if (lock) localStorage.setItem(KEY, JSON.stringify(lock))
}
const ZOOM = { anchorFrac: 0.9, width: 60, tf: '5', top: null, bottom: null }

/** The member's chart (SYN, `tf`) as the gesture leaves it, then the same chart after the press: what the hidden chart must equal. */
async function normal(press, { lock = null, gesture = drag } = {}) {
  next(lock)
  const c = await mount('SYN', '5')
  if (gesture) await gesture(c)
  const front = c.meta()
  await c.press(...press)
  return { front, after: stood(c) }
}
/** The hidden chart, mounted for the press's symbol and timeframe before the gesture (`lock`), then prepared as useDoubleBuffer's mirror does. */
async function prepared(press, front, { lock = null, before = null } = {}) {
  next(lock)
  const c = await mount(...press)
  if (before) await before(c)
  const tfPress = press[0] === 'SYN'
  const ctx = tfPress ? { tf: press[1], fromTf: '5' } : { tf: press[1] }
  const parity = () => (tfPress ? tfViewParity : viewParity)(front, c.meta(), ctx)
  const first = parity()
  const frame = (tfPress ? tfMirrorFrameFor : mirrorFrameFor)(front, c.meta(), ctx)
  if (frame) { act(() => { c.api().restoreView(frame) }); await wait(50) }
  const again = (tfPress ? tfMirrorFrameFor : mirrorFrameFor)(front, c.meta(), ctx)
  return { first, frame, again, parity: parity(), after: stood(c) }
}
afterEach(() => { __setPressHandScaleForTests(null) })

describe('a dragged price scale: the prepared chart stands as the normal switch leaves it (real StockChart)', () => {
  it.each([
    ['another ticker', ['BBB', '5'], {}],
    ['another ticker, zoomed by hand before', ['BBB', '5'], { lock: ZOOM }],
    ['another timeframe, zoomed by hand before', ['SYN', '15'], { lock: ZOOM, days: 4 }],   // (rows enough at 15m to fill the zoom)
    ['another ticker after a reload (the proportions from the storage, no drag)', ['BBB', '5'], { lock: { ...ZOOM, top: 0.41, bottom: 0.33 }, gesture: null }],
  ])('%s', async (_, press, how) => {
    priorDays = how.days ?? 0
    const n = await normal(press, how)
    // the gesture did what a member's does: the range is his, the proportions are kept for the next chart
    expect(n.front.priceAuto, 'the scale counts as set by hand').toBe(false)
    if (how.gesture === undefined) expect(n.front.vert, 'pinned to the dragged range').toMatchObject({ auto: false, pinned: true })
    expect(n.front.vert.next, 'the lock has the proportions').not.toBe(null)
    // the normal switch: on autoScale again, between those proportions
    expect(n.after).toMatchObject({ autoScale: true, pinned: false, top: r3(n.front.vert.next.top), bottom: r3(n.front.vert.next.bottom) })
    const p = await prepared(press, n.front, { lock: how.gesture === null ? null : how.lock ?? null })
    expect(p.first, 'NON-VACUITY: not prepared yet').toBe('view-lock')
    expect(p.frame.vert).toBe(true)
    expect(p.parity).toBe('ok')
    expect(p.again, 'nothing left to mirror').toBe(null)
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('after a reload both charts read the same lock: the prepared one stands from its first draw', async () => {
    const lock = { ...ZOOM, top: 0.41, bottom: 0.33 }
    const n = await normal(['BBB', '5'], { lock, gesture: null })
    const p = await prepared(['BBB', '5'], n.front, { lock })
    expect([p.first, p.frame, p.parity]).toEqual(['ok', null, 'ok'])
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('the hidden chart is the one the member had dragged before: its own range is let go too', async () => {
    const n = await normal(['BBB', '5'])
    const p = await prepared(['BBB', '5'], n.front, { before: (c) => drag(c, 2) })
    expect(p.parity).toBe('ok')
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('a drag too small for the lock: the next chart has its own margins, and the prepared one has them already', async () => {
    const n = await normal(['BBB', '5'], { gesture: (c) => drag(c, 1.01) })
    expect(n.front.vert).toMatchObject({ pinned: true, next: null })
    const p = await prepared(['BBB', '5'], n.front)
    expect([p.first, p.frame, p.parity]).toEqual(['ok', null, 'ok'])
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('the key at 0: refused, and nothing is mirrored', async () => {
    const n = await normal(['BBB', '5'])
    __setPressHandScaleForTests(false)
    const p = await prepared(['BBB', '5'], n.front)
    expect([p.first, p.frame, p.parity]).toEqual(['view-price', null, 'view-price'])
  }, 20000)

  it('the chart says so as soon as the drag left its proportions: the hidden charts need no other word (a dragged axis moves no date)', async () => {
    next(null)
    let c = null
    const said = [], paint = Object.assign(() => {}, { viewKept: () => { said.push(c.meta().vert.next) } })
    c = await mount('SYN', '5', paint)
    expect(said, 'NON-VACUITY: nothing before the gesture').toEqual([])
    await drag(c)
    expect(said.length).toBe(1)
    expect(said[0], 'the proportions are kept by then').toEqual(c.meta().vert.next)
    expect(said[0]).not.toBe(null)
  }, 20000)

  // The picture run of this change (VIEWS0102, 2027-01-02): 27 of 240 charts stood 1.4% off. The double buffer's two charts are CREATED at whatever timeframe
  // the page prepared then, and the gesture's writer runs once per chart: after a swap it kept the member's view under that first timeframe.
  it.each([['5', '60'], ['60', '5'], ['D', '5']])('the view is kept under the timeframe on screen (the chart was created at %s, dragged at %s)', async (born, now) => {
    next({ ...ZOOM, tf: now })
    const c = await mount('SYN', born)
    await c.press('SYN', now)
    T.ts.rightOffset += 12   // the newest candle well left of its default place, so a lock that frames nothing shows below
    await drag(c)
    const kept = JSON.parse(localStorage.getItem(KEY))
    expect(kept.top, 'NON-VACUITY: the drag wrote the view').not.toBe(null)
    expect(kept.width).toBeGreaterThan(0)
    expect(kept.tf).toBe(now)
    // ...so the next ticker opens where the member had the newest candle
    await c.press('BBB', now)
    const f = c.meta().frame
    expect(r3(f.fromRight / (f.fromRight - f.toRight))).toBe(r3(kept.anchorFrac))
  }, 20000)

  // (the review of that line) Under the right timeframe more kept views count, those in the PAST too. Such a view frames no next ticker (its newest candle
  // must be on screen: 2026-08-19), and until 2027-01-02 that ticker got the DEFAULT zoom, and no prepared chart ('view-locked-past'), at every press
  // until the member brought the newest candle back. Now: the present, with the member's zoom.
  it('a view moved into the past: the next ticker opens at the present with the zoom kept, and the prepared chart stands so', async () => {
    const n = await normal(['BBB', '5'], { lock: ZOOM, gesture: (c) => scroll(c, 40) })
    const was = n.front.frame
    expect(was.toRight, 'NON-VACUITY: the newest candle is off the right edge').toBeGreaterThan(20)
    expect(was.lock.anchorFrac).toBeGreaterThan(1)
    expect(n.after.view.toRight, 'at the present').toBeLessThan(0)
    expect(n.after.view.fromRight - n.after.view.toRight, 'the zoom kept').toBeCloseTo(was.fromRight - was.toRight, 2)
    expect(n.after.view.lock, 'and the view still held, for a step back to it').toEqual(was.lock)
    const p = await prepared(['BBB', '5'], n.front, { lock: ZOOM })
    expect(p.first, 'NON-VACUITY: not prepared yet').toBe('view-lock')
    expect(p.parity).toBe('ok')
    expect(p.again, 'nothing left to mirror').toBe(null)
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('after a reload under such a view: the default zoom as ever, the next ticker at that zoom, and the prepared chart stands so', async () => {
    const lock = { ...ZOOM, anchorFrac: 1.5 }
    const plain = await normal(['BBB', '5'], { gesture: null })
    const n = await normal(['BBB', '5'], { lock, gesture: null })
    expect({ fromRight: n.front.frame.fromRight, toRight: n.front.frame.toRight }, 'opened as with no view kept').toEqual({ fromRight: plain.front.frame.fromRight, toRight: plain.front.frame.toRight })
    expect(n.front.frame.lock.anchorFrac).toBe(1.5)
    expect(n.after.view.toRight).toBeLessThan(0)
    const p = await prepared(['BBB', '5'], n.front, { lock })
    expect(p.parity).toBe('ok')
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('...and the way back to that ticker: the chart left in the past is prepared anew, and stands where the switch puts it', async () => {
    next(ZOOM)
    const c = await mount('SYN', '5')
    await scroll(c, 40)
    const left = c.meta()   // the front until the press, behind it afterwards
    expect(left.frame.toRight, 'NON-VACUITY: it stands in the past').toBeGreaterThan(20)
    await c.press('BBB', '5')
    const front = c.meta()
    expect(viewParity(front, left, { tf: '5' })).toBe('view-frame')
    const put = mirrorFrameFor(front, left, { tf: '5' })
    await c.press('SYN', '5')
    const back = c.meta().frame
    expect(back.toRight, 'the switch opens it at the present').toBeLessThan(0)
    expect([r3(put.fromRight), r3(put.toRight)]).toEqual([r3(back.fromRight), r3(back.toRight)])
  }, 20000)

  // The chart says its margin to the double buffer. The widget's callback is ONE function for life, so the chart publishes that api again with other rows only,
  // not with other settings: it said the margin of the last time.
  it('a right margin changed while the page is open is the one the chart says', async () => {
    next(null)
    serve()
    let api = null, times = 0
    const onApi = (a) => { if (a) { api = a; times++ } }
    const el = (rightMargin) => <StockChart sym="SYN" tf="5" backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} keepPresentOnSymbolChange onDateNavApi={onApi} settingsOverride={{ scaleTime: { rightMargin } }} onSettingsPersist={() => {}} />
    const view = render(el(12))
    await wait(500)
    expect(api.getDateMeta().memberGapBars).toBe(12)
    const was = times
    view.rerender(el(30))
    await wait(300)
    expect(times, 'NON-VACUITY: not published again').toBe(was)
    expect(api.getDateMeta().memberGapBars).toBe(30)
  }, 20000)

  // The double buffer's pin had the width fraction alone: it moved a hidden chart that stood at the member's margin, and the next ticker showed its newest
  // candle at the default place.
  it.each([[12], [0]])("a member's own right margin of %s bars: the next ticker's newest candle stands there, prepared or not", async (gap) => {
    settings = { scaleTime: { rightMargin: gap } }
    const n = await normal(['BBB', '5'], { gesture: null })
    expect(n.front.memberGapBars).toBe(gap)
    expect(n.after.view.toRight).toBeCloseTo(-gap, 2)
    const p = await prepared(['BBB', '5'], n.front)
    expect(p.parity).toBe('ok')
    expect(p.after).toEqual(n.after)
  }, 20000)

  it('UCT Agent puts a view back without a word on the scale: the dragged range stays', async () => {
    next(null)
    const c = await mount('SYN', '5')
    await drag(c)
    const was = c.meta()
    act(() => { c.api().restoreView({ ...was.frame, activeRange: null }) })
    await wait(50)
    expect(c.meta().vert).toEqual(was.vert)
  }, 20000)
})
