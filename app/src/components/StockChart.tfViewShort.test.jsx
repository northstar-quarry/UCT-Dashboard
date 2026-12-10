// ⛔⛔ (2026-11-29, speed rig 46333236633) A COLD 1m -> D PRESS UNDER A ZOOMED-OUT VIEW PAINTS ONCE, COVERING THE VIEW: the REAL
// StockChart over the real store. UUUU (never seen) painted the 600-row cover page under the kept ~10,500-bar zoom (logical
// from -9,913), then the deep history grew it by 13,080 rows with a -72.7% price rescale. The press keeps the outgoing zoom
// width (pendingTfReframeRef), so the first D paint must hold that width plus the lookback (useBarSnapshotBars view-short
// hold, paintLog viewNeedOfSpan). Here the 1m chart shows 1,500 bars across, and D arrives in TWO pieces: the tail page
// (/api/bars, at most 600 rows) then, 300 ms later, the deep sealed history (/api/bars-history, 4,000 rows).
//   R1 (red first) the first D frame holds the covering rows (>= 1,500 + lookback), its view starts inside the data (logical
//      from >= 0), and nothing on screen moves after it: the same visible first/last bar times and the same price extent
//   R2 CONTROL: the D key already holds a covering page (D shown, then 1m, then D again): the press paints at once
// (follow-up of #3380) past the bound, a press still short of its view with the deep history due is never shown as the
// complete history: the pressed timeframe's existing pending marker (onTfHold -> ChartTfBar data-pending) stays on
//   R3 (red first) the deep history lands only after the bound: pending through the hold AND past it while the short page
//      is painted; cleared once the deep rows land
// (follow-up of #3381, F1)
//   R4 the edge AND the origin's full read fail · R5 the history answers partial (its retry due): not pending, and the
//      honest note "Full history unavailable right now, N bars shown." (chart-history-unavailable)
//   R6 a host with no onTfHold: past the bound the same minimal note says the history is still loading
//      (chart-history-loading), gone once it lands
//   R8 backgroundWarm off, no hand-off: a short first paint makes the chart ask the deep read itself; the rows land, no note
//   R7 (the 'first' note) a SYMBOL switch painting short of the zoomed-out view while the deep history is due: no note before
//      FIRST_NOTE_DELAY_MS, "Loading full history…" past it (onTfHold wired or not: no timeframe to mark), gone on landing
// The lightweight-charts mock is the timeframe-press rail's (StockChart.tfSwitchFromDaily). All prices are synthetic.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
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
  T.series.length = 0; T.empties.length = 0; T.push = null; T.onBar = null; T.historyAsks = 0; T.tailAsks = []
  _real = await vi.importActual('lightweight-charts')
  try { localStorage.setItem('barspack.version', '2026-11-10'); localStorage.setItem('uct.barsHistory.enabled', '1') } catch { /* */ }
  const mod = await loadWithBarStore(true, () => import('./StockChart'))
  StockChart = mod.default; BARSTORE_ON = mod.__barStore
  ;({ TF_SWITCH_EMPTY_HOLD_MS } = await import('./chart/useBarSnapshotBars'))
}, 60_000)   // (the first test's cold import of StockChart under load ran past the 10 s default hook bound)

/** sample every 2 ms what the member sees, from the press until `ms` later: the D frames in order (deduped) */
async function pressAndWatch(view, ms) {
  const frames = []
  const id = setInterval(() => {
    const f = frame()
    if (!f || !f.daily) return
    const prev = frames[frames.length - 1]
    if (!prev || prev.n !== f.n || prev.first !== f.first || prev.last !== f.last || prev.pmin !== f.pmin || prev.pmax !== f.pmax) frames.push(f)
  }, 2)
  view.rerender(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} />)
  // (wall clock, not a count of waits: under load each wait runs long, and the answers land on the wall clock) at least
  // `ms`, and on until a D frame has been on screen 800 ms (a slow pass under load still gets its later frames watched)
  const t0 = Date.now()
  let seen = 0
  while (Date.now() - t0 < 15_000) {
    await wait(20)
    if (frames.length && !seen) seen = Date.now()
    if (Date.now() - t0 >= ms && seen && Date.now() - seen >= 800) break
  }
  clearInterval(id)
  return frames
}
/** the member zooms the chart out to `width` bars across (the view a timeframe press keeps) */
const zoomOut = (width) => act(() => { T.ts.barSpacing = 600 / width; T.ts.rightOffset = 5 })

describe('a cold 1m -> D press under a zoomed-out view paints once, covering it (real StockChart)', () => {
  it('R1 the daily page in two pieces: one D frame, covering the view, and nothing moves after it', async () => {
    serve({ historyLatency: 300 })
    const view = render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} />)
    await wait(500)
    expect(BARSTORE_ON).toBe(true)
    expect(realCandles().length, 'the 1m chart painted').toBeGreaterThan(0)
    zoomOut(1500)
    const frames = await pressAndWatch(view, 1600)
    expect(T.historyAsks, 'the deep history was asked (the page arrives in two pieces)').toBeGreaterThan(0)
    expect(frames.length, 'a D frame painted').toBeGreaterThan(0)
    const f0 = frames[0]
    // (the candle set is the chart's render window, not every held row: the view's own span is the measure)
    expect(f0.from, `the first D frame left the view part-empty (logical from ${f0.from}): ${JSON.stringify(frames)}`).toBeGreaterThanOrEqual(0)
    expect(f0.to - f0.from, 'the press kept the 1m zoom width').toBeGreaterThanOrEqual(1490)
    const moved = frames.slice(1).filter((f) => f.first !== f0.first || f.last !== f0.last || f.pmin !== f0.pmin || f.pmax !== f0.pmax)
    expect(moved, `the view changed after the first D paint: ${JSON.stringify(frames)}`).toEqual([])
  }, 20_000)

  it('R2 CONTROL: a covering D page already held (D shown, then 1m, then D again): the press paints at once', async () => {
    serve({ historyLatency: 300 })
    const view = render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} />)
    await wait(500)
    zoomOut(1500)
    await pressAndWatch(view, 1600)
    expect(isDaily(realCandles().at(-1)), 'D on screen').toBe(true)
    view.rerender(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} />)
    for (let i = 0; i < 100 && isDaily(realCandles().at(-1)); i++) await wait(10)
    expect(isDaily(realCandles().at(-1)), 'the 1m chart is on screen').toBe(false)
    zoomOut(1500)
    const asks = T.historyAsks
    const t0 = Date.now()
    let at = null
    view.rerender(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} />)
    for (let i = 0; i < 100 && at == null; i++) { await wait(5); if (isDaily(realCandles().at(-1))) at = Date.now() - t0 }
    expect(at, 'the covering D page painted').not.toBeNull()
    expect(at, 'held a press whose page already covers the view').toBeLessThan(150)
    expect(T.historyAsks, 'the held page needed no new history').toBe(asks)
    expect(frame().from, 'the second press covers the view').toBeGreaterThanOrEqual(0)
  }, 20_000)
  it('R3 the bound expires still short with the deep history due: the press stays pending until the deep rows land', async () => {
    const late = TF_SWITCH_EMPTY_HOLD_MS + 1500
    serve({ historyLatency: late })
    const calls = []
    const onTfHold = (v) => calls.push({ v, at: Date.now() })
    const view = render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} onTfHold={onTfHold} />)
    await wait(500)
    zoomOut(1500)
    const t0 = Date.now()
    view.rerender(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} onTfHold={onTfHold} />)
    while (Date.now() - t0 < TF_SWITCH_EMPTY_HOLD_MS + 600) await wait(100)
    expect(isDaily(realCandles().at(-1)), 'past the bound the held page painted').toBe(true)
    expect(frame().from, 'the painted page is short of the view (the case under test)').toBeLessThan(0)
    expect(calls.at(-1)?.v, 'a short page past the bound read as the complete history (not pending)').toBe(true)
    expect(document.querySelector('[data-testid="chart-history-loading"]'), 'the note beside the pending marker').toBeNull()
    while (Date.now() - t0 < late + 1200 && calls.at(-1)?.v !== false) await wait(100)
    expect(T.historyAsks).toBeGreaterThan(0)
    expect(calls.at(-1)?.v, 'still pending after the deep rows landed').toBe(false)
    expect(frame().from, 'the deep rows cover the view').toBeGreaterThanOrEqual(0)
  }, 60_000)
  // ⛔⛔ (follow-up of #3381, F1) A FAILED DEEP HISTORY IS NOT A SETTLED ONE: the press ends its busy marker and the chart says
  // so in a small note (`chart-history-unavailable`, the rows shown), never a silent short chart, never busy forever
  for (const [label, history] of [['R4 the edge and the full read both fail', 'fail'], ['R5 the history answers partial (its retry due)', 'partial']]) {
    it(`${label}: not pending, and the unavailable note with the rows shown`, async () => {
      serve({ historyLatency: 100, history })
      const calls = []
      const view = render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} onTfHold={(v) => calls.push(v)} />)
      await wait(500)
      zoomOut(1500)
      view.rerender(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} onTfHold={(v) => calls.push(v)} />)
      let note = null
      for (let i = 0; i < 60 && !note; i++) { await wait(50); note = document.querySelector('[data-testid="chart-history-unavailable"]') }
      expect(isDaily(realCandles().at(-1)), 'the held rows painted').toBe(true)
      expect(note, 'a short chart whose deep history failed read as complete').not.toBeNull()
      expect(note.textContent).toMatch(/^Full history unavailable right now, [\d,]+ bars shown\.$/)
      expect(calls.at(-1), 'busy after the deep history failed').toBe(false)
      expect(document.querySelector('[data-testid="chart-history-loading"]')).toBeNull()
    }, 30_000)
  }

  // ⛔ (follow-up of #3381) A HOST WITH NO PENDING MARKER (no onTfHold: the grid cell, the admin flow chart, D/W/M-only hosts)
  // gets the same minimal note while the deep history is still coming past the bound; a host with the marker does not
  it('R6 no onTfHold: past the bound, still short with the deep history due, the loading note; gone once it lands', async () => {
    const late = TF_SWITCH_EMPTY_HOLD_MS + 1500
    serve({ historyLatency: late })
    const view = render(<StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={false} />)
    await wait(500)
    zoomOut(1500)
    const t0 = Date.now()
    view.rerender(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} />)
    while (Date.now() - t0 < TF_SWITCH_EMPTY_HOLD_MS + 600) await wait(100)
    expect(isDaily(realCandles().at(-1))).toBe(true)
    expect(document.querySelector('[data-testid="chart-history-loading"]'), 'a short page past the bound read as complete').not.toBeNull()
    while (Date.now() - t0 < late + 1200 && document.querySelector('[data-testid="chart-history-loading"]')) await wait(100)
    expect(document.querySelector('[data-testid="chart-history-loading"]'), 'the loading note after the deep rows landed').toBeNull()
    expect(document.querySelector('[data-testid="chart-history-unavailable"]')).toBeNull()
  }, 60_000)
  // ⛔ (lead's rule on #3381) THE 'first' NOTE, through the real component: a SYMBOL switch (no timeframe press: no button
  // to mark, so it shows whatever the host wires, onTfHold included) whose first D paint is short of the zoomed-out view
  // while the deep history is still due. Not before FIRST_NOTE_DELAY_MS (a normal join lands inside it, never a flash);
  // shown once still due past it; gone when the deep rows land.
  it('R7 a symbol switch painting short while due: no note before the delay, "Loading full history…" past it, gone when the rows land', async () => {
    // (2026-12-09, never a staged paint) the short page is held off the screen TF_SWITCH_EMPTY_HOLD_MS; past it, as below
    const { FIRST_NOTE_DELAY_MS } = await import('./chart/useBarSnapshotBars')
    // (backgroundWarm on, as a production host: it is what asks a plain switch's deep history; off, nothing asks it here)
    serve({ historyLatency: (s) => (s === 'SY2' ? TF_SWITCH_EMPTY_HOLD_MS + 3000 : 0) })
    const calls = []
    const onTfHold = (v) => calls.push(v)
    const view = render(<StockChart sym="SYN" tf="D" backgroundWarm forceExtendedHours={false} onTfHold={onTfHold} />)
    await wait(800)
    zoomOut(1500)
    const note = () => document.querySelector('[data-testid="chart-history-loading"]')
    const t0 = Date.now()
    view.rerender(<StockChart sym="SY2" tf="D" backgroundWarm forceExtendedHours={false} onTfHold={onTfHold} />)
    let paintedAt = null, noteAt = null, goneAt = null
    while (Date.now() - t0 < TF_SWITCH_EMPTY_HOLD_MS + 6000 && goneAt == null) {
      await wait(50)
      const at = Date.now() - t0
      if (paintedAt == null && realCandles().length && frame()?.last?.includes('2026-11-11')) paintedAt = at
      if (noteAt == null && note()) noteAt = at
      if (noteAt != null && !note()) goneAt = at
    }
    expect(paintedAt, 'the new symbol painted').not.toBeNull()
    expect(paintedAt, 'short candles before the bound').toBeGreaterThanOrEqual(TF_SWITCH_EMPTY_HOLD_MS - 100)
    expect(noteAt, 'a short first paint still due past the delay read as complete').not.toBeNull()
    expect(noteAt - paintedAt, 'the note flashed before the delay').toBeGreaterThanOrEqual(FIRST_NOTE_DELAY_MS - 100)
    expect(note()?.textContent ?? 'Loading full history…').toBe('Loading full history…')
    expect(goneAt, `the note stayed after the deep rows landed ${JSON.stringify({ paintedAt, noteAt, f: frame(), asks: T.historyAsks, hist: fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('SY2')) })}`).not.toBeNull()
    expect(calls.includes(true) && calls.at(-1) === true, 'a symbol switch marked a timeframe pending').toBe(false)
  }, 60_000)
  // ⛔⛔ (lead, on #3381's Unsure 1) A SHORT CHART WHOSE DEEP HISTORY NOBODY ASKS FOR STAYS SHORT FOREVER. A host with no warm
  // (backgroundWarm off) and no symbol hand-off: the chart's own hook asks the deep read for a first paint short of its view
  // (prepareDailyForDisplay, the hand-off's call), the rows land, and the chart is whole: no note left up.
  it('R8 backgroundWarm off, no hand-off, a short first paint: the chart asks the deep read itself, the rows land, no note', async () => {
    serve({ historyLatency: (s) => (s === 'SY2' ? 1500 : 0) })
    const view = render(<StockChart sym="SYN" tf="D" backgroundWarm={false} forceExtendedHours={false} />)
    await wait(800)
    zoomOut(1500)
    const histOf = (s) => fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes(`/api/bars-history/${s}`)).length
    const t0 = Date.now()
    view.rerender(<StockChart sym="SY2" tf="D" backgroundWarm={false} forceExtendedHours={false} />)
    let askedAt = null
    while (Date.now() - t0 < 6000) {
      await wait(50)
      if (askedAt == null && histOf('SY2')) askedAt = Date.now() - t0
      if (askedAt != null && frame()?.from >= 0 && !document.querySelector('[data-testid="chart-history-loading"]')) break
    }
    expect(askedAt, 'nobody asked the deep history of a short chart: it stays short forever').not.toBeNull()
    expect(frame()?.from, 'the deep rows never landed: still short').toBeGreaterThanOrEqual(0)
    expect(document.querySelector('[data-testid="chart-history-loading"]'), 'the loading note left up').toBeNull()
    expect(document.querySelector('[data-testid="chart-history-unavailable"]')).toBeNull()
  }, 60_000)
})
