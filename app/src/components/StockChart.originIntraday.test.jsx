// ⭐⭐ (2026-12-10, the ticker sweep) ORIGIN ON AN INTRADAY CHART FRAMES ITS FIRST BAR, NOT SIX SECONDS LATER. FTS 60m, POWI 15m,
// KR, NWSA, FISV and AOMN 60m: the press showed "Loading chart history…" and moved nothing until its 6 s stall timer. On
// the bar store nothing is fetched for that press (useBarSnapshotBars raises D/W/M's depth only), so the landing it
// waited for never came. Real StockChart over the real store; the harness is tfViewShort's.
//   O1 (red first) the lake has nothing more: framed as soon as its load has said so, the pill gone
//   O2 the lake already settled: framed at once
//   O3 the lake still owes its depth: the press asks for it and is framed when it settles
//   O5 (review) older bars than the loaded ones: shown once they are in, never a blank half they then fill
//   O6 pressed at a past date: the present's first bar, not a 6 s wait
//   O7 Go while it waits: the dated chart is not moved
//   O4 the member's newer range press still wins over a waiting Origin
// (2026-12-19, the sweep's Origin rows 12-10..12-18, n=120: 13% <= 60 ms, 12 hangs, 16 "no change")
//   O8 history proved whole: framed IN THE CLICK, not on the next animation frame
//   O9 the server stated where the series starts and the rows reach it: framed at once, the lake never waited on
//   O10 the pointer went down on Origin: the older rows the press needs are read then, and the click frames them at once
//   O11 a young daily chart whose device copy IS the whole series: framed at once, never at the 6 s stall timer
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
    // (the build's library edit, scripts/chartLibraryPatch.mjs: a range or Origin press calls it, StockChart setRangeNow. Here a
    // range is applied in the call either way. Unnamed, the catch-all below answered a function that framed nothing.)
    setVisibleLogicalRangeNow: (r) => timeScale.setVisibleLogicalRange(r),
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

let StockChart, BARSTORE_ON, TF_SWITCH_EMPTY_HOLD_MS
const et = (d, h, m) => Math.floor(Date.UTC(2026, 10, d, h + 5, m) / 1000)
const NOW = Math.floor(Date.parse(NOW_ISO) / 1000)
function minutes() {
  const out = []
  for (let t = et(11, 9, 30); t <= NOW; t += 60) out.push({ t, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 })
  return out
}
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
// a price that depends on the DAY only (the tail and the history agree on every shared row) and spans a wide range, so a
// view that took in other rows would show another price extent
const dayBar = (t) => {
  const k = Math.floor(Date.parse(`${t}T00:00:00Z`) / 86400000)
  const c = 20 + (k % 400) * 0.25
  return { t, o: c, h: c + 1, l: c - 1, c, v: 1000 }
}
const DEEP = 4000
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
// `history`: 'ok' (the sealed deep history), 'fail' (the edge errors, and the origin's full read it queues fails too) or
// 'partial' (the web's shallow fallback: sealed AND partial, 300 older rows)
function serve({ historyLatency = 300, history = 'ok' } = {}) {
  let dTails = 0
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const down = () => { const r = { ok: false, status: 502, headers: { get: () => null }, json: async () => ({ error: 'down' }) }; r.clone = () => r; return r }
    if (/\/api\/bars-history\//.test(u)) {
      T.historyAsks = (T.historyAsks || 0) + 1
      const hsym = /\/api\/bars-history\/([^?]+)/.exec(u)?.[1] || 'SYN'
      const late = typeof historyLatency === 'function' ? historyLatency(hsym) : historyLatency
      if (history === 'fail') return new Promise((res) => setTimeout(() => res(down()), late))
      const body = history === 'partial'
        ? { ticker: hsym, tf: 'D', sealed: true, partial: true, last_sealed: '2026-11-10', bars: weekdays(900, '2026-11-10').map(dayBar) }
        : { ticker: hsym, tf: 'D', sealed: true, last_sealed: '2026-11-10', bars: weekdays(DEEP, '2026-11-10').map(dayBar) }
      return new Promise((res) => setTimeout(() => res(ok(body)), late))
    }
    if (history === 'fail' && /\/api\/bars\/[^?]+\?tf=D(&|$)/.test(u) && dTails++ > 0) return Promise.resolve(down())
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    if (!m) return Promise.resolve(ok({}))
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    // an older window (a scroll-back's, `to=` the oldest bar's day), or the window of a date gone to
    if (m[2] === '1' && to === DATED) return Promise.resolve(ok({ ticker: 'SYN', tf: '1', bars: T.dated || [] }))
    if (m[2] === '1' && to && T.olderAsks != null) T.olderAsks++
    if (m[2] === '1' && to && T.older) return T.older.then((bars) => ok({ ticker: 'SYN', tf: '1', bars }))
    if (m[2] === '1') { const bars = minutes(); return Promise.resolve(ok({ ticker: 'SYN', tf: '1', bars, ...(T.seriesFrom ? { series_from: bars[0].t } : {}) })) }
    if (m[2] === 'D') {
      const n = Math.min(Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 600), T.dRows || 600)
      T.tailAsks = (T.tailAsks || []).concat(u)
      return Promise.resolve(ok({ ticker: m[1], tf: 'D', bars: weekdays(n, '2026-11-11').map(dayBar) }))
    }
    return Promise.resolve(ok({ ticker: 'SYN', tf: m[2], bars: [] }))
  }))
}
const candle = () => T.series.find(s => s.__ctor === _real.CandlestickSeries)
let _real = null
const realCandles = () => (candle()?.__data || []).filter(p => p.open !== undefined)
const isDaily = (p) => !!p && typeof p.time !== 'number'
/** what the member sees: the bars in the visible logical range (candle index space: no compare series here) */
function frame() {
  const d = candle()?.__data || []
  if (T.ts.base == null || !d.length) return null
  const to = T.ts.base + T.ts.rightOffset
  const from = to - 600 / T.ts.barSpacing + 1
  const lo = Math.max(0, Math.ceil(from)), hi = Math.min(d.length - 1, Math.floor(to))
  let pmin = Infinity, pmax = -Infinity
  for (let i = lo; i <= hi; i++) { const p = d[i]; if (p.open === undefined) continue; pmin = Math.min(pmin, p.low); pmax = Math.max(pmax, p.high) }
  const key = (t) => (typeof t === 'object' ? JSON.stringify(t) : String(t))
  return { n: d.length, from: Math.round(from), to: Math.round(to), first: key(d[lo]?.time), last: key(d[hi]?.time), pmin, pmax, daily: isDaily(d[d.length - 1]) }
}

beforeEach(async () => {
  clock.retarget(NOW_ISO)
  cleanup()
  T.lake = null; T.older = null; T.dated = null; T.setAnchor = null; T.seriesFrom = false; T.dRows = null; T.olderAsks = null
  T.series.length = 0; T.empties.length = 0; T.push = null; T.onBar = null; T.historyAsks = 0; T.tailAsks = []
  _real = await vi.importActual('lightweight-charts')
  try { localStorage.setItem('barspack.version', '2026-11-10'); localStorage.setItem('uct.barsHistory.enabled', '1') } catch { /* */ }
  // the lake's depth, as the test says it is (`T.lake`: null = the real store's own answers)
  // ⛔ doMock, for every test: a vi.mock factory runs once, and the modules are loaded anew for each test, so the second
  // test's prefetch read the FIRST test's store while its chart drew from its own
  vi.doMock('../data/barStore/prefetch', async (orig) => {
    const real = await orig()
    return {
      ...real,
      lakePending: (...x) => (T.lake ? T.lake.due : real.lakePending(...x)),
      lakeUnavailable: (...x) => (T.lake ? false : real.lakeUnavailable(...x)),
      lakeForView: (...x) => { if (!T.lake) return real.lakeForView(...x); T.lake.asks++; return T.lake.load },
    }
  })
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default; BARSTORE_ON = mod.__barStore
  ;({ TF_SWITCH_EMPTY_HOLD_MS } = await import('./chart/useBarSnapshotBars'))
}, 60_000)   // (the first test's cold import of StockChart under load ran past the 10 s default hook bound)

const DATED = '2026-11-03'
/** one regular session's minutes of 2026-11-`d` */
const session = (d) => Array.from({ length: 390 }, (_, i) => ({ t: et(d, 9, 30) + i * 60, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 }))
const origin = () => act(async () => { fireEvent.click(screen.getByText('Origin')) })
const pill = () => document.body.textContent.includes('Loading chart history')
/** bar 0 at the centre of the plot (StockChart centerFirstBar): as many bars of blank left of it as bars right of it */
const atOrigin = () => { const f = frame(); return !!f && f.from < -10 && Math.abs(f.from + f.to) <= 3 }
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(20) } return null }
async function mount() {
  serve()
  // the host's date box (ChartWidget): a range button hands the date back
  const Host = () => {
    const [anchor, setAnchor] = useState(null)
    T.setAnchor = (a) => act(async () => { setAnchor(a) })
    return <StockChart sym="SYN" tf="1" backgroundWarm={false} showRangeSelector forceExtendedHours={false}
      anchorDate={anchor?.date ?? null} anchorWidth={anchor?.width ?? null} onAnchorRelease={anchor ? () => setAnchor(null) : undefined} />
  }
  render(<Host />)
  expect(await until(() => realCandles().length > 0 && !!screen.queryByText('Origin'), 8000), 'the 1m chart painted, with its range bar').not.toBeNull()
  expect(BARSTORE_ON).toBe(true)
  expect(atOrigin(), 'NON-VACUITY: not there yet').toBe(false)
}

describe('Origin on an intraday chart (real StockChart)', () => {
  it('O1 framed when the lake has said it has nothing more, never at the 6 s stall timer', async () => {
    await mount()
    await origin()
    expect(await until(atOrigin, 3000), 'the press did nothing').not.toBeNull()
    await wait(100)
    expect(pill(), 'the loading pill stayed').toBe(false)
  }, 30_000)
  it('O2 pressed again once the lake has settled: framed at once', async () => {
    await mount()
    await wait(1500)
    await origin()
    expect(await until(atOrigin, 600), 'the press did nothing').not.toBeNull()
  }, 30_000)
  /** the lake still owes this chart its depth, until the returned call says it has settled (with nothing more) */
  const owing = () => {
    let done
    T.lake = { due: true, asks: 0, load: new Promise((r) => { done = r }) }
    return () => act(async () => { T.lake.due = false; done(true); await T.lake.load })
  }
  it('O3 the lake still owes its depth: asked for it, waits with the pill, and is framed the moment it settles with none', async () => {
    await mount()
    const settle = owing()
    await origin()
    await wait(400)
    expect(T.lake.asks, 'the press asked for the depth').toBe(1)
    expect(atOrigin(), 'framed on a chart whose depth is still coming').toBe(false)
    expect(pill()).toBe(true)
    await settle()
    expect(await until(atOrigin, 1000), 'not framed when the load settled').not.toBeNull()
    await wait(100)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O4 a newer range press wins over an Origin still waiting', async () => {
    await mount()
    const settle = owing()
    await origin()
    await act(async () => { fireEvent.click(screen.getByText('3M')) })
    await settle()
    await wait(800)
    expect(T.lake.asks, 'NON-VACUITY: the Origin press was waiting').toBe(1)
    expect(atOrigin(), 'the older Origin press moved the view after the newer one').toBe(false)
  }, 30_000)
  it('O5 older bars exist: held until they are in, then shown with its left half drawn', async () => {
    let land
    T.older = new Promise((r) => { land = () => r([4, 5, 6, 9, 10].flatMap(session)) })
    await mount()
    const first = realCandles()[0].time
    // every frame that shows that bar at the centre: where its left edge is
    const shown = []
    const at = (f) => candle().__data[Math.round((f.from + f.to) / 2)]?.time
    const id = setInterval(() => { const f = frame(); if (f && at(f) === first) shown.push(f.from) }, 2)
    await origin()
    await wait(500)
    expect(pill(), 'waiting for them').toBe(true)
    expect(shown, 'shown before its older bars were in').toEqual([])
    await act(async () => { land() })
    expect(await until(() => shown.length > 0, 3000), 'not framed').not.toBeNull()
    await wait(800)
    clearInterval(id)
    expect(Math.min(...shown), 'a frame with a blank left half').toBeGreaterThanOrEqual(0)
    expect(at(frame())).toBe(first)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O6 pressed at a past date: the first bar of the present chart, well inside the 6 s', async () => {
    T.dated = [2, 3].flatMap(session)
    await mount()
    const today = realCandles()[0].time
    await T.setAnchor({ date: DATED, width: 100 })
    expect(await until(() => realCandles().length > 0 && realCandles()[0].time < today, 5000), 'NON-VACUITY: the chart is at the date').not.toBeNull()
    const settle = owing()
    await origin()
    // the lake's depth lands on the present chart: older than it was, newer than the date the press was made at
    const { getBarStore } = await import('../data/barStore')
    const { registry } = getBarStore()
    const key = 'SYN_1'
    const { peekBars } = await import('../data/barStore/prefetch')
    expect(registry.peek(key)?.bars?.length, 'NON-VACUITY: the present chart is held').toBeGreaterThan(0)
    await act(async () => { registry.dispatch(key, { type: 'scroll-back', key, gen: registry.getSnapshot(key).gen, payload: { ticker: 'SYN', tf: '1', bars: [9, 10].flatMap(session) }, server: true }) })
    expect(registry.peek(key).bars[0].t, 'NON-VACUITY: it landed').toBe(et(9, 9, 30))
    expect(peekBars('SYN', '1')?.[0]?.t, 'NON-VACUITY: the chart and its readers share one store').toBe(et(9, 9, 30))
    await settle()
    expect(await until(atOrigin, 3000), 'not framed').not.toBeNull()
    expect(realCandles()[0].time > today - 8 * 86400 && realCandles()[0].time < today, 'on the present chart').toBe(true)
    await wait(800)
    expect(atOrigin(), 'moved off it again').toBe(true)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O7 a date gone to while Origin waits: the dated chart stays at its date', async () => {
    T.dated = [2, 3].flatMap(session)
    await mount()
    const settle = owing()
    await origin()
    expect(pill(), 'NON-VACUITY: the press is waiting').toBe(true)
    const first = realCandles()[0].time
    await T.setAnchor({ date: DATED, width: 100 })
    expect(await until(() => realCandles().length > 0 && realCandles()[0].time < first, 5000)).not.toBeNull()
    const was = frame()
    await settle()
    await wait(1200)
    expect(atOrigin(), 'a press from before the date moved the chart').toBe(false)
    expect(frame()).toEqual(was)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O8 history proved whole: framed in the click itself, not on the next animation frame', async () => {
    T.seriesFrom = true   // (the server stated where the series starts: the history is proved whole)
    await mount()
    act(() => { fireEvent.click(screen.getByText('Origin')) })   // (synchronous: no frame, no timer runs before the read)
    expect(atOrigin(), 'the press waited for a frame').toBe(true)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O9 the server stated where the series starts and the rows reach it: framed at once, the lake never waited on', async () => {
    T.seriesFrom = true
    await mount()
    owing()   // (the lake still owes its depth: without the statement the press would wait for it, O3)
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    expect(atOrigin(), 'a whole series waited for the lake').toBe(true)
    expect(T.lake.asks, 'the press asked the lake for rows the server said do not exist').toBe(0)
    expect(pill()).toBe(false)
  }, 30_000)
  it('O10 the pointer went down on Origin: its older rows are read then, and the click frames them at once', async () => {
    let land
    T.older = new Promise((r) => { land = () => r([4, 5, 6, 9, 10].flatMap(session)) })
    T.olderAsks = 0
    await mount()
    const first = realCandles()[0].time
    await act(async () => { fireEvent.pointerDown(screen.getByText('Origin'), { button: 0 }) })
    expect(await until(() => T.olderAsks > 0, 2000), 'the pointer going down asked nothing').not.toBeNull()
    await act(async () => { land() })
    expect(await until(() => realCandles()[0].time < first, 3000), 'NON-VACUITY: the older rows are drawn').not.toBeNull()
    expect(atOrigin(), 'NON-VACUITY: not framed before the click').toBe(false)
    const asked = T.olderAsks
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    const f = frame()
    expect(candle().__data[Math.round((f.from + f.to) / 2)]?.time, 'the click did not frame the prepared bar').toBe(first)
    expect(f.from, 'a blank left half').toBeGreaterThanOrEqual(0)
    expect(pill()).toBe(false)
    await wait(300)
    expect(T.olderAsks, 'the press asked again for rows its preparation read').toBe(asked)
  }, 30_000)
  it('O11 a young daily chart whose device copy IS the whole series: framed at once, never at the 6 s stall timer', async () => {
    T.dRows = 300
    serve({ history: 'fail' })
    render(<StockChart sym="YNG" tf="D" backgroundWarm={false} showRangeSelector forceExtendedHours={false} />)
    expect(await until(() => realCandles().length > 0 && !!screen.queryByText('Origin'), 8000), 'the daily chart painted').not.toBeNull()
    expect(realCandles().length, 'NON-VACUITY: a young listing, under the first-paint depth').toBe(300)
    const { getBarStore } = await import('../data/barStore')
    const persist = getBarStore().persist
    const was = persist.deviceWhole
    // CONTROL: nothing proves it whole: the press holds with the pill (the load path)
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    expect(atOrigin(), 'NON-VACUITY: framed with no proof').toBe(false)
    expect(pill(), 'NON-VACUITY: the load path').toBe(true)
    await act(async () => { fireEvent.click(screen.getByText('1Y')) })   // (a newer press drops the waiting one, O4)
    // the device copy says it is the symbol's whole served series (persist.deviceWhole, the proof the network skips the deep join on)
    persist.deviceWhole = (k) => (String(k).startsWith('YNG') ? true : was.call(persist, k))
    try {
      act(() => { fireEvent.click(screen.getByText('Origin')) })
      expect(atOrigin(), 'a whole young daily waited for history that does not exist').toBe(true)
      expect(pill()).toBe(false)
    } finally { persist.deviceWhole = was }
  }, 30_000)

})
