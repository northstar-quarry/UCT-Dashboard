// ⚡ (2026-12-20, GO TO A DATE: the Enter's task re-set every series with the whole window read) A DATE JUMP'S ONE SETDATA IS
// THE CUT ITS ANCHOR FRAME DRAWS. Real StockChart, the bar store, dateWayBack's harness (a 1m chart; the date box's anchor
// set by the host). Traced on production (rig-coverage de-trace): the load at the date kept the render window decided for
// the present (the same symbol and timeframe key), whose start TIME the dated rows do not reach, so the library was handed
// every row of the window read (3,000-6,000 on 1m/5m, 29-35 ms), then the anchor frame extended it again.
//   W1 the jump's FIRST candle setData is already the cut around the anchor, and every one is a few screens (CONTROL: the
//      read is long, and the anchor bar is mid-read, out of the present's cut)
//   W2 ...and the frame drawn is the anchor's: the date's last bar at the right edge, the member's span
//   W3 a second date inside the rows already read: the anchor frame re-places the window for it (control.placeFor),
//      never extends it from there to the old window's end (CONTROL: the second date is clear of the first cut)
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'


const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, empties: [], handed: 0, calls: [] }))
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
      setData: (d) => { if (!(d || []).length && s.__ctor === real.CandlestickSeries) T.empties.push(Date.now()); if (s.__ctor === real.CandlestickSeries) { T.handed += (d || []).length; T.calls.push({ n: (d || []).length, first: d?.[0]?.time, last: d?.at?.(-1)?.time }) } s.__data = [...(d || [])]; recompute() },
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
    if (m[2] === '1' && to === DATED2 && T.dated) return Promise.resolve(ok({ ticker: 'SYN', tf: '1', bars: T.dated }))
    if (m[2] === '1' && to === DATED) return Promise.resolve(ok(T.dated === 'none' ? { ticker: 'SYN', tf: '1', bars: [], no_data: true } : { ticker: 'SYN', tf: '1', bars: T.dated || [] }))
    if (m[2] === '1' && to && T.older) return T.older.then((bars) => ok({ ticker: 'SYN', tf: '1', bars }))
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
  T.lake = null; T.older = null; T.dated = null; T.setAnchor = null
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
const DATED2 = '2026-10-20'
/** bar 0 at the centre of the plot (StockChart centerFirstBar): as many bars of blank left of it as bars right of it */
const atOrigin = () => { const f = frame(); return !!f && f.from < -10 && Math.abs(f.from + f.to) <= 3 }
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(20) } return null }
async function mount(props = {}) {
  serve()
  // the host's date box (ChartWidget): a range button hands the date back
  const Host = () => {
    const [anchor, setAnchor] = useState(null)
    T.setAnchor = (a) => act(async () => { setAnchor(a) })
    return <StockChart {...props} sym="SYN" tf="1" backgroundWarm={false} showRangeSelector forceExtendedHours={false}
      anchorDate={anchor?.date ?? null} anchorWidth={anchor?.width ?? null} onAnchorRelease={anchor ? () => setAnchor(null) : undefined} />
  }
  render(<Host />)
  expect(await until(() => realCandles().length > 0 && !!screen.queryByText('Origin'), 8000), 'the 1m chart painted, with its range bar').not.toBeNull()
  expect(BARSTORE_ON).toBe(true)
  expect(atOrigin(), 'NON-VACUITY: not there yet').toBe(false)
}

// a regular session's minutes on a 2026 weekday (ET: EDT before Nov 1, EST after)
const sessionOn = (m0, d) => {
  const off = m0 < 10 ? 4 : 5
  const open = Math.floor(Date.UTC(2026, m0, d, 9 + off, 30) / 1000)
  return Array.from({ length: 390 }, (_, i) => ({ t: open + i * 60, o: 50 + (i % 7) * 0.1, h: 50.5 + (i % 7) * 0.1, l: 49.5, c: 50.1, v: 100 }))
}
// the window read at the date: 16 sessions up to it (Oct 13 - Nov 3) and 5 after it (Nov 4 - 10), 8,190 rows. The rows after
// the date put the anchor bar mid-read: the present's cut (the newest rows) does not hold it
const BEFORE = [13, 14, 15, 16, 19, 20, 21, 22, 23, 26, 27, 28, 29, 30].flatMap((d) => sessionOn(9, d)).concat(sessionOn(10, 2), sessionOn(10, 3))
const READ = BEFORE.concat(...[4, 5, 6, 9, 10].map((d) => sessionOn(10, d)))
const ANCHOR_T = BEFORE.at(-1).t
// the chart hands the library ET wall-clock times (adjustTime): November 2026 is EST, UTC-5
const LIB = (t) => t - 5 * 3600
const WIDTH = 100

describe('a date jump hands the library the cut its anchor frame draws (real StockChart)', () => {
  it('W1 + W2 one cut around the anchor, framed at the date', async () => {
    T.dated = READ
    await mount()
    T.handed = 0
    T.calls.length = 0
    await T.setAnchor({ date: DATED, width: WIDTH })
    expect(await until(() => frame()?.last === String(LIB(ANCHOR_T)), 5000), `NON-VACUITY: framed at the date; ${JSON.stringify(frame())}`).not.toBeNull()
    await wait(200)
    expect(READ.length, 'CONTROL: the read is long').toBeGreaterThan(8000)
    const jump = T.calls.filter((c) => c.n > 0)
    expect(jump.length, 'NON-VACUITY: the jump set the candles').toBeGreaterThan(0)
    // the FIRST rows handed are already the anchor's cut (never the present's cut, then the anchor's: two data passes)
    expect(jump[0].first, `first cut ${JSON.stringify(jump)}`).toBeLessThanOrEqual(LIB(ANCHOR_T) - WIDTH * 60)
    expect(jump[0].last, `first cut ${JSON.stringify(jump)}`).toBeGreaterThanOrEqual(LIB(ANCHOR_T))
    for (const c of jump) expect(c.n, `every cut a few screens: ${JSON.stringify(jump)}`).toBeLessThanOrEqual(1500)
    expect(realCandles().length, 'the library holds a few screens').toBeLessThanOrEqual(1500)
    const f = frame()
    expect(f.to - f.from + 1, 'the member\'s span').toBeGreaterThanOrEqual(WIDTH - 2)
    expect(f.to - f.from + 1).toBeLessThanOrEqual(WIDTH + 2)
  }, 30_000)

  it('W3 a second date inside the rows read: the frame re-places the window, never extends it', async () => {
    T.dated = READ
    await mount()
    await T.setAnchor({ date: DATED, width: WIDTH })
    expect(await until(() => frame()?.last === String(LIB(ANCHOR_T)), 5000), `NON-VACUITY: framed at the first date; ${JSON.stringify(frame())}`).not.toBeNull()
    await wait(200)
    // October 2026 is EDT, UTC-4
    const t2 = sessionOn(9, 20).at(-1).t - 4 * 3600
    expect(realCandles()[0].time, 'CONTROL: the second date is clear of the first cut').toBeGreaterThan(t2)
    T.calls.length = 0
    await T.setAnchor({ date: DATED2, width: WIDTH })
    expect(await until(() => frame()?.last === String(t2), 5000), `NON-VACUITY: framed at the second date; ${JSON.stringify(frame())}`).not.toBeNull()
    await wait(200)
    for (const c of T.calls) expect(c.n, `every cut a few screens: ${JSON.stringify(T.calls)}`).toBeLessThanOrEqual(1500)
    expect(realCandles().length, 'the library holds a few screens').toBeLessThanOrEqual(1500)
    const f = frame()
    expect(f.to - f.from + 1, 'the member\'s span').toBeGreaterThanOrEqual(WIDTH - 2)
    expect(f.to - f.from + 1).toBeLessThanOrEqual(WIDTH + 2)
  }, 30_000)
})
