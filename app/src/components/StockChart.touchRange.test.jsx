/* (Lane C, top-tier audit #6 / #7) The phone chart's touch scrub and range tabs on the REAL StockChart.
 *
 *   RANGE ON A SWITCH: a range tab that changes the interval (1D from a daily chart) frames the range's window on the
 *     switch itself (`rangeFrameRef`), the one frame the settling guard holds, never the outgoing zoom width first.
 *   RANGE IN PLACE: a range on the interval drawn reframes the loaded rows at once (date-nav `frameRange`) and keeps
 *     the frame as the view lock, so the next symbol opens on the same range.
 *   HOLD: with `touchScrub` a still finger does not open the chart menu (the hold scrubs); without it, it does.
 *
 * The lightweight-charts stand-in, the clock and the served rows are StockChart.tfFlipLockedParity.test.jsx's.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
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

// Wed 2026-11-11 12:47:20 ET (EST = UTC-5) — mid-session, mid-bucket on every tf.
const NOW_ISO = '2026-11-11T17:47:20Z'
const clock = pinWallClock(NOW_ISO)
afterAll(() => clock.restore())

const { default: StockChart } = await import('./StockChart')
const { rangeBarCount } = await import('./chart/rangeTabs')
const { memClear } = await import('../utils/barsMemCache')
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
const rowsOf = (tf) => (served[tf] || (tf === 'D' ? days() : tf === 'W' ? weeks() : agg(truth1m(), tf)))
let latency = 30   // (R1) the network's answer time: slow enough that the switch's settling commit lands after the axis layout
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const ok = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    if (/\/api\/bars-history\//.test(u)) return Promise.resolve(ok({ ticker: 'SYN', tf: 'D', sealed: true, bars: days() }))
    if (!u.includes('/api/bars/')) return new Promise((res) => setTimeout(() => res(ok({})), latency))   // (R1) metadata lands late too
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    const since = (u.match(/[?&]since=(\d+)/) || [])[1]
    // (R6) BBB: a shorter history (18 fewer rows), so a switch to it does not settle on its first pass
    const all = m[1] === 'BBB' ? rowsOf(m[2]).slice(18) : rowsOf(m[2])
    const body = since && typeof all[0]?.t === 'number' ? { ticker: 'SYN', tf: m[2], delta: true, bars: all.filter(b => (m[1] === 'BBB' ? b.t >= Number(since) - 300 : b.t > Number(since))) } : { ticker: 'SYN', tf: m[2], bars: all }
    return new Promise((res) => setTimeout(() => res(ok(body)), latency))
  }))
}


const KEY = 'uct.charts.viewLock.lane-c'
beforeEach(() => {
  clock.retarget(NOW_ISO)
  cleanup(); memClear()
  T.push = null; T.onBar = null
  T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6
  T.baseW = 600; T.axisOf = null; T.lag = false; T.ts.W = 600
  served = {}
  latency = 30
  priorDays = 0
  localStorage.clear()
  try { localStorage.setItem('barspack.version', '2026-11-10') } catch { /* */ }
})

async function mount(tf, props = {}) {
  serve()
  let api = null
  const el = (t, p = {}) => <StockChart sym="SYN" tf={t} backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} carryDragPlacement keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} {...props} {...p} />
  const view = render(el(tf))
  await wait(500)
  return { view, el, api: () => api }
}
/** Bars on screen, counted from the newest: the frame's left edge in bars back from the newest row, plus one. */
const shownBars = (api) => { const f = api.getDateMeta().frame; return f.fromRight + 1 }

describe('range tabs on the real chart', () => {
  it('RANGE ON A SWITCH · 1D from the daily chart frames the latest session on the 5m switch', async () => {
    const rangeFrameRef = { current: null }
    const c = await mount('D', { rangeFrameRef })
    rangeFrameRef.current = { key: '1D', tf: '5', at: performance.now() }
    c.view.rerender(c.el('5', { rangeFrameRef }))
    await wait(800)
    const want = rangeBarCount('1D', rowsOf('5'))
    expect(want, 'the fixture has a session in progress').toBeGreaterThan(10)
    expect(Math.round(shownBars(c.api()))).toBe(want)
    expect(rangeFrameRef.current, 'the request is spent by the switch it asked for').toBeNull()
    // and kept as the lock, tagged with the new interval, so the next symbol opens on the same range
    expect(c.api().getDateMeta().frame.lock).toMatchObject({ tf: '5', hLocked: true })
  }, 20000)

  it('CONTROL · the same switch with no range keeps the outgoing zoom width (the plain timeframe switch)', async () => {
    const c = await mount('D')
    const before = c.api().getDateMeta().frame
    c.view.rerender(c.el('5'))
    await wait(800)
    const want = rangeBarCount('1D', rowsOf('5'))
    expect(Math.round(shownBars(c.api()))).not.toBe(want)
    expect(Math.round(c.api().getDateMeta().frame.fromRight - c.api().getDateMeta().frame.toRight))
      .toBe(Math.round(before.fromRight - before.toRight))
  }, 20000)

  it('a stale request (asked long ago, or for another interval) is not applied', async () => {
    const rangeFrameRef = { current: null }
    const c = await mount('D', { rangeFrameRef })
    rangeFrameRef.current = { key: '1D', tf: '5', at: performance.now() - 60000 }
    c.view.rerender(c.el('5', { rangeFrameRef }))
    await wait(800)
    expect(Math.round(shownBars(c.api()))).not.toBe(rangeBarCount('1D', rowsOf('5')))
    expect(rangeFrameRef.current).toBeNull()
  }, 20000)

  it('RANGE IN PLACE · 3M on the daily chart reframes the loaded rows at once and keeps it as the lock', async () => {
    const c = await mount('D')
    let ok
    act(() => { ok = c.api().frameRange('3M') })
    expect(ok).toBe(true)
    expect(Math.round(shownBars(c.api()))).toBe(rangeBarCount('3M', rowsOf('D')))
    const stored = JSON.parse(localStorage.getItem(KEY))
    expect(stored).toMatchObject({ tf: 'D', hLocked: true })
    act(() => { ok = c.api().frameRange('1Y') })
    expect(Math.round(shownBars(c.api()))).toBe(rangeBarCount('1Y', rowsOf('D')))
  }, 20000)

  it('frameRange refuses a range drawn on another interval (the shell switches the interval instead)', async () => {
    const c = await mount('D')
    const before = c.api().getDateMeta().frame
    let ok
    act(() => { ok = c.api().frameRange('1D') })
    expect(ok).toBe(false)
    expect(c.api().getDateMeta().frame.fromRight).toBe(before.fromRight)
  }, 20000)
})

describe('the hold on a touch chart', () => {
  const holdOnPlot = async (container) => {
    const plot = container.querySelector('[data-guide="chart.plot"]')
    expect(plot, 'the plot element').toBeTruthy()
    const ev = new Event('pointerdown', { bubbles: true, cancelable: true })
    Object.assign(ev, { pointerType: 'touch', pointerId: 7, clientX: 120, clientY: 90, button: 0 })
    act(() => { plot.dispatchEvent(ev) })
    await wait(700)
  }
  it('touchScrub: a still finger does not open the chart menu (the hold scrubs; the menu is the ⋯ door)', async () => {
    const opened = vi.fn()
    window.addEventListener('uct:chart-contextmenu', opened)
    try {
      const c = await mount('D', { touchScrub: true })
      await holdOnPlot(c.view.container)
      expect(opened).not.toHaveBeenCalled()
    } finally { window.removeEventListener('uct:chart-contextmenu', opened) }
  }, 20000)
  it('CONTROL · without touchScrub the same hold opens the menu', async () => {
    const opened = vi.fn()
    window.addEventListener('uct:chart-contextmenu', opened)
    try {
      const c = await mount('D')
      await holdOnPlot(c.view.container)
      expect(opened).toHaveBeenCalledTimes(1)
    } finally { window.removeEventListener('uct:chart-contextmenu', opened) }
  }, 20000)
  it('touchScrub: Android\'s own held-touch contextmenu is swallowed too; a mouse right-click still opens the menu', async () => {
    const opened = vi.fn()
    window.addEventListener('uct:chart-contextmenu', opened)
    try {
      const c = await mount('D', { touchScrub: true })
      const plot = c.view.container.querySelector('[data-guide="chart.plot"]')
      const down = (pointerType) => { const e = new Event('pointerdown', { bubbles: true, cancelable: true }); Object.assign(e, { pointerType, pointerId: 3, clientX: 120, clientY: 90, button: pointerType === 'mouse' ? 2 : 0 }); plot.dispatchEvent(e) }
      act(() => { down('touch'); fireEvent.contextMenu(plot, { clientX: 120, clientY: 90 }) })
      expect(opened).not.toHaveBeenCalled()
      act(() => { down('mouse'); fireEvent.contextMenu(plot, { clientX: 120, clientY: 90 }) })
      expect(opened).toHaveBeenCalledTimes(1)
    } finally { window.removeEventListener('uct:chart-contextmenu', opened) }
  }, 20000)
})
