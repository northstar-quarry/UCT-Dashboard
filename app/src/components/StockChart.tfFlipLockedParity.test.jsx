// ⭐ (T1, 2026-11-29) THE LOCKED TIMEFRAME FLIP SHOWS EXACTLY WHAT THE NORMAL SWITCH DRAWS — on the REAL component.
//
// Speed-rig 46325068155 (zo-m1, the zoomed-out board): 92 of 120 timeframe presses refused 'view-lock', because the
// front held a view lock and the double buffer never prepared a hidden chart under one. chart/doubleBuffer.js now does
// (tfMirrorFrameFor / tfViewParity). This rail proves the frame it prepares IS today's normal switch:
//   NORMAL: StockChart at tf A holding view lock L (restored from the pane's key), re-rendered at tf B: its visible range,
//     its lock, every series' data.
//   FLIP:   StockChart mounted at tf B (the hidden chart; it reads the same key), prepared with
//     tfMirrorFrameFor(front at A, itself), as useDoubleBuffer's mirror does: tfViewParity must say 'ok', and its range,
//     lock and series data must equal NORMAL's.
// Both directions (A->B, B->A) and several lock states (the lock tagged A, tagged B, untagged, zoomed out, panned into
// history). The lightweight-charts stand-in is tfSwitchPinned's (its time scale follows the library's rightOffset rules).
// All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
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
    if (/\/api\/bars-history\//.test(u)) return Promise.resolve(ok({ ticker: 'SYN', tf: deepWhole ? deepTf : 'D', sealed: true, bars: deepWhole ? rowsOf(deepTf) : days() }))
    if (!u.includes('/api/bars/')) return new Promise((res) => setTimeout(() => res(ok({})), latency))   // (R1) metadata lands late too
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    const since = (u.match(/[?&]since=(\d+)/) || [])[1]
    // (R6) BBB: a shorter history (18 fewer rows), so a switch to it does not settle on its first pass
    const all = m[1] === 'BBB' ? rowsOf(m[2]).slice(18) : rowsOf(m[2])
    const body = since && typeof all[0]?.t === 'number' ? { ticker: 'SYN', tf: m[2], delta: true, bars: all.filter(b => (m[1] === 'BBB' ? b.t >= Number(since) - 300 : b.t > Number(since))) } : { ticker: 'SYN', tf: m[2], bars: all }
    return new Promise((res) => setTimeout(() => res(ok(body)), latency))
  }))
}

const { tfMirrorFrameFor, tfViewParity, tfAtPin, mirrorFrameFor } = await import('./chart/doubleBuffer')

const KEY = 'uct.charts.viewLock.t1-rail'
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
  served = {}
  deepWhole = false
  latency = 30
  priorDays = 0
  caseSettings = null
  localStorage.clear()
  try { localStorage.setItem('barspack.version', '2026-11-10') } catch { /* */ }
  // the developing-slot reserve ON (it is a bucketed gate; R3 needs it, and every case is decided under one setting)
  try { localStorage.setItem('uct.intradayLoadAnchor.enabled', '1') } catch { /* */ }
})

// (R7) the member's chart settings for THIS case (Chart Settings > Right margin), or null: one stable object per case
let caseSettings = null
async function mount(tf, lock) {
  if (lock) localStorage.setItem(KEY, JSON.stringify(lock)); else localStorage.removeItem(KEY)
  serve()
  let api = null
  const so = caseSettings
  const el = (t) => <StockChart sym="SYN" tf={t} backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} onDateNavApi={(a) => { if (a) api = a }} settingsOverride={so} onSettingsPersist={so ? () => {} : null} />
  const view = render(el(tf))
  await wait(500)
  return { view, el, api: () => api }
}

/** NORMAL: tf A under lock L, the member presses B. Returns the front's meta at A (what the press reads) and the result. */
async function normalSwitch(A, B, L, { firstSeen = null, behindB = null, behindKey = B } = {}) {
  T.ts.W = T.baseW
  const c = await mount(A, L)
  const frontAtA = c.api().getDateMeta()
  // (R1) the first frame the member SEES at B: the switch's pass on B's rows, the new axis laid out (`firstSeen(meta)`)
  let seen = null
  const id = firstSeen ? setInterval(() => { try { const m = c.api().getDateMeta(); if (!seen && m && m.frame && firstSeen(m)) seen = { view: viewOf(c.api()), data: seriesData() } } catch { /* mid-load */ } }, 1) : null
  if (behindB) memPut('SYN', behindKey, behindB, { savedAt: (NOW - 10) * 1000 })
  c.view.rerender(c.el(B))
  await wait(behindB ? 1800 : 600)
  if (id) clearInterval(id)
  const out = { frontAtA, view: viewOf(c.api()), data: seriesData(), seen }
  cleanup()
  return out
}
/** FLIP: the hidden chart at B, prepared from the front's meta at A as the mirror prepares it. */
async function preparedFlip(B, L, frontAtA, A) {
  T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.W = T.baseW
  const c = await mount(B, L)
  const f = tfMirrorFrameFor(frontAtA, c.api().getDateMeta(), { tf: B, fromTf: A })
  if (f) act(() => { c.api().restoreView(f) })
  await wait(50)
  const parity = tfViewParity(frontAtA, c.api().getDateMeta(), { tf: B, fromTf: A })
  const m = c.api().getDateMeta()
  const out = { prepared: !!f, parity, short: m.frame.fromRight > m.rows - 1 + 0.5, view: viewOf(c.api()), data: seriesData(), reserve: m.pinReserve, meta: m }
  cleanup()
  return out
}

const LOCKS = {
  'tagged with the timeframe left': (A) => ({ anchorFrac: 0.9, width: 60, tf: A, top: null, bottom: null }),
  'tagged with the timeframe pressed': (_A, B) => ({ anchorFrac: 0.8, width: 50, tf: B, top: null, bottom: null }),
  'untagged (legacy)': () => ({ anchorFrac: 0.95, width: 40, tf: null, top: null, bottom: null }),
  'zoomed out (wider than the rows)': (A) => ({ anchorFrac: 0.97, width: 900, tf: A, top: null, bottom: null }),
  'panned into history (newest off the right)': (A) => ({ anchorFrac: 1.4, width: 70, tf: A, top: null, bottom: null }),
}

let flippable = 0   // cases whose prepared hidden chart passed as 'ok' (the rail is not vacuous: most must)
describe('T1 the locked timeframe flip equals the normal switch (real StockChart)', () => {
  for (const [A, B] of [['1', '5'], ['5', '1'], ['5', '15'], ['15', '5']]) {
    for (const [name, mk] of Object.entries(LOCKS)) {
      it(`${A} -> ${B}, the lock ${name}`, async () => {
        const L = mk(A, B)
        const normal = await normalSwitch(A, B, L)
        expect(normal.frontAtA.frame.locked, 'the front holds the lock at A').toBe(true)
        expect(normal.view.lock, 'the normal switch keeps the lock it held').toEqual(normal.frontAtA.frame.lock)
        const flip = await preparedFlip(B, L, normal.frontAtA, A)
        // a frame reaching past the hidden chart's rows is refused for a timeframe press (useDoubleBuffer.tfFlip T5e): the
        // press then takes the normal switch; the prepared frame must still be the switch's
        expect(flip.parity, 'the prepared hidden chart passes the flip view check').toBe(flip.short ? 'view-short' : 'ok')
        expect({ fromRight: flip.view.fromRight, toRight: flip.view.toRight }, 'the visible range').toEqual({ fromRight: normal.view.fromRight, toRight: normal.view.toRight })
        expect({ locked: flip.view.locked, lock: flip.view.lock }, 'the locks').toEqual({ locked: normal.view.locked, lock: normal.view.lock })
        expect(flip.data, 'every series\' values').toEqual(normal.data)
        if (flip.parity === 'ok') flippable += 1
      }, 20000)
    }
  }
  it('CONTROL: most cases flip (a rail where every case refused would prove nothing)', () => {
    expect(flippable).toBeGreaterThanOrEqual(10)
  })
})

// ─── (review of #3348) THE AXIS, THE CLAMP, THE RESERVE, THE PRESS BACK ──────────────────────────────────────────
const caseOf = async (A, B, L) => {
  const normal = await normalSwitch(A, B, L)
  const flip = await preparedFlip(B, L, normal.frontAtA, A)
  return { normal, flip }
}
const expectEqual = ({ normal, flip }) => {
  expect(flip.parity, 'the prepared hidden chart passes the flip view check').toBe(flip.short ? 'view-short' : 'ok')
  expect({ fromRight: flip.view.fromRight, toRight: flip.view.toRight }, 'the visible range').toEqual({ fromRight: normal.view.fromRight, toRight: normal.view.toRight })
  expect({ locked: flip.view.locked, lock: flip.view.lock }, 'the locks').toEqual({ locked: normal.view.locked, lock: normal.view.lock })
  expect(flip.data, 'every series\' values').toEqual(normal.data)
}

describe('R1 the price axis is another width at each timeframe (56 vs 62 px), laid out a frame after the data', () => {
  // ⛔ (re-review of #3348) THE END STATE. The switch's first pass pins on the FRONT's plot width (the new axis is laid
  // out after it); its settling guard then re-pins on its next updateChart commit with the NEW width (settlingFrameOf),
  // and that commit always comes (a network phase, a tick, a metadata answer). Here it is FORCED: the pressed timeframe
  // paints a current cache first (its forming bar partial) and the network answer lands 250 ms later. A flipped pane never re-pins, so it must sit
  // at the SETTLED frame. (The switch's own first-paint-then-settle move, about w x (1 - ps / pf) bars, is a pre-existing
  // post-paint shift of the normal path, not copied by the flip.)
  const gap = (pw) => Math.min(0.16, Math.max(0.05, 34 / pw))
  for (const [A, B] of [['1', '5'], ['5', '1']]) {
    for (const L of [
      { anchorFrac: 0.9, width: 60, tf: A, top: null, bottom: null },
      { anchorFrac: 0.95, width: 40, tf: null, top: null, bottom: null },
      { anchorFrac: 0.97, width: 250, tf: A, top: null, bottom: null },   // a wide lock: the move is w x (1 - ps / pf)
    ]) {
      it(`${A} -> ${B}, the lock ${L.tf == null ? 'untagged' : 'tagged ' + L.tf} ${L.width} bars`, async () => {
        T.lag = true
        T.axisOf = (n) => (n > 300 ? 56 : 62)   // the 1m chart's 588 rows (and its behind cache's), the 5m chart's 118
        const pf = 600 - (A === '1' ? 56 : 62), ps = 600 - (B === '1' ? 56 : 62)
        latency = 250
        // a CURRENT cache of B written 10 s ago, in the forming minute (its forming bar partial): the switch paints it at once, the answer re-commits
        const normal = await normalSwitch(A, B, L, { behindB: agg(truth1m(NOW - 10), B) })
        expect(normal.frontAtA.plotWidthPx, 'the front measured its own axis').toBe(pf)
        const w = normal.frontAtA.frame.fromRight - normal.frontAtA.frame.toRight
        // the normal switch SETTLED: re-pinned on the new width (not left at its first pass's pin on the front's)
        expect(Math.abs(normal.view.toRight - -(w * gap(ps))), 'the switch settled on the new axis').toBeLessThanOrEqual(0.0015)
        // ...away from its first pass's frame (the front's margin, the bars across scaled by the layout): the forced commit ran
        const span = normal.view.fromRight - normal.view.toRight
        expect(Math.abs(span - ((w + 1) * (ps / pf) - 1)), 'the forced settling commit moved it').toBeGreaterThan(0.3)
        expect(Math.abs(span - w), 'the settled span is the front width').toBeLessThanOrEqual(0.0015)
        latency = 30
        const flip = await preparedFlip(B, L, normal.frontAtA, A)
        expect(flip.meta.plotWidthPx, 'the hidden chart measured its own axis').toBe(ps)
        expect(flip.parity).toBe(flip.short ? 'view-short' : 'ok')
        expect(Math.abs(flip.view.fromRight - normal.view.fromRight), 'the visible range: the settled frame (left)').toBeLessThanOrEqual(0.0015)
        expect(Math.abs(flip.view.toRight - normal.view.toRight), 'the visible range: the settled frame (right)').toBeLessThanOrEqual(0.0015)
        expect({ locked: flip.view.locked, lock: flip.view.lock }, 'the locks').toEqual({ locked: normal.view.locked, lock: normal.view.lock })
        expect(flip.data, 'every series\' values').toEqual(normal.data)
      }, 20000)
    }
  }
})

describe('R5 custom minute codes (240, 45): refused both ways until the settle INTO one is proved', () => {
  // ⛔ MEASURED (2026-11-29, re-review of #3348): with the R1 forcing (a forming-minute cache of the BASE key, the answers
  // 250 ms late), OUT of a custom code (240 -> 5, 45 -> 15) the normal switch settled and the prepared pane equalled it
  // to 1.5e-3. INTO one (5 -> 240, 15 -> 45) the switch holds until its base answers, commits once (pinned on the front's
  // axis), and no later commit could be forced here (a cache, a late name-and-sector answer, a live print on the base),
  // so its END state was never shown to be the settled frame. Restricted to the native intraday codes (lockedFlipTf).
  for (const [A, B, wide] of [['5', '240', 12], ['240', '5', 12], ['45', '15', 40], ['15', '45', 40]]) {
    for (const L of [{ anchorFrac: 0.9, width: wide, tf: A, top: null, bottom: null }, { anchorFrac: 0.95, width: wide, tf: null, top: null, bottom: null }]) {
      it(`${A} -> ${B}, the lock ${L.tf == null ? 'untagged' : 'tagged ' + L.tf}: never prepared, refused (view-dwm)`, async () => {
        priorDays = PRIOR_DAYS.length
        const front = await mount(A, L)
        const frontAtA = front.api().getDateMeta()
        expect(frontAtA && frontAtA.frame, `the ${A} front framed`).toBeTruthy()
        cleanup()
        T.series.length = 0; T.ts.points = []; T.ts.base = null
        const hidden = await mount(B, L)
        const m = hidden.api().getDateMeta()
        expect(m && m.frame, `the hidden ${B} chart framed`).toBeTruthy()
        expect(tfMirrorFrameFor(frontAtA, m, { tf: B, fromTf: A }), 'prepared').toBe(null)
        expect(tfViewParity(frontAtA, m, { tf: B, fromTf: A })).toBe('view-dwm')
        cleanup()
      }, 20000)
    }
  }
})

describe('R2 a narrow plot: the lock is wider than the axis holds (the library clamps, the right edge kept)', () => {
  for (const [A, B] of [['1', '5'], ['5', '1']]) {
    it(`${A} -> ${B} on a 40 px plot (399 bars at the minimum spacing) under a 500-bar lock`, async () => {
      T.baseW = 40
      const L = { anchorFrac: 0.97, width: 500, tf: A, top: null, bottom: null }
      const c = await caseOf(A, B, L)
      if (A === '1') expect(c.normal.frontAtA.frame.fromRight - c.normal.frontAtA.frame.toRight, 'the front itself is clamped').toBeCloseTo(399, 3)
      expect(c.normal.view.fromRight - c.normal.view.toRight, 'the switch is clamped').toBeLessThanOrEqual(399 + 1e-6)
      expectEqual(c)
    }, 20000)
  }
})

describe('R3 D and W: refused, never prepared (the normal switch draws them)', () => {
  // the rows both paths hold (a flip needs the store's very bars: one set for both)
  const seed = (d, w) => { served = { D: d, W: w }; memPut('SYN', 'D', d, { savedAt: Date.now() }); memPut('SYN', 'W', w, { savedAt: Date.now() }) }
  // ⛔ MEASURED HERE FIRST (then refused): D -> W with a developing-slot reserve, the normal switch pinned while its rows
  // had none and kept that right edge as they gained one (a bar from the pin `pinReserve` gives); with NO reserve it
  // still landed a bar right of the pin (W painted before this week's bar, which then REPLACED the seeded whitespace
  // slot: no index shift). D / W / M frame by the order their rows arrive in: the locked timeframe flip is intraday only.
  // (W -> D is refused by the same rule; this stand-in does not frame a D chart mounted after a W one, so it is ruled in
  // useDoubleBuffer.tfFlip L6, where D / W / M on either side refuses)
  for (const [A, B, d, w, why] of [
    ['D', 'W', () => days(), () => weeks(), 'with a developing-slot reserve'],
    ['D', 'W', () => [...days(), { t: '2026-11-11', o: 50.2, h: 51.1, l: 49.7, c: 50.6, v: 900 }], () => [...weeks(), { t: '2026-11-09', o: 50.4, h: 52.3, l: 48.6, c: 51.2, v: 4000 }], 'with none'],
  ]) {
    it(`${A} -> ${B} ${why}`, async () => {
      seed(d(), w())
      const L = { anchorFrac: 0.9, width: 60, tf: A, top: null, bottom: null }
      const front = await mount(A, L)
      const frontAtA = front.api().getDateMeta()
      expect(frontAtA && frontAtA.frame, `the ${A} front framed`).toBeTruthy()
      cleanup()
      T.series.length = 0; T.ts.points = []; T.ts.base = null
      const hidden = await mount(B, L)
      const m = hidden.api().getDateMeta()
      expect(m && m.frame, `the hidden ${B} chart framed`).toBeTruthy()
      if (why === 'with a developing-slot reserve') expect(m.pinReserve, `${B} reserves a developing slot`).toBeGreaterThan(0)
      else expect(m.pinReserve, `${B} reserves none`).toBe(0)
      expect(tfMirrorFrameFor(frontAtA, m, { tf: B, fromTf: A }), 'prepared').toBe(null)
      expect(tfViewParity(frontAtA, m, { tf: B, fromTf: A })).toBe('view-dwm')
      cleanup()
    }, 20000)
  }
})

describe('R4 a press straight back (A -> B by the flip, then B -> A at once)', () => {
  for (const [A, B] of [['1', '5'], ['5', '1'], ['5', '15']]) {
    it(`${A} -> ${B} -> ${A}`, async () => {
      const L = { anchorFrac: 0.9, width: 60, tf: A, top: null, bottom: null }
      // NORMAL: the same chart A -> B -> A
      const c = await mount(A, L)
      const frontAtA = c.api().getDateMeta()
      c.view.rerender(c.el(B))
      await wait(600)
      c.view.rerender(c.el(A))
      await wait(600)
      const normal = { view: viewOf(c.api()), data: seriesData() }
      cleanup()
      // FLIP: the prepared B chart is the front now (its meta is what the press back reads) ...
      const flipped = await preparedFlip(B, L, frontAtA, A)
      expect(flipped.parity).toBe(flipped.short ? 'view-short' : 'ok')
      // ... and the old front, still at A exactly as it was before the first press, is the hidden pane it reads
      T.series.length = 0; T.ts.points = []; T.ts.base = null
      const old = await mount(A, L)
      const atOnce = tfViewParity(flipped.meta, old.api().getDateMeta(), { tf: A, fromTf: B })
      if (atOnce === 'ok') expect(viewOf(old.api()), 'an unprepared old front that flips shows the normal frame').toEqual(normal.view)
      else expect(['view-frame', 'view-short'], 'refused: the press back takes the normal switch').toContain(atOnce)
      // once its mirror ran (the idle after the flip): exactly the normal path's A
      const f = tfMirrorFrameFor(flipped.meta, old.api().getDateMeta(), { tf: A, fromTf: B })
      if (f) act(() => { old.api().restoreView(f) })
      await wait(50)
      const m = old.api().getDateMeta()
      expect(tfViewParity(flipped.meta, m, { tf: A, fromTf: B })).toBe(m.frame.fromRight > m.rows - 1 + 0.5 ? 'view-short' : 'ok')
      expect(viewOf(old.api()), 'the press back shows the normal A -> B -> A frame and lock').toEqual(normal.view)
      expect(seriesData(), 'every series\' values').toEqual(normal.data)
      cleanup()
    }, 30000)
  }
})

// ─── (re-review of #3348, F-NEW) A MIRROR WRITE ENDS THE HIDDEN CHART'S OWN SETTLING GUARD ─────────────────────────
// The hidden chart reaches its row by a switch of its own (re-targeted A -> B, or to the next symbol), which arms its
// settling guard with ITS outgoing width. The mirror then states the front's frame (restoreView). Were the guard still
// armed, the hidden chart's next commit would re-pin its own width, and a press landing in between would flip onto a
// chart that jumps. Here the commit is forced (a forming-minute cache of B paints first, the answer lands 250 ms later):
// the mirrored frame must not move.
describe('R6 a mirror write ends the hidden chart\'s own settling guard (no jump after the flip)', () => {
  const r = (v) => Math.round(v * 1000) / 1000
  async function mountAs(sym, tf, { keep = false } = {}) {
    serve()
    let api = null
    const el = (sy, t) => <StockChart sym={sy} tf={t} backgroundWarm={false} forceExtendedHours={false} viewLockKey={KEY} keepPresentOnSymbolChange={keep} onDateNavApi={(a) => { if (a) api = a }} />
    const view = render(el(sym, tf))
    await wait(500)
    return { view, el, api: () => api }
  }
  const frameOf = (api) => { const m = api.getDateMeta(); return { fromRight: r(m.frame.fromRight), toRight: r(m.frame.toRight), rows: m.rows } }

  it('the timeframe mirror: a hidden chart re-targeted 15 -> 5 (its guard armed), mirrored from a locked 1m front', async () => {
    const L = { anchorFrac: 0.9, width: 60, tf: '1', top: null, bottom: null }
    const front = await mount('1', L)
    const frontAt1 = front.api().getDateMeta()
    cleanup()
    T.series.length = 0; T.ts.points = []; T.ts.base = null
    localStorage.removeItem(KEY)
    const hidden = await mountAs('SYN', '15')
    const ownWidth = hidden.api().getDateMeta().frame
    latency = 250
    memPut('SYN', '5', agg(truth1m(NOW - 10), '5'), { savedAt: (NOW - 10) * 1000 })
    hidden.view.rerender(hidden.el('SYN', '5'))   // its own re-target: the guard armed with its 15m width
    await wait(80)
    const f = tfMirrorFrameFor(frontAt1, hidden.api().getDateMeta(), { tf: '5', fromTf: '1' })
    expect(f, 'the mirror prepares it').toBeTruthy()
    expect(hidden.api().getDateMeta().settling, 'its own re-target is still settling (the guard armed)').toBe(true)
    expect(Math.abs((f.fromRight - f.toRight) - (ownWidth.fromRight - ownWidth.toRight)), 'the front width is another than its own').toBeGreaterThan(1)
    act(() => { hidden.api().restoreView(f) })
    expect(hidden.api().getDateMeta().settling, 'the mirror write ended the guard').toBe(false)
    const mirrored = frameOf(hidden.api())
    expect(tfViewParity(frontAt1, hidden.api().getDateMeta(), { tf: '5', fromTf: '1' })).toBe('ok')
    await wait(1200)   // the answer (250 ms) commits
    expect(frameOf(hidden.api()), 'the mirrored frame moved on the next commit').toEqual(mirrored)
    cleanup()
  }, 20000)

  it('the symbol mirror: a hidden chart switched AAA -> BBB (its guard armed), mirrored to the front\'s width', async () => {
    localStorage.removeItem(KEY)
    const hidden = await mountAs('AAA', '5', { keep: true })
    latency = 250
    // a forming-minute cache of BBB (its shorter history): its first pass holds another row count than AAA's, so its
    // switch does not settle there; the answer commits 250 ms later
    memPut('BBB', '5', agg(truth1m(NOW - 10), '5').slice(18), { savedAt: (NOW - 10) * 1000 })
    hidden.view.rerender(hidden.el('BBB', '5'))   // the next row: the guard armed with its own width
    await wait(80)
    const sm = hidden.api().getDateMeta()
    const own = sm.frame.fromRight - sm.frame.toRight
    // the front: the same pane geometry at another zoom width (the pin of 40 bars), unlocked
    const w = own > 60 ? 40 : own + 30
    const g = Math.min(0.16, Math.max(0.05, 34 / sm.plotWidthPx))
    const fm = { ...sm, frame: { fromRight: w - w * g, toRight: -(w * g), locked: false, lock: null } }
    const f = mirrorFrameFor(fm, sm, { tf: '5' })
    expect(f, 'the mirror prepares it').toBeTruthy()
    // (this stand-in could not hold a SYMBOL switch's guard armed past its first commits; the write ends any guard all the
    // same: restoreView is the one writer of both mirrors, and the timeframe case above proves the end of an armed one)
    act(() => { hidden.api().restoreView(f) })
    expect(hidden.api().getDateMeta().settling, 'the mirror write ended the guard').toBe(false)
    const mirrored = frameOf(hidden.api())
    await wait(1200)
    expect(frameOf(hidden.api()), 'the mirrored frame moved on the next commit').toEqual(mirrored)
    cleanup()
  }, 20000)
})

// ─── (2026-12-03) R7 THE MEMBER'S OWN RIGHT MARGIN ─────────────────────────────────────────────────────────────
// The owner's 30m chart has Right margin 4 (Chart Settings): every pin the chart makes lands the newest bar that many bars
// from the axis (rightMargin.js pinNewestRange memberGapBars) in place of the width fraction. The prepared frame used the
// fraction, so every pressed timeframe refused 'view-frame'. Mutation proof: tfPinFrameFor ignoring memberGapBars -> red.
describe('R7 a member right margin: the prepared frame is the normal switch frame', () => {
  for (const [A, B] of [['5', '15'], ['15', '5']]) {
    for (const gap of [4, 0]) {
      it(`${A} -> ${B} with Right margin ${gap}`, async () => {
        caseSettings = { scaleTime: { rightMargin: gap } }
        const L = LOCKS['tagged with the timeframe left'](A, B)
        const c = await caseOf(A, B, L)
        expect(c.normal.frontAtA.memberGapBars, 'the meta carries the margin').toBe(gap)
        expect(c.normal.view.toRight, 'the switch pins the newest bar at the margin').toBeCloseTo(-gap, 2)
        expectEqual(c)
      }, 20000)
    }
  }
})

// ─── (2026-12-03) R8 FROM D / W INTO AN INTRADAY TIMEFRAME ──────────────────────────────────────────────────────
// The owner's view-locked D chart refused every timeframe press ('view-dwm'). Into an intraday timeframe the switch's
// frame is the pin of the front's visible width (no developing slot on the target; the D / W front's own slot only widens
// that width, read from its frame): proved here bar for bar, with locks and series, under each lock. INTO D / W / M stays
// refused (R3). Mutation proof: lockedFlipPair back to intraday-only -> every case refuses ('view-dwm') -> red.
describe('R8 D / W -> an intraday timeframe under a view lock: the prepared frame is the normal switch frame', () => {
  let flips = 0
  for (const [A, B] of [['D', '60'], ['D', '15'], ['D', '5'], ['W', '60']]) {
    for (const [name, mk] of Object.entries(LOCKS)) {
      it(`${A} -> ${B}, the lock ${name}`, async () => {
        priorDays = 20
        const c = await caseOf(A, B, mk(A, B))
        expect(c.normal.frontAtA.pinReserve, `the ${A} front holds its developing slot`).toBeGreaterThanOrEqual(0)
        expectEqual(c)
        if (c.flip.parity === 'ok') flips += 1
      }, 20000)
    }
  }
  it('CONTROL: most cases flip', () => { expect(flips).toBeGreaterThanOrEqual(12) })
})

// ─── (2026-12-04, production: 1D picked after a range button took the normal switch, 32-64 ms) INTO D FROM AN INTRADAY
// TIMEFRAME, THE DAY NOW DEVELOPING ALREADY IN THE ROWS (no developing-slot reserve: the usual state, the server's D rows
// carry today's bar): the switch's frame is the pin of the front's width, as between two intraday timeframes. Proved
// here bar for bar under each lock, and with the D cache a session BEHIND when the press lands (R9b: the switch paints
// the behind rows, today's bar lands after). With a reserve (today's bar missing) the hidden chart is refused
// ('view-reserve', R9c), and W / M targets and a D / W front stay refused (R3). Mutation proof: lockedFlipPair without
// the D arm -> every R9 case refuses ('view-dwm') -> red.
describe('R9 an intraday timeframe -> D under a view lock: the prepared frame is the normal switch frame', () => {
  const today = { t: '2026-11-11', o: 50.2, h: 51.1, l: 49.7, c: 50.6, v: 900 }
  let flips = 0
  for (const [A, B] of [['5', 'D'], ['60', 'D'], ['15', 'D'], ['1', 'D'], ['30', 'D']]) {
    for (const [name, mk] of Object.entries(LOCKS)) {
      it(`${A} -> ${B}, the lock ${name}`, async () => {
        priorDays = 20
        const d = [...days(), today]
        served = { D: d }; memPut('SYN', 'D', d, { savedAt: Date.now() })
        const L = mk(A, B)
        const normal = await normalSwitch(A, B, L)
        expect(normal.frontAtA.frame.locked, 'the front holds the lock at A').toBe(true)
        const flip = await preparedFlip(B, L, normal.frontAtA, A)
        expect(flip.reserve, 'no developing slot: today is in the rows').toBe(0)
        expect(flip.parity).toBe(flip.short ? 'view-short' : 'ok')
        expect({ fromRight: flip.view.fromRight, toRight: flip.view.toRight }, 'the visible range').toEqual({ fromRight: normal.view.fromRight, toRight: normal.view.toRight })
        expect({ locked: flip.view.locked, lock: flip.view.lock }, 'the locks').toEqual({ locked: normal.view.locked, lock: normal.view.lock })
        expect(flip.data, 'every series\' values').toEqual(normal.data)
        if (flip.parity === 'ok') flips += 1
      }, 20000)
    }
  }
  it('CONTROL: most cases flip', () => { expect(flips).toBeGreaterThanOrEqual(15) })
  for (const [A, B] of [['5', 'D'], ['60', 'D']]) {
    it(`R9b ${A} -> ${B}, the D cache a session behind at the press: the switch settles on the prepared frame`, async () => {
      priorDays = 0 
      const d = [...days(), today]
      served = { D: d }
      const L = LOCKS['tagged with the timeframe left'](A, B)
      // NORMAL: the press lands with the D cache a session behind (the switch holds it, the server's rows bring today)
      T.ts.W = T.baseW
      const c = await mount(A, L)
      const frontAtA = c.api().getDateMeta()
      memPut('SYN', 'D', days(), { savedAt: (NOW - 10) * 1000 })
      c.view.rerender(c.el(B))
      for (let k = 0; k < 4; k++) await wait(450)
      const normal = { frontAtA, view: viewOf(c.api()), data: seriesData() }
      cleanup()
      memPut('SYN', 'D', d, { savedAt: Date.now() })
      // the hidden D chart, prepared from the front's meta as the mirror prepares it (preparedFlip's steps; a D mount
      // answers its rows a little later than an intraday one, so the settle is waited out before the frame is read)
      T.series.length = 0; T.ts.points = []; T.ts.base = null; T.ts.W = T.baseW
      const h = await mount(B, L)
      await wait(600)
      const f = tfMirrorFrameFor(normal.frontAtA, h.api().getDateMeta(), { tf: B, fromTf: A })
      expect(f, 'prepared').toBeTruthy()
      act(() => { h.api().restoreView(f) })
      await wait(50)
      const flip = { parity: tfViewParity(normal.frontAtA, h.api().getDateMeta(), { tf: B, fromTf: A }), view: viewOf(h.api()), data: seriesData() }
      cleanup()
      expect(flip.parity).toBe('ok')
      expect({ fromRight: flip.view.fromRight, toRight: flip.view.toRight }, 'the visible range').toEqual({ fromRight: normal.view.fromRight, toRight: normal.view.toRight })
      expect(flip.data, 'every series\' values').toEqual(normal.data)
    }, 20000)
  }
  it('R9c today\'s bar missing (a developing-slot reserve): refused, the normal switch draws it', async () => {
    priorDays = 0 
    served = { D: days() }; memPut('SYN', 'D', days(), { savedAt: Date.now() })
    const L = LOCKS['tagged with the timeframe left']('5', 'D')
    const front = await mount('5', L)
    const frontAt = front.api().getDateMeta()
    cleanup()
    T.series.length = 0; T.ts.points = []; T.ts.base = null
    const hidden = await mount('D', L)
    await wait(600)
    const m = hidden.api().getDateMeta()
    expect(m.pinReserve, 'D reserves the developing slot').toBeGreaterThan(0)
    expect(tfMirrorFrameFor(frontAt, m, { tf: 'D', fromTf: '5' }), 'prepared').toBe(null)
    expect(tfViewParity(frontAt, m, { tf: 'D', fromTf: '5' })).toBe('view-reserve')
    cleanup()
  }, 20000)
})

// ─── (2027-01-01, `uct.press.tfShort`) NO VIEW LOCK, A YOUNG TICKER: THE PRESSED TIMEFRAME'S WHOLE SERIES IS SHORTER THAN THE VIEW. Five stored runs: 79 of
// 581 timeframe presses found such a hidden chart finished and were drawn anew (4 to 71 candles under a view of 77), 34 of the 256 on the slow PC, all
// 34 late. The ordinary switch pins the newest bar at the outgoing width however few rows there are; the hidden chart is prepared
// at that pin (mirrorFrameFor, as useDoubleBuffer's mirror does it). Proved here bar for bar, each pair beside a series that covers the view, which
// swaps today. Mutation proof: a default frame in the `tfChanged` arm for a series shorter than the width -> red.
describe('R10 no view lock, a whole series shorter than the view: the prepared frame is the normal switch frame', () => {
  const now = { D: { t: '2026-11-11', o: 50.2, h: 51.1, l: 49.7, c: 50.6, v: 900 }, W: { t: '2026-11-09', o: 50.4, h: 52.3, l: 48.6, c: 51.2, v: 4000 } }
  const months = (n) => Array.from({ length: n }, (_, i) => { const k = (n - 1 - i) % 7; return { t: new Date(Date.UTC(2026, 10 - (n - 1 - i), 1)).toISOString().slice(0, 10), o: 50 + k * 0.3, h: 53 + k * 0.3, l: 47 + k * 0.2, c: 51 + k * 0.2, v: 9000 + k } })
  const rows = { D: (n) => [...days(n - 1), now.D], W: (n) => [...weeks(n - 1), now.W], M: months, 60: () => agg(truth1m(), '60') }
  // before the first trade of a week, a month: the rows end with the one before, one slot is kept for it. (A daily chart without today's candle is held
  // by the ordinary switch itself while the session runs: nothing to compare here)
  const before = { W: (n) => weeks(n), M: (n) => months(n + 1).slice(0, -1) }
  // how many candles right of its own pin the ordinary switch ends (R3 above measured it for W: this week's bar lands after the pin, in the slot kept
  // for it). It does so whatever the number of candles, so the short series and the one that covers the view hold the same number here, and the hidden
  // chart stands at the pin in both
  const OFF = { D: [0], W: [1, 1], M: [0, 1], 60: [0] }   // [this period's bar in the rows, not traded yet]
  for (const [A, B, n, slot = 0] of [['15', 'D', 36], ['60', 'D', 5], ['1', 'W', 13], ['5', 'W', 4], ['60', 'M', 9], ['1', 'M', 52], ['15', 'D', 300], ['5', 'W', 120], ['60', 'M', 140], ['5', '60', 11],
    ['1', 'W', 13, 1], ['5', 'W', 4, 1], ['60', 'M', 9, 1], ['5', 'W', 120, 1], ['60', 'M', 140, 1]]) {
    it(`${A} -> ${B}, ${n} candles in all${slot ? ', the period now running without a trade yet' : ''}`, async () => {
      priorDays = B === '60' ? 0 : 6
      const r = (slot ? before : rows)[B](n)
      expect(r.length).toBe(n)
      served = { [B]: r }; deepWhole = true
      memPut('SYN', B, r, { savedAt: Date.now() })
      const normal = await normalSwitch(A, B, null)
      expect(normal.frontAtA.frame.locked, 'the front holds no lock').toBe(false)
      memPut('SYN', B, r, { savedAt: Date.now() })
      T.series.length = 0; T.ts.points = []; T.ts.base = null; T.ts.W = T.baseW
      const h = await mount(B, null)
      await wait(600)
      const f = mirrorFrameFor(normal.frontAtA, h.api().getDateMeta(), { tf: A })
      if (f) act(() => { h.api().restoreView(f) })
      await wait(50)
      const m = h.api().getDateMeta()
      const flip = { parity: tfViewParity(normal.frontAtA, m, { tf: B, fromTf: A }), atPin: tfAtPin(normal.frontAtA, m), view: viewOf(h.api()), data: seriesData() }
      cleanup()
      const width = normal.frontAtA.frame.fromRight - normal.frontAtA.frame.toRight
      expect(m.pinReserve, 'the slot kept').toBe(slot)
      expect(n < width, 'the long ones cover the view, the others do not').toBe(n < 100)
      expect([flip.parity, flip.atPin], `${n} candles under a view of ${r3(width)}`).toEqual([n < width ? 'view-short' : 'ok', true])
      const off = OFF[B][slot]
      expect({ fromRight: r3(flip.view.fromRight + off), toRight: r3(flip.view.toRight + off) }, 'the visible range').toEqual({ fromRight: r3(normal.view.fromRight), toRight: r3(normal.view.toRight) })
      expect({ locked: flip.view.locked, lock: flip.view.lock }, 'the locks').toEqual({ locked: normal.view.locked, lock: normal.view.lock })
      expect(flip.data, 'every series\' values').toEqual(normal.data)
    }, 20000)
  }
})
