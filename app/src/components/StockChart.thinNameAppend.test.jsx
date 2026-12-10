// ⭐⭐ (2026-12-10, the market-hours sweep) A THIN NAME'S NEXT PRINT MOVES THE VIEW BY ONE BAR. DFIN 1m: 09:30, then 09:43. The
// hidden future-axis line held a place for each of the twelve minutes between: the view was moved thirteen, the twelve
// places then left the axis, and the chart kept twelve blank bars too many on its right (6.12 to 18.12; SUNC 10.12).
// Real StockChart over the real store; the library double is originIntraday's, with the library's own rule that a set
// range is applied at its next draw.
//   N1 a live bar twelve minutes past the newest: the same right margin, no empty place before it
//   N2 the same, a closed bar of the server's answer
//   N3 CONTROL the very next minute: the same margin
//   N4 the member looking at older bars: the view stays where it is
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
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
function minutes(last = T.until ?? NOW) {
  const out = []
  for (let t = et(11, 9, 30); t <= last; t += 60) out.push({ t, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 })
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
    if (m[2] === '1') return Promise.resolve(ok({ ticker: 'SYN', tf: '1', bars: minutes() }))
    if (m[2] === 'D') {
      const n = Math.min(Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 600), 600)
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
  T.until = null
  T.series.length = 0; T.empties.length = 0; T.push = null; T.onBar = null; T.historyAsks = 0; T.tailAsks = []
  _real = await vi.importActual('lightweight-charts')
  try { localStorage.setItem('barspack.version', '2026-11-10'); localStorage.setItem('uct.barsHistory.enabled', '1') } catch { /* */ }
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default; BARSTORE_ON = mod.__barStore
  ;({ TF_SWITCH_EMPTY_HOLD_MS } = await import('./chart/useBarSnapshotBars'))
}, 60_000)   // (the first test's cold import of StockChart under load ran past the 10 s default hook bound)

const KEY = 'SYN_1'
const LAST = et(11, 12, 20)
const px = { o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 }
const margin = () => Math.round(T.ts.rightOffset * 100) / 100
/** the chart's own time of the candle at `t` (its axis is the ET wall clock) */
const axis = (t) => realCandles()[0].time + (t - et(11, 9, 30))
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
let registry
const answer = (bars) => act(async () => { registry.dispatch(KEY, { type: 'rest-full', key: KEY, gen: registry.getSnapshot(KEY).gen, payload: { ticker: 'SYN', tf: '1', bars } }) })
async function mount() {
  T.until = LAST - 60
  serve()
  render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} />)
  expect(await until(() => realCandles().length > 0 && realCandles().at(-1).time === axis(LAST - 60), 8000), 'the chart painted through 12:19').toBe(true)
  ;({ registry } = (await import('../data/barStore')).getBarStore())
  // (the axis line is first written at a bar that lands on the built chart)
  T.until = LAST
  await answer(minutes(LAST))
  expect(await until(() => realCandles().at(-1).time === axis(LAST), 3000), '...and through 12:20').toBe(true)
  await wait(600)
  expect(T.ts.points.filter((t) => t > axis(LAST)).length, 'NON-VACUITY: the axis holds places past the newest bar').toBeGreaterThan(10)
}
const live = (t) => act(async () => { registry.dispatch(KEY, { type: 'push-bar', key: KEY, event: { sym: 'SYN', t, ...px, rev: NOW * 1000 } }) })
const places = (a, b) => T.ts.points.indexOf(axis(b)) - T.ts.points.indexOf(axis(a))

describe('a thin name prints again (real StockChart)', () => {
  it('N1 a live bar past the next slots: the same right margin, nothing empty before it', async () => {
    await mount()
    const was = margin()
    await live(et(11, 12, 47))
    expect(await until(() => realCandles().at(-1)?.time === axis(et(11, 12, 47)), 3000), 'the new bar is drawn').toBe(true)
    await wait(400)
    expect(margin(), 'blank bars on the right').toBeCloseTo(was, 1)
    expect(places(LAST, et(11, 12, 47)), 'empty places between the two bars').toBe(1)
  }, 30_000)
  it('N2 the same for a closed bar of an answer', async () => {
    await mount()
    const was = margin()
    await answer([...minutes(LAST), { t: et(11, 12, 40), ...px }, { t: et(11, 12, 45), ...px }])
    expect(await until(() => realCandles().at(-1)?.time === axis(et(11, 12, 45)), 3000), 'the new bars are drawn').toBe(true)
    await wait(400)
    expect(margin()).toBeCloseTo(was, 1)
    expect(places(LAST, et(11, 12, 45))).toBe(2)
  }, 30_000)
  it('N3 CONTROL the very next minute: the same margin', async () => {
    await mount()
    const was = margin()
    await live(LAST + 60)
    expect(await until(() => realCandles().at(-1)?.time === axis(LAST + 60), 3000)).toBe(true)
    await wait(400)
    expect(margin()).toBeCloseTo(was, 1)
  }, 30_000)
  it('N4 the member looking at older bars: the view stays where it is', async () => {
    await mount()
    act(() => { T.ts.rightOffset = -60; T.ts.barSpacing = 12 })
    const was = frame()
    await live(et(11, 12, 47))
    expect(await until(() => realCandles().at(-1)?.time === axis(et(11, 12, 47)), 3000)).toBe(true)
    await wait(400)
    expect({ from: frame().from, to: frame().to }).toEqual({ from: was.from, to: was.to })
  }, 30_000)
})
