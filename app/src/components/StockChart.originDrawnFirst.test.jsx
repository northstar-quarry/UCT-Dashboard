// ⛔ (2026-12-27, the cloud A/B's design-6 rows: DG 60m on c6-6538n pair-1 base, Origin framed in the click (63 ms) on the
// 19,639 rows the chart had drawn while the store held 48,212, whole: the chart's own first row (a 2019 bar) centred with a
// blank left half, then the 28,573 older rows drawn into that half, "filled 35->69 visible bars, 34 older in", and the view
// left on the 2019 bar, never at the origin) AN INTRADAY ORIGIN CENTRES THE STORE'S FIRST BAR ONLY ONCE THE CHART DRAWS IT
// (StockChart startIntradayOrigin + its effect, rangeNav.originDrawn). The harness is StockChart.originIntraday's; the store's
// rows as Origin reads them (`peekBars`) are held apart from the rows the chart draws (the registry): the chart behind the store.
//   D1 (red first) the prepared press: not framed in the click on a first drawn bar that is not the first; framed at the
//      store's first bar once it is drawn, the view never centred on another bar
//   D2 (red first) the press with no preparation (the history whole at the press): the same, through the effect
//   D3 the chart never draws them: framed by the 6 s stall timer, never stuck
//   D4 (control, green without the change) the chart draws the store's first bar: framed in the click, as before
//   D5 (the review's; red on the raw first row) the key holds pre-market rows the view never draws: framed in the click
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
  T.lake = null; T.peek = null; T.whole = false; T.older = null; T.dated = null; T.setAnchor = null; T.seriesFrom = false; T.dRows = null; T.olderAsks = null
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
      // the rows the STORE holds, as StockChart's Origin reads them (`T.peek`), apart from the rows the chart draws (the registry)
      peekBars: (...x) => (T.peek ? T.peek : real.peekBars(...x)),
      historyComplete: (...x) => (T.whole ? true : real.historyComplete(...x)),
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

const OLDER = () => [4, 5, 6, 9, 10].flatMap(session)
/** the store holds the older sessions and today; the chart draws today only (`T.peek`) */
const storeAhead = () => { T.peek = [...OLDER(), ...minutes()] }
/** the time at the centre of the view (the bar Origin centred) */
const centred = () => { const f = frame(); return f ? candle().__data[Math.round((f.from + f.to) / 2)]?.time : null }
/** the older rows reach the chart (the registry): the chart draws what the store held */
async function drawOlder() {
  const { getBarStore } = await import('../data/barStore')
  const { registry } = getBarStore()
  const key = 'SYN_1'
  await act(async () => { registry.dispatch(key, { type: 'scroll-back', key, gen: registry.getSnapshot(key).gen, payload: { ticker: 'SYN', tf: '1', bars: OLDER() }, server: true }) })
}
/** every bar centred from now on (sampled every 2 ms) */
function watchCentre() {
  const seen = new Set()
  const id = setInterval(() => { const f = frame(); if (f && f.from < -10 && Math.abs(f.from + f.to) <= 3) seen.add(centred()) }, 2)
  return { seen, stop: () => clearInterval(id) }
}

describe('Origin on an intraday chart drawn behind its store (real StockChart)', () => {
  it('D1 the prepared press: never centred on a first drawn bar that is not the first; framed at the first bar once drawn', async () => {
    T.olderAsks = 0
    T.older = Promise.resolve([])   // (the preparation's older read: nothing more, so it is done)
    await mount()
    const today = realCandles()[0].time
    storeAhead()
    await act(async () => { fireEvent.pointerDown(screen.getByText('Origin'), { button: 0 }) })
    await wait(400)   // (the preparation reads and is done)
    T.whole = true    // (the store's history proved whole: the 48,212 rows of the DG trace)
    const w = watchCentre()
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    expect(atOrigin() && centred() === today, 'framed in the click on the chart\'s own first bar, not the store\'s first').toBe(false)
    await wait(300)
    await drawOlder()
    expect(realCandles()[0].time, 'NON-VACUITY: the older rows are drawn').toBeLessThan(today)
    expect(await until(() => atOrigin() && realCandles()[0].time < today, 3000), 'not framed at the first bar once it was drawn').not.toBeNull()
    await wait(300)
    w.stop()
    expect(atOrigin(), 'moved off the origin').toBe(true)
    expect([...w.seen].filter((t) => t === today), 'a bar that is not the first was centred').toEqual([])
  }, 30_000)
  it('D2 no preparation, the history whole at the press: the same, through the effect', async () => {
    await mount()
    const today = realCandles()[0].time
    storeAhead()
    T.whole = true
    const w = watchCentre()
    await act(async () => { fireEvent.click(screen.getByText('Origin')) })
    await wait(500)
    expect(atOrigin() && centred() === today, 'framed on the chart\'s own first bar while the store\'s first was not drawn').toBe(false)
    await drawOlder()
    expect(await until(() => atOrigin() && realCandles()[0].time < today, 3000), 'not framed at the first bar once it was drawn').not.toBeNull()
    await wait(300)
    w.stop()
    expect([...w.seen].filter((t) => t === today), 'a bar that is not the first was centred').toEqual([])
  }, 30_000)
  it('D3 the chart never draws them: framed by the 6 s stall timer, never stuck', async () => {
    await mount()
    storeAhead()
    T.whole = true
    await act(async () => { fireEvent.click(screen.getByText('Origin')) })
    await wait(1000)
    expect(atOrigin(), 'NON-VACUITY: waiting').toBe(false)
    expect(await until(atOrigin, 7000), 'the press never framed').not.toBeNull()
    expect(pill()).toBe(false)
  }, 30_000)
  it('D4 (control) the chart draws the store\'s first bar: framed in the click, as before', async () => {
    T.older = Promise.resolve([])
    await mount()
    const today = realCandles()[0].time
    await drawOlder()
    storeAhead()   // (the same rows the chart draws)
    await act(async () => { fireEvent.pointerDown(screen.getByText('Origin'), { button: 0 }) })
    await wait(400)
    T.whole = true
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    expect(atOrigin(), 'a drawn first bar waited').toBe(true)
    expect(centred(), 'centred on a bar that is not the first').toBeLessThan(today)
  }, 30_000)
  // ⛔ (2026-12-27, review of #6613: D5 is the reviewer's) the store's first row AS THIS VIEW DRAWS IT (chartDerived.viewRowsOf):
  // compared raw, its pre-market first row is one the view never draws, and Origin waited the 6 s stall timer (6007 ms measured)
  it('D5 (review) the key holds pre-market rows a regular-hours view never draws (prefetch _viewRows): framed in the click, as master', async () => {
    T.older = Promise.resolve([])
    await mount()
    const today = realCandles()[0].time
    await drawOlder()
    const pre = Array.from({ length: 90 }, (_, i) => ({ t: et(4, 8, 0) + i * 60, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 }))
    T.peek = [...pre, ...OLDER(), ...minutes()]   // (the same rows the chart draws, plus 08:00-09:29 of the first day)
    await act(async () => { fireEvent.pointerDown(screen.getByText('Origin'), { button: 0 }) })
    await wait(400)
    T.whole = true
    act(() => { fireEvent.click(screen.getByText('Origin')) })
    const inClick = atOrigin()
    expect(inClick, 'an Origin whose first drawn bar IS the first regular-hours bar waited').toBe(true)
    expect(centred(), 'centred on a bar that is not the first').toBeLessThan(today)
  }, 30_000)
})
