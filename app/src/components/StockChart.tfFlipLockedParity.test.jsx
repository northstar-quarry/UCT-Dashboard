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
const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null }))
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
  day(10, et(10, 16, 0)); day(11, asOf)
  return out
}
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

function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (!u.includes('/api/bars/')) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    const m = u.match(/\/api\/bars\/([^?]+)\?tf=([^&]+)/)
    const since = (u.match(/[?&]since=(\d+)/) || [])[1]
    const all = agg(truth1m(), m[2])
    const body = since ? { ticker: 'SYN', tf: m[2], delta: true, bars: all.filter(b => b.t > Number(since)) } : { ticker: 'SYN', tf: m[2], bars: all }
    return new Promise((res) => setTimeout(() => res({ ok: true, status: 200, json: async () => body }), 30))
  }))
}

const { tfMirrorFrameFor, tfViewParity } = await import('./chart/doubleBuffer')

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
  localStorage.clear()
  try { localStorage.setItem('barspack.version', '2026-11-10') } catch { /* */ }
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
async function normalSwitch(A, B, L) {
  const c = await mount(A, L)
  const frontAtA = c.api().getDateMeta()
  c.view.rerender(c.el(B))
  await wait(600)
  const out = { frontAtA, view: viewOf(c.api()), data: seriesData() }
  cleanup()
  return out
}
/** FLIP: the hidden chart at B, prepared from the front's meta at A as the mirror prepares it. */
async function preparedFlip(B, L, frontAtA) {
  T.series.length = 0
  T.ts.points = []; T.ts.base = null
  const c = await mount(B, L)
  const f = tfMirrorFrameFor(frontAtA, c.api().getDateMeta())
  if (f) act(() => { c.api().restoreView(f) })
  await wait(50)
  const parity = tfViewParity(frontAtA, c.api().getDateMeta(), { tf: B })
  const m = c.api().getDateMeta()
  const out = { prepared: !!f, parity, short: m.frame.fromRight > m.rows - 1 + 0.5, view: viewOf(c.api()), data: seriesData() }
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
        const flip = await preparedFlip(B, L, normal.frontAtA)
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
