// ⭐ (2026-11-29, after #3348) A TIMEFRAME SWITCH'S FIRST PAINT IS ALREADY ITS SETTLED FRAME, on the real component.
//
// The pre-existing post-paint shift: the switch's pass pins on the plot width the chart has then, the new rows bring
// another price-axis width (other labels), the library lays it out in its next paint keeping the bar spacing and the
// right edge, and the settling guard re-pins on the new width at the next commit: the frame moved after it was painted,
// about w x (1 - new / old) bars across (#3348's residual). StockChart now settles on the axis it is about to have,
// inside the library's layout (settleOnAxisLaidOut).
// RAIL: every frame painted on the new axis (the stand-in's plot at the pressed timeframe's width) is the settled frame
// (the pin of the outgoing width with the new axis's margin) to 1.5e-3, from the first one to the end state, with the
// settling commit forced as #3348's R1 forces it; both directions; locks tagged, untagged and wide.
// The stand-in is #3348's (StockChart.tfFlipLockedParity.test.jsx), with the library's size-change order.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
// (R1/R2) the plot's width is the widget's (`baseW`) less the price axis (`axisOf(points)`: a test's labels per
// timeframe); with `lag` the axis is laid out a frame AFTER the data changes, as the library lays out in its paint, so a
// pass right after setData still reads the old width. A range wider than the plot holds at `minBarSpacing` is clamped
// with its right edge kept, as the library clamps it.
const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, baseW: 600, axisOf: null, lag: false, sizeSubs: new Set(), layoutWrites: 0, relayoutNow: null }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const ts = {
    points: [], base: null, rightOffset: 0, barSpacing: 6, opts: { shiftVisibleRangeOnNewBar: true },
    subs: new Set(), W: 600,
  }
  T.ts = ts
  // as lightweight-charts 5.2 lays out (re-review of #3367, its dist read): the time scale's size change fires BEFORE the
  // model takes the new width (ChartWidget._adjustSizeImpl -> TimeAxisWidget.setSizes, then model.setWidth, bar spacing
  // and right offset kept); a range set inside that event is only QUEUED (a light mask) and applied AFTER setWidth: in the
  // same frame when the axis GREW (the plot narrowed: path B), in the NEXT frame otherwise (path A)
  let inLayout = false
  const queued = []
  const applyRange = ({ from, to }) => {
    if (ts.base == null) return
    ts.barSpacing = Math.max(ts.opts.minBarSpacing > 0 ? ts.opts.minBarSpacing : 0.5, ts.W / (to - from + 1))
    ts.rightOffset = to - ts.base
  }
  const layout = () => {
    const w = T.baseW - (T.axisOf ? T.axisOf(ts.points.length) : 0)
    if (w === ts.W) return
    inLayout = true
    for (const h of [...T.sizeSubs]) { try { h(w, 40) } catch { /* a handler's error is its own */ } }
    inLayout = false
    const grew = w < ts.W
    ts.W = w
    if (queued.length) {
      const q = queued.splice(0)
      if (grew) for (const r of q) applyRange(r)   // path B: this frame, after setWidth
      else setTimeout(() => { for (const r of q) applyRange(r) }, 16)   // path A: the next frame
    }
  }
  T.relayoutNow = layout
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
    setVisibleLogicalRange: (r) => {
      if (inLayout) { queued.push({ from: r.from, to: r.to }); T.layoutWrites += 1; return }
      applyRange(r)
    },
    getVisibleLogicalRange: () => range(),
    getVisibleRange: () => null, setVisibleRange: () => {}, fitContent: () => {},
    scrollToPosition: (p) => { ts.rightOffset = p }, scrollPosition: () => ts.rightOffset,
    timeToIndex: (t) => { const i = ts.points.indexOf(t); return i < 0 ? null : i },
    subscribeSizeChange: (h) => { T.sizeSubs.add(h) }, unsubscribeSizeChange: (h) => { T.sizeSubs.delete(h) },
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
    const all = rowsOf(m[2])
    const body = since && typeof all[0]?.t === 'number' ? { ticker: 'SYN', tf: m[2], delta: true, bars: all.filter(b => b.t > Number(since)) } : { ticker: 'SYN', tf: m[2], bars: all }
    return new Promise((res) => setTimeout(() => res(ok(body)), latency))
  }))
}

const KEY = 'uct.charts.viewLock.settled-first-paint'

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
  // the developing-slot reserve ON (it is a bucketed gate; R3 needs it, and every case is decided under one setting)
  try { localStorage.setItem('uct.intradayLoadAnchor.enabled', '1') } catch { /* */ }
})

async function mount(tf, lock) {
  if (lock) localStorage.setItem(KEY, JSON.stringify(lock)); else localStorage.removeItem(KEY)
  serve()
  let api = null
  const el = (t) => <StockChart sym="SYN" tf={t} backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} onDateNavApi={(a) => { if (a) api = a }} />
  const view = render(el(tf))
  await wait(500)
  return { view, el, api: () => api }
}

/** NORMAL: tf A under lock L, the member presses B. Returns the front's meta at A (what the press reads) and the result. */

describe('the first paint on the new axis is the settled frame: no post-paint move', () => {
  const gap = (pw) => Math.min(0.16, Math.max(0.05, 34 / pw))
  for (const [A, B] of [['1', '5'], ['5', '1']]) {
    for (const L of [
      { anchorFrac: 0.9, width: 60, tf: A, top: null, bottom: null },
      { anchorFrac: 0.95, width: 40, tf: null, top: null, bottom: null },
      { anchorFrac: 0.97, width: 250, tf: A, top: null, bottom: null },
      null,   // no lock at all: the plain pin
    ]) {
      it(`${A} -> ${B}, ${L ? `the lock ${L.tf == null ? 'untagged' : 'tagged ' + L.tf} ${L.width} bars` : 'no lock'}`, async () => {
        T.lag = true
        T.axisOf = (n) => (n > 300 ? 56 : 62)   // the 1m chart's rows, the 5m chart's
        const pf = 600 - (A === '1' ? 56 : 62), ps = 600 - (B === '1' ? 56 : 62)
        latency = 250
        // every frame on the NEW axis, from the moment the library lays it out (a frame on the old one with the new rows is
        // the pass before the layout: the library paints after laying out, never between)
        const seen = []
        const c = await mount(A, L)
        const front = c.api().getDateMeta()
        expect(front.plotWidthPx).toBe(pf)
        const w = front.frame.fromRight - front.frame.toRight
        memPut('SYN', B, agg(truth1m(NOW - 10), B), { savedAt: (NOW - 10) * 1000 })
        const id = setInterval(() => {
          try {
            const m = c.api().getDateMeta()
            if (m && m.frame && m.plotWidthPx === ps) seen.push({ t: performance.now(), toRight: m.frame.toRight, span: m.frame.fromRight - m.frame.toRight })
          } catch { /* mid-load */ }
        }, 1)
        c.view.rerender(c.el(B))
        await wait(1800)
        clearInterval(id)
        const end = c.api().getDateMeta()
        expect(seen.length, 'frames painted on the new axis').toBeGreaterThan(0)
        const want = { toRight: -(w * gap(ps)), span: w }
        // path B (the axis grew: 1 -> 5 here) applies the range in the frame that lays the axis out: every frame is the
        // settled one. Path A (it shrank: 5 -> 1) applies it in the NEXT frame: the library's own spacing-kept resize is
        // painted for ONE frame (< 20 ms here) first, then the settled frame, and nothing moves after that.
        const pathB = ps < pf
        const t1 = seen[0].t
        const off = seen.filter((f) => (pathB || f.t - t1 >= 20) && (Math.abs(f.toRight - want.toRight) > 0.0015 || Math.abs(f.span - want.span) > 0.0015))
        expect(off.slice(0, 3), 'a frame on the new axis that is not the settled one (a post-paint move)').toEqual([])
        if (pathB) expect(Math.abs(seen[0].span - want.span), 'path B: the first frame on the new axis is settled').toBeLessThanOrEqual(0.0015)
        expect(Math.abs(end.frame.toRight - want.toRight), 'the end state (right)').toBeLessThanOrEqual(0.0015)
        expect(Math.abs((end.frame.fromRight - end.frame.toRight) - want.span), 'the end state (span)').toBeLessThanOrEqual(0.0015)
        if (L) expect(end.frame.lock, 'the lock kept').toEqual(front.frame.lock)
        cleanup()
      }, 20000)
    }
  }
  it('CONTROL: alike axes, nothing to settle: the plain pin, painted once', async () => {
    T.lag = true
    T.axisOf = () => 60
    const c = await mount('1', null)
    const w = c.api().getDateMeta().frame
    c.view.rerender(c.el('5'))
    await wait(800)
    const m = c.api().getDateMeta()
    expect(Math.abs((m.frame.fromRight - m.frame.toRight) - (w.fromRight - w.toRight))).toBeLessThanOrEqual(0.0015)
    cleanup()
  }, 20000)
})

describe('the axis settle is bounded: the switch\'s first draw only, never over a member\'s zoom', () => {
  it('(a) a resize long after the switch (its guard still armed on a quiet chart) is not re-pinned', async () => {
    T.lag = true
    T.axisOf = (n) => (n > 300 ? 56 : 62)
    latency = 250
    const c = await mount('5', null)
    c.view.rerender(c.el('1'))   // no cache: one commit, and on this quiet chart the guard stays armed
    await wait(1200)
    const before = T.layoutWrites
    T.axisOf = (n) => (n > 300 ? 50 : 62)   // the labels grow later (a new high): a resize, no switch's
    act(() => { T.relayoutNow() })
    expect(T.layoutWrites - before, 'a settle written outside the switch\'s first draw').toBe(0)
    cleanup()
  }, 20000)
  for (const how of ['UCT Agent zoom', 'the + / - keys']) {
    it(`(b) ${how} right after the switch, before the axis is laid out: the settle does not undo it`, async () => {
      T.lag = true
      T.axisOf = (n) => (n > 300 ? 56 : 62)
      latency = 250
      const c = await mount('1', null)
      memPut('SYN', '5', agg(truth1m(NOW - 10), '5'), { savedAt: (NOW - 10) * 1000 })
      c.view.rerender(c.el('5'))   // the pass pinned on the old axis; the layout comes 16 ms later
      const before = T.layoutWrites
      if (how === 'UCT Agent zoom') act(() => { c.api().zoom({ out: true, steps: 2 }) })
      else {
        const target = document.querySelector('[tabindex]') || document.body
        act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true })) })
      }
      await wait(60)
      expect(T.layoutWrites - before, 'the settle wrote over the member\'s zoom').toBe(0)
      cleanup()
    }, 20000)
  }
})
