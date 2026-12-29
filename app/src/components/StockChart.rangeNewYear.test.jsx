// THE RANGE BUTTONS AROUND NEW YEAR, PRESSED ON THE REAL CHART (2026-12-29; the arithmetic: chart/rangeSpan.test.js). YTD did nothing on
// a weekly chart in the last week of 2026 (its bar is dated 2027-01-01) and on a monthly one in January. Here the button is clicked and
// the frame the chart then reports is read: bars back from the newest one. The library stand-in is StockChart.touchRange.test.jsx's.
//   Y1 weekly, Tue 2026-12-29: back to the week of 2 January 2026 (red before: the view did not move)
//   Y2 monthly, Fri 2027-01-29: the least a range shows, three bars back (red before)
//   Y3 weekly and daily, Mon 2027-01-04 in session: the same least
//   Y4 CONTROL 3M on the same weekly chart is where it always was
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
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
    // (absent, as in the library without the build's edit: the proxy below answers any name it does not hold with an empty function)
    setVisibleLogicalRangeNow: undefined,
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

const clock = pinWallClock('2026-12-29T19:00:00Z')
afterAll(() => clock.restore())
const { default: StockChart } = await import('./StockChart')
const { memClear } = await import('../utils/barsMemCache')
const { sessionISO } = await import('../data/deviceStore/sessions')
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

/** Rows of `tf` as the server dates them (D the session, W its week's Friday, M the first), from 2024 to the session `last`. */
function rowsTo(tf, last) {
  const out = []
  for (const d = new Date('2024-01-02T12:00:00Z'); ; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (iso > last) break
    if (!sessionISO(iso)) continue
    const fri = new Date(d); fri.setUTCDate(fri.getUTCDate() + 5 - fri.getUTCDay())
    const t = tf === 'D' ? iso : tf === 'W' ? fri.toISOString().slice(0, 10) : `${iso.slice(0, 7)}-01`
    const k = out.length % 17
    if (out.at(-1)?.t !== t) out.push({ t, o: 50 + k * 0.1, h: 51 + k * 0.1, l: 49 + k * 0.05, c: 50.5 + k * 0.08, v: 1000 + k })
  }
  return out
}
beforeEach(() => {
  cleanup(); memClear()
  T.push = null; T.onBar = null; T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6
  T.baseW = 600; T.axisOf = null; T.lag = false; T.ts.W = 600
  localStorage.clear()
})
async function chart(tf, now, last) {
  clock.retarget(now)
  try { localStorage.setItem('barspack.version', last) } catch { /* */ }
  const rows = rowsTo(tf, last)
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const body = u.includes('/api/bars-history/') ? { ticker: 'SYN', tf, sealed: true, bars: rows.slice(0, -1) } : u.includes('/api/bars/') ? { ticker: 'SYN', tf, bars: rows } : {}
    const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }
    r.clone = () => r
    return new Promise((res) => setTimeout(() => res(r), 20))
  }))
  let api = null
  const view = render(<StockChart sym="SYN" tf={tf} backgroundWarm={false} forceExtendedHours={false} showRangeSelector viewLockKey="uct.charts.viewLock.ytd" carryDragPlacement keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} />)
  await wait(600)
  const press = async (label) => {
    const btn = [...view.container.querySelectorAll('[data-guide="chart.range"] button')].find((b) => b.textContent === label)
    expect(btn, `the ${label} button`).toBeTruthy()
    fireEvent.click(btn)
    await wait(60)
    return api.getDateMeta().frame
  }
  return { rows, press }
}
const back = (rows, iso) => rows.length - 1 - rows.findIndex((r) => r.t === iso)

describe('the range buttons around New Year', () => {
  it('Y1 + Y4 weekly, the last week of 2026', async () => {
    const c = await chart('W', '2026-12-29T19:00:00Z', '2026-12-29')
    expect(c.rows.at(-1).t, 'NON-VACUITY: the week is dated next year').toBe('2027-01-01')
    const m3 = await c.press('3M')
    expect(m3.fromRight).toBeGreaterThan(12)
    expect(m3.fromRight).toBeLessThan(14)
    const ytd = await c.press('YTD')
    expect(ytd.fromRight).toBeCloseTo(back(c.rows, '2026-01-02') + 0.5, 1)
    expect(ytd.activeRange).toBe('ytd')
  }, 20000)

  it('Y2 monthly, late January 2027', async () => {
    const c = await chart('M', '2027-01-29T16:00:00Z', '2027-01-29')
    expect(c.rows.at(-1).t).toBe('2027-01-01')
    expect((await c.press('1Y')).fromRight).toBeGreaterThan(11)
    const ytd = await c.press('YTD')
    expect(ytd.fromRight).toBeCloseTo(3, 1)
    expect(ytd.activeRange).toBe('ytd')
  }, 20000)

  it.each([['W', '2027-01-08'], ['D', '2027-01-04']])('Y3 %s, the first session of 2027', async (tf, newest) => {
    const c = await chart(tf, '2027-01-04T16:00:00Z', '2027-01-04')
    expect(c.rows.at(-1).t).toBe(newest)
    await c.press('1Y')
    expect((await c.press('YTD')).fromRight).toBeCloseTo(3, 1)
  }, 20000)
})
