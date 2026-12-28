// ⭐⭐ (2026-12-27, the cloud A/B's design-6 rows: 3M on a 5m chart at 3x CPU drew the ~1,050 rows held with ~5,000 blank
// slots left of them, then "filled ->4000 visible bars" 200-420 ms later as the backfill's window was drawn: 9 presses on
// the A/B and A/A rows) AN INTRADAY RANGE PRESS WHOSE FRAME REACHES PAST THE ROWS DRAWN IS DRAWN ONCE, WITH THE ROWS THAT
// ARE COMING (StockChart holdRangeForWindow, rangeNav.rangeWindowHold). Real StockChart over the real store; the harness is
// StockChart.originIntraday's.
//   W1 (red first) the next older window is asked at the press; the frame is held until it is drawn, never a blank left
//   W2 (red first) the store already holds rows the chart has not drawn: held until they are drawn, nothing asked
//   W3 the window never comes: framed on the rows drawn after RANGE_READ_WAIT_MS (2026-12-28: while the read runs), never stuck
//   W4 (control) a frame the drawn rows already fill: framed in the click, nothing asked
//   W6 the window answers "nothing older": framed at once, not at the hold's end
//   W5 a re-render while held (a new candle from the tail) does not end the hold
//   X1/X2 (the review's) X3: a regular-hours view of a key that also holds pre- and post-market rows: the store counted as
//      the view draws it (chartDerived.viewRowsOf); X1 and X3 red on the raw count (each waited the whole hold)
//   W7 (red first) a wheel during the hold drops it; W9 a drag past 8 px does too; W8 (control) a click does not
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

let StockChart, BARSTORE_ON, RANGE_WINDOW_HOLD_MS, RANGE_READ_WAIT_MS
// (New York wall clock: EDT, UTC-4, until 2026-11-01; EST after. On a flat +5 the EDT sessions' last hour read as post-market,
// rows a regular-hours view never draws, and the store counted as the view draws it (viewRowsOf) came up short of the frame)
const et = (m, d, h, mi) => Math.floor(Date.UTC(2026, m - 1, d, h + (m < 11 || (m === 11 && d < 1) ? 4 : 5), mi) / 1000)
const NOW = Math.floor(Date.parse(NOW_ISO) / 1000)
/** one regular session's 5-minute bars of 2026-`m`-`d` (`until`: a cut, in seconds) */
const session = (m, d, until = Infinity) => {
  const out = []
  for (let i = 0; i < 78; i++) { const t = et(m, d, 9, 30) + i * 300; if (t <= until) out.push({ t, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 }) }
  return out
}
/** weekdays of 2026 from (m0, d0) up to (m1, d1) inclusive, as [m, d] */
function days(m0, d0, m1, d1) {
  const out = []
  const d = new Date(Date.UTC(2026, m0 - 1, d0))
  const end = Date.UTC(2026, m1 - 1, d1)
  while (d.getTime() <= end) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) out.push([d.getUTCMonth() + 1, d.getUTCDate()]); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
// the rows a fresh 5m chart holds: Fri 11-06, Mon 11-09, Tue 11-10 and today so far (a weekend inside: ~1,600 s a bar, so
// 3M frames ~4,900 bars, inside the axis's room, on 273 rows: a blank left edge of ~4,600 slots)
const ethSession = (m, d, until = Infinity) => { const out = []; for (let i = 0; i < 192; i++) { const t = et(m, d, 4, 0) + i * 300; if (t <= until) out.push({ t, o: 50, h: 50.2, l: 49.8, c: 50.1, v: 100 }) } return out }
const heldEth = () => [...ethSession(11, 6), ...ethSession(11, 9), ...ethSession(11, 10), ...ethSession(11, 11, NOW - 300)]
const held = () => T.eth ? heldEth() : [...session(11, 6), ...session(11, 9), ...session(11, 10), ...session(11, 11, NOW - 300)]
// the older window: every session from 08-03 to 11-05 (enough for the 3M frame)
const olderRows = () => days(8, 3, 11, 5).flatMap(([m, d]) => session(m, d))
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    if (!m) return Promise.resolve(ok({}))
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    if (m[2] === '5' && to) { T.olderAsks++; return T.older ? T.older.then((bars) => ok({ ticker: 'SYN', tf: '5', bars })) : new Promise(() => {}) }
    if (m[2] === '5') return Promise.resolve(ok({ ticker: 'SYN', tf: '5', bars: held() }))
    return Promise.resolve(ok({ ticker: 'SYN', tf: m[2], bars: [] }))
  }))
}
const candle = () => T.series.find(s => s.__ctor === _real.CandlestickSeries)
let _real = null
const realCandles = () => (candle()?.__data || []).filter(p => p.open !== undefined)
/** what the member sees: the visible logical range over the candles (`from` < 0: blank slots left of the first candle) */
function frame() {
  const d = candle()?.__data || []
  if (T.ts.base == null || !d.length) return null
  const to = T.ts.base + T.ts.rightOffset
  const from = to - 600 / T.ts.barSpacing + 1
  return { n: d.length, from, to, width: to - from }
}
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(20) } return null }
/** every frame drawn from now on, sampled every 2 ms */
function watch() {
  const seen = []
  const id = setInterval(() => { const f = frame(); if (f) { const l = seen[seen.length - 1]; if (!l || Math.abs(l.from - f.from) > 0.5 || Math.abs(l.width - f.width) > 0.5) seen.push(f) } }, 2)
  return { seen, stop: () => clearInterval(id) }
}
/** the 3M frame: thousands of bars wide (the default view shows ~100) */
const isRange = (f) => !!f && f.width > 2000
const press = (label = '3M') => act(() => { fireEvent.click(screen.getByText(label)) })

beforeEach(async () => {
  clock.retarget(NOW_ISO)
  cleanup()
  T.older = null; T.olderAsks = 0; T.eth = false
  T.series.length = 0; T.empties.length = 0; T.push = null; T.onBar = null
  _real = await vi.importActual('lightweight-charts')
  try { localStorage.setItem('barspack.version', '2026-11-10'); localStorage.setItem('uct.barsHistory.enabled', '1') } catch { /* */ }
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default; BARSTORE_ON = mod.__barStore
  ;({ RANGE_WINDOW_HOLD_MS, RANGE_READ_WAIT_MS } = await import('./chart/rangeNav'))
}, 60_000)

async function mount() {
  serve()
  render(<StockChart sym="SYN" tf="5" backgroundWarm={false} showRangeSelector forceExtendedHours={false} />)
  expect(await until(() => realCandles().length > 0 && !!screen.queryByText('3M'), 8000), 'the 5m chart painted, with its range bar').not.toBeNull()
  expect(BARSTORE_ON).toBe(true)
  await wait(300)
  if (!T.eth) expect(realCandles().length, 'NON-VACUITY: the held rows only').toBe(held().length)
  expect(isRange(frame()), 'NON-VACUITY: not framed yet').toBe(false)
}

describe('an intraday range press reaching past the rows drawn (real StockChart)', () => {
  it('W1 the next older window is asked at the press, and the frame waits for it: one paint, never a blank left edge', async () => {
    let land
    T.older = new Promise((r) => { land = () => r(olderRows()) })
    await mount()
    const w = watch()
    await press()
    await wait(150)
    expect(T.olderAsks, 'the press asked no older window').toBe(1)
    expect(w.seen.filter(isRange), 'framed before the window it frames was drawn').toEqual([])
    await act(async () => { land() })
    expect(await until(() => isRange(frame()), 2000), 'not framed once the window was drawn').not.toBeNull()
    await wait(300)
    w.stop()
    const framed = w.seen.filter(isRange)
    expect(realCandles().length, 'NON-VACUITY: the window is drawn').toBeGreaterThan(held().length + 4000)
    expect(framed.length, 'the press drew more than one frame').toBe(1)
    expect(framed[0].from, 'the frame had a blank left edge the window then filled').toBeGreaterThanOrEqual(-1)
  }, 30_000)
  it('W5 the chart re-renders while held (a new candle from the tail): still held, framed once with the window', async () => {
    let land
    T.older = new Promise((r) => { land = () => r(olderRows()) })
    await mount()
    const { getBarStore } = await import('../data/barStore')
    const { registry } = getBarStore()
    const key = 'SYN_5'
    const w = watch()
    await press()
    await wait(100)
    const last = held().at(-1).t
    const was = realCandles().at(-1)?.time
    await act(async () => { registry.dispatch(key, { type: 'rest-delta', key, gen: registry.getSnapshot(key).gen, payload: { ticker: 'SYN', tf: '5', bars: [{ t: last + 300, o: 50, h: 50.3, l: 49.9, c: 50.2, v: 120 }], since: last } }) })
    // (the chart draws times on the New York wall clock: the new candle is the one newer than the last drawn)
    expect(await until(() => realCandles().at(-1)?.time === was + 300, 1500), 'NON-VACUITY: the new candle is drawn').not.toBeNull()
    await wait(100)
    expect(w.seen.filter(isRange), 'framed on a re-render before the window it frames was drawn').toEqual([])
    await act(async () => { land() })
    expect(await until(() => isRange(frame()), 2000), 'not framed once the window was drawn').not.toBeNull()
    await wait(300)
    w.stop()
    const framed = w.seen.filter(isRange)
    expect(framed.length).toBe(1)
    expect(framed[0].from).toBeGreaterThanOrEqual(-1)
  }, 30_000)
  it('W2 the store already holds older rows the chart has not drawn: held until they are drawn, nothing asked', async () => {
    await mount()
    const { getBarStore } = await import('../data/barStore')
    const { registry } = getBarStore()
    const key = 'SYN_5'
    expect(registry.peek(key)?.bars?.length, 'NON-VACUITY: the chart reads this key').toBe(held().length)
    const w = watch()
    // the window lands in the store and the member presses in the same task: the chart has not drawn it yet
    act(() => {
      registry.dispatch(key, { type: 'scroll-back', key, gen: registry.getSnapshot(key).gen, payload: { ticker: 'SYN', tf: '5', bars: olderRows() }, server: true })
      expect(realCandles().length, 'NON-VACUITY: not drawn yet at the press').toBe(held().length)
      fireEvent.click(screen.getByText('3M'))
      expect(isRange(frame()), 'framed in the click on the rows drawn, the store\'s rows not yet drawn').toBe(false)
    })
    expect(await until(() => isRange(frame()), 2000), 'not framed once they were drawn').not.toBeNull()
    await wait(300)
    w.stop()
    const framed = w.seen.filter(isRange)
    expect(framed.length).toBe(1)
    expect(framed[0].from, 'a blank left edge').toBeGreaterThanOrEqual(-1)
    expect(T.olderAsks, 'asked a window the store already held').toBe(0)
  }, 30_000)
  it('W3 the window never comes: framed on the rows drawn after the bounded hold, never stuck', async () => {
    await mount()   // (T.older null: the older read never answers)
    await press()
    await wait(RANGE_READ_WAIT_MS - 300)
    expect(isRange(frame()), 'NON-VACUITY: held').toBe(false)
    expect(await until(() => isRange(frame()), 1500), 'the hold never ended').not.toBeNull()
    expect(frame().from, 'NON-VACUITY: the honest blank of the rows drawn').toBeLessThan(-1000)
  }, 30_000)
  it('W6 the asked window answers that there is nothing older: framed at once on the rows drawn, not at the hold\'s end', async () => {
    T.older = Promise.resolve([])
    await mount()
    await press()
    expect(await until(() => isRange(frame()), RANGE_WINDOW_HOLD_MS - 500), 'waited out the hold for rows that do not exist').not.toBeNull()
    expect(T.olderAsks, 'NON-VACUITY: the window was asked').toBe(1)
    expect(frame().from, 'NON-VACUITY: the honest blank of a history with nothing older').toBeLessThan(-1000)
  }, 30_000)
  it('W4 (control, green without the hold too) a frame the drawn rows already fill: framed in the click, nothing asked', async () => {
    await mount()
    const { getBarStore } = await import('../data/barStore')
    const { registry } = getBarStore()
    const key = 'SYN_5'
    await act(async () => { registry.dispatch(key, { type: 'scroll-back', key, gen: registry.getSnapshot(key).gen, payload: { ticker: 'SYN', tf: '5', bars: olderRows() }, server: true }) })
    expect(registry.peek(key).bars.length, 'NON-VACUITY: the older rows are held').toBeGreaterThan(held().length + 4000)
    await wait(600)   // (drawn: the chart's rows take them; the render window hands the library the ones a view needs)
    act(() => { fireEvent.click(screen.getByText('3M')) })
    expect(isRange(frame()), 'a covered frame waited').toBe(true)
    expect(frame().from).toBeGreaterThanOrEqual(-1)
    await wait(200)
    expect(T.olderAsks, 'a covered frame asked a window').toBe(0)
  }, 30_000)
  // ⛔ (2026-12-27, review of #6607: X1/X2 are the reviewer's) A REGULAR-HOURS VIEW OF A KEY THAT ALSO HOLDS PRE- AND POST-MARKET
  // ROWS (data/barStore/prefetch `_viewRows`: 5m / 15m / the 1h 'session' grid, ~41% drawn): the store is counted as the view
  // draws it (chartDerived.viewRowsOf), so the rows it never draws are never waited for. On the raw count every such press
  // waited the whole hold (1195-1202 ms measured).
  it('X1 (review) the key holds extended rows, the window answers "nothing older": framed at once, not at the hold\'s end', async () => {
    T.eth = true
    T.older = Promise.resolve([])
    await mount()
    const { getBarStore } = await import('../data/barStore')
    expect(getBarStore().registry.peek('SYN_5')?.bars?.length, 'NON-VACUITY: the key holds rows the view does not draw').toBeGreaterThan(realCandles().length * 2)
    await press()
    const ms = await until(() => isRange(frame()), 3000)
    expect(ms, 'waited out the hold for rows that will never be drawn').not.toBeNull()
    expect(ms).toBeLessThan(RANGE_WINDOW_HOLD_MS - 500)
    expect(T.olderAsks, 'NON-VACUITY: the window was asked (the rows drawn do not fill the frame)').toBe(1)
  }, 30_000)
  it('X2 (review) the key holds extended rows, the window never answers: the same as W3 on a regular-hours key (the bound)', async () => {
    T.eth = true
    await mount()
    await press()
    await wait(RANGE_READ_WAIT_MS - 300)
    expect(isRange(frame()), 'NON-VACUITY: held for the window asked, as W3').toBe(false)
    expect(await until(() => isRange(frame()), 1500), 'the hold never ended').not.toBeNull()
    expect(T.olderAsks).toBe(1)
  }, 30_000)
  it('X3 the key holds extended rows and a window short of the frame lands: framed once, as soon as it is drawn (never the hold\'s end)', async () => {
    T.eth = true
    let land
    // (four weeks: short of the 3M frame, so only "everything the store holds is drawn" can end the hold before its bound)
    T.older = new Promise((r) => { land = () => r(days(10, 5, 11, 5).flatMap(([m, d]) => ethSession(m, d))) })
    await mount()
    const w = watch()
    await press()
    await wait(150)
    expect(w.seen.filter(isRange), 'framed before the window it frames was drawn').toEqual([])
    const t0 = Date.now()
    await act(async () => { land() })
    const ms = await until(() => isRange(frame()), 2000)
    expect(ms, 'not framed once the window was drawn').not.toBeNull()
    expect(Date.now() - t0 + 150, 'waited out the hold although the window was drawn').toBeLessThan(RANGE_WINDOW_HOLD_MS - 300)
    await wait(300)
    w.stop()
    const framed = w.seen.filter(isRange)
    expect(realCandles().length, 'NON-VACUITY: the window is drawn').toBeGreaterThan(held().length / 2 + 1500)
    expect(framed.length, 'the press drew more than one frame').toBe(1)
    expect(framed[0].from, 'NON-VACUITY: short of the frame (the honest blank of the history held)').toBeLessThan(-1000)
  }, 30_000)
  // (2026-12-27, review of #6607) a member who moves the view during the hold keeps what they did
  it('W7 a wheel during the hold drops it: never framed over the member later', async () => {
    T.older = new Promise(() => {})
    await mount()
    await press()
    await wait(100)
    const plot = document.querySelector('[data-guide="chart.plot"]')
    expect(plot, 'NON-VACUITY: the plot').not.toBeNull()
    act(() => { fireEvent.wheel(plot, { deltaY: 100 }) })
    await wait(RANGE_READ_WAIT_MS + 400)
    expect(isRange(frame()), 'the held press framed over the member\'s own move').toBe(false)
  }, 30_000)
  it('W9 a drag past 8 px during the hold drops it: never framed over the member later', async () => {
    T.older = new Promise(() => {})
    await mount()
    await press()
    await wait(100)
    const plot = document.querySelector('[data-guide="chart.plot"]')
    expect(plot, 'NON-VACUITY: the plot').not.toBeNull()
    act(() => { fireEvent.pointerDown(plot, { clientX: 100, clientY: 100 }); fireEvent.pointerMove(plot, { clientX: 120, clientY: 100 }); fireEvent.pointerUp(plot) })
    await wait(RANGE_READ_WAIT_MS + 400)
    expect(isRange(frame()), 'the held press framed over the member\'s own drag').toBe(false)
  }, 30_000)
  it('W8 (control for W7) a plain click during the hold (under 8 px) does not drop it', async () => {
    T.older = new Promise(() => {})
    await mount()
    await press()
    await wait(100)
    const plot = document.querySelector('[data-guide="chart.plot"]')
    act(() => { fireEvent.pointerDown(plot, { clientX: 100, clientY: 100 }); fireEvent.pointerMove(plot, { clientX: 103, clientY: 101 }); fireEvent.pointerUp(plot) })
    expect(await until(() => isRange(frame()), RANGE_READ_WAIT_MS + 1000), 'a click dropped the press').not.toBeNull()
  }, 30_000)
})
