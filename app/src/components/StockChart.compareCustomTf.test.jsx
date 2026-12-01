// ⛔ (2026-11-30) THE COMPARE OVERLAY AND THE INDEX PANE ON A CUSTOM TIMEFRAME. Both fetched `/api/bars?tf=${resolvedTf}` raw,
// so on 240 / 2D / 45 / ... they drew nothing (the route serves native timeframes only: an empty answer, and a 400 since
// #3456). They now read the native base (chart/useLegacyChartBars compareBarsRequest: 60m for 4h) and resample it
// (resampleForSpec), exactly as the chart builds its own custom series and as the single Compare symbol already does.
//   X1 Compare QQQ on a 4h chart: asked tf=60 only, drawn as 4h buckets (fewer points than the hourly base)
//   X2 the index pane on a 4h chart: asked tf=60 only
// Harness: StockChart.tfSwitchFromDaily.test.jsx's (lightweight-charts mock, fake server, the bar store on). Synthetic.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act, screen } from '@testing-library/react'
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
    const pts = [...set].sort((a, b) => a - b)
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
    setVisibleLogicalRange: ({ from, to }) => {
      if (ts.base == null) return
      ts.barSpacing = W / (to - from + 1)
      ts.rightOffset = to - ts.base
    },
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
vi.mock('../utils/intradayTiming', async (orig) => {
  const real = await orig()
  return { ...real, timingMarkEmpty: (...a) => { T.markEmpty = (T.markEmpty || 0) + 1; return real.timingMarkEmpty(...a) } }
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


// Wed 2026-11-11 12:47:20 ET (EST = UTC-5): mid-session.
const NOW_ISO = '2026-11-11T17:47:20Z'
const clock = pinWallClock(NOW_ISO)
afterAll(() => clock.restore())

let StockChart, TF_SWITCH_EMPTY_HOLD_MS, BARSTORE_ON, toChartTime
const et = (d, h, m) => Math.floor(Date.UTC(2026, 10, d, h + 5, m) / 1000)
const NOW = Math.floor(Date.parse(NOW_ISO) / 1000)
function minutes() {
  const out = []
  for (let t = et(11, 9, 30); t <= NOW; t += 60) {
    const k = (t / 60) % 97
    const o = 50 + (k % 13) * 0.1, c = o + ((k % 3) - 1) * 0.07
    out.push({ t, o, h: Math.max(o, c) + 0.03, l: Math.min(o, c) - 0.03, c, v: 100 + k })
  }
  return out
}
function days(n = 300) {
  const out = []
  const end = Date.UTC(2026, 10, 10)
  for (let i = n - 1; i >= 0; i--) {
    const t = new Date(end - i * 86400000).toISOString().slice(0, 10)
    out.push({ t, o: 50, h: 51, l: 49, c: 50.5, v: 1000 })
  }
  return out
}
function weeks(n = 120) {
  const out = []
  const end = Date.UTC(2026, 10, 9)   // a Monday
  for (let i = n - 1; i >= 0; i--) out.push({ t: new Date(end - i * 7 * 86400000).toISOString().slice(0, 10), o: 50, h: 52, l: 48, c: 51, v: 5000 })
  return out
}
function hours() {
  const out = []
  for (const d of [9, 10, 11]) {
    for (let t = et(d, 9, 30); t < et(d, 16, 0) && t <= NOW; t += 3600) out.push({ t, o: 50, h: 50.4, l: 49.6, c: 50.1, v: 900 })
  }
  return out
}
const rowsOf = (tf) => (tf === '1' ? minutes() : tf === '60' ? hours() : tf === 'W' ? weeks() : tf === 'M' ? weeks(30) : days())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
// the server: every key answers at once except `slow` (default the 1m key), which answers after `minuteLatency`
// (Infinity = never). D / W / M / the 60m base each answer rows of their own shape.
function serve({ minuteLatency, warmingFirst = false, slow = '1', failFirst = 0, failAll = false, empty200 = false }) {
  let warm = warmingFirst ? 1 : 0
  let fail = failFirst ? (failAll ? Infinity : 1) : 0
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const h = u.match(/\/api\/bars-history\/([^?]+)/)
    if (h) return Promise.resolve(ok({ ticker: 'SYN', tf: 'D', sealed: true, bars: days() }))
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    if (!m) return Promise.resolve(ok({}))
    if (m[2] !== slow) return Promise.resolve(ok({ ticker: 'SYN', tf: m[2], bars: rowsOf(m[2]) }))
    if (fail > 0) {
      fail--
      const r = { ok: false, status: failFirst, headers: { get: () => null }, json: async () => ({ error: 'boom' }) }
      r.clone = () => r
      return new Promise((res) => setTimeout(() => res(r), 60))
    }
    if (empty200 && m[2] === '1') return new Promise((res) => setTimeout(() => res(ok({ ticker: 'SYN', tf: '1', bars: [] })), 60))
    if (warm > 0) {
      warm--
      const r = { ok: false, status: 503, headers: { get: () => '1' }, json: async () => ({ ticker: 'SYN', tf: '1', bars: [], error: 'warming' }) }
      r.clone = () => r
      return new Promise((res) => setTimeout(() => res(r), 60))
    }
    if (!Number.isFinite(minuteLatency)) return new Promise(() => {})
    return new Promise((res) => setTimeout(() => res(ok({ ticker: 'SYN', tf: m[2], bars: rowsOf(m[2]) })), minuteLatency))
  }))
}
const candle = () => T.series.find(s => s.__ctor === _real.CandlestickSeries)
let _real = null
const realCandles = () => (candle()?.__data || []).filter(p => p.open !== undefined)

beforeEach(async () => {
  clock.retarget(NOW_ISO)
  cleanup()
  T.series.length = 0; T.empties.length = 0; T.push = null; T.onBar = null
  _real = await vi.importActual('lightweight-charts')
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default; BARSTORE_ON = mod.__barStore
  ;({ TF_SWITCH_EMPTY_HOLD_MS } = await import('./chart/useBarSnapshotBars'))
  ;({ toChartTime } = await import('./chart/barTime'))
  try { localStorage.setItem('barspack.version', '2026-11-10') } catch { /* */ }
})


// ── Compare / index pane on a CUSTOM timeframe (4h) ──────────────────────────────────────────────────────────────────
function serveCustom() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    calls.push(u)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    if (!m) return Promise.resolve(ok({}))
    const sym = decodeURIComponent(m[1])
    // the route serves NATIVE timeframes only: a custom code answers 400 (#3456)
    if (!/^(1|5|15|30|60|D|W|M)$/.test(m[2])) return Promise.resolve({ ok: false, status: 400, headers: { get: () => null }, json: async () => ({ error: 'tf' }), clone() { return this } })
    if (m[2] === '60') {
      const k = sym === 'SYN' ? 50 : 300
      return Promise.resolve(ok({ ticker: sym, tf: '60', bars: hours().map((b) => ({ ...b, o: k, h: k + 1, l: k - 1, c: k + 0.5 })) }))
    }
    return Promise.resolve(ok({ ticker: sym, tf: m[2], bars: rowsOf(m[2]) }))
  }))
  return calls
}
const lineWith = (pred) => T.series.filter((s) => s.__ctor !== _real.CandlestickSeries && s.__data.some((p) => p.value !== undefined)).find(pred)

describe('Compare and the index pane on a custom timeframe (4h) read the native base and resample it', () => {
  it('X1 Compare QQQ on a 4h chart: asked tf=60 (never tf=240), drawn as 4h buckets', async () => {
    const calls = serveCustom()
    render(<StockChart sym="SYN" tf="240" backgroundWarm={false} forceExtendedHours={false}
      settingsOverride={{ comparisonSymbols: [{ sym: 'QQQ', enabled: true, color: '#fff' }] }} />)
    await wait(900)
    const qqq = calls.filter((u) => u.startsWith('/api/bars/QQQ'))
    expect(qqq.length, 'the compare symbol was asked').toBeGreaterThan(0)
    expect(qqq.every((u) => /[?&]tf=60(&|$)/.test(u)), `asked the native base only: ${qqq.join(' ')}`).toBe(true)
    const s = lineWith((x) => x.__data.length > 0 && x.__options?.color === '#fff') || lineWith((x) => x.__data.length > 0)
    expect(s, 'a comparison line was drawn').toBeTruthy()
    expect(s.__data.length, 'resampled: fewer points than the hourly base').toBeLessThan(hours().length)
  }, 30_000)

  it('X2 the index pane on a 4h chart: asked tf=60 (never tf=240)', async () => {
    const calls = serveCustom()
    render(<StockChart sym="SYN" tf="240" backgroundWarm={false} forceExtendedHours={false} indexPaneSymbol="QQQ" />)
    await wait(900)
    const qqq = calls.filter((u) => u.startsWith('/api/bars/QQQ'))
    expect(qqq.length, 'the index was asked').toBeGreaterThan(0)
    expect(qqq.every((u) => /[?&]tf=60(&|$)/.test(u)), `asked the native base only: ${qqq.join(' ')}`).toBe(true)
  }, 30_000)
})
