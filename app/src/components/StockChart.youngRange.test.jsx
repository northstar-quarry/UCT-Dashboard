// A RANGE BUTTON ON A YOUNG LISTING'S DAILY, WEEKLY OR MONTHLY CHART (2026-12-31, GOAL1230H: 6M on TSEE monthly, 4 bars, and Origin on VPFF
// monthly, 6 bars, did nothing for 6 s). The press reached left of the first bar, nothing proved the history whole, and it waited for
// older rows that do not exist, to the 6 s timer. The real chart over the real store; the library stand-in is StockChart.rangeNewYear's.
//   G1 (red before) TSEE: the server says the series starts at its first row, the history still out: 3M, then 6M, each in the click
//   G2 (red before) VPFF: the same, on a chart that never asks the history: Origin as the first press, in the click
//   G3 (red before) the server says nothing and the history, still out at the press, adds no row: framed when it ends, not at 6 s, and
//      not at the end of the check of the newest bars the press also asks (it never answers here)
//   G4 the old fault: 600 days drawn, 3,400 older ones on their way: the press waits for them and frames the true first bar, no other
//   G4b (red before) the store holds those older days, proved whole, and the chart draws them later: framed then, the newest-bars check out
//   G4c (red before) ...and they land while the check of the newest bars is still out: framed as they are drawn
//   G7 (review of #7029) an old name on a page that renders every 0.1 s, as prices or a moving pointer make it: its history fails and
//      the full read brings the days later; or it answers partial; or it comes late. Never framed on a first bar that is not the first
//   G8 its history and every full read failed (the server is down): the press waits for the timer, then is framed on what there is
//   G9 a partial history that brings the rows a range needs: framed on them, as before
//   G5 a partial history (its older rows may still come) proves nothing: the press waits, as before
//   G6 the switch off ('0'): the 6 s timer, as before
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act, fireEvent } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
const T = vi.hoisted(() => ({ ts: null, series: [], onBar: null, push: null, baseW: 600, axisOf: null, lag: false, ahead: null }))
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
// `T.ahead`: the store as the press reads it, its older rows in and whole, while the chart still draws what it drew
vi.mock('../data/barStore/prefetch', async (orig) => {
  const real = await orig()
  return {
    ...real,
    peekBars: (...x) => T.ahead ?? real.peekBars(...x),
    historyComplete: (...x) => !!T.ahead || real.historyComplete(...x),
    deepJoinedFor: (...x) => (T.ahead ? Promise.resolve(true) : real.deepJoinedFor(...x)),
  }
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

const clock = pinWallClock('2026-12-30T19:00:00Z')
afterAll(() => clock.restore())
const { default: StockChart, __barStore: STORE_ON } = await loadWithBarStore(true, () => import('./StockChart'))
const { memClear } = await import('../utils/barsMemCache')
const { getBarStore } = await import('../data/barStore')
const { viewKeyFor } = await import('../data/barStore/prefetch')
const { sessionISO } = await import('../data/deviceStore/sessions')
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const bar = (t, k) => ({ t, o: 50 + (k % 17) * 0.1, h: 51 + (k % 17) * 0.1, l: 49 + (k % 17) * 0.05, c: 50.5 + (k % 17) * 0.08, v: 1000 + k })
const months = (first) => Array.from({ length: 13 - first }, (_, i) => bar(`2026-${String(first + i).padStart(2, '0')}-01`, i))
/** the `n` sessions up to Wed 2026-12-30, oldest first */
function days(n) {
  const out = []
  for (const d = new Date('2026-12-30T12:00:00Z'); out.length < n; d.setUTCDate(d.getUTCDate() - 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (sessionISO(iso)) out.push(iso)
  }
  return out.reverse().map(bar)
}
const iso = (t) => (t && typeof t === 'object' ? [t.year, String(t.month).padStart(2, '0'), String(t.day).padStart(2, '0')].join('-') : t ?? null)
let n = 0
beforeEach(() => {
  cleanup(); memClear()
  T.push = null; T.onBar = null; T.series.length = 0
  T.ts.points = []; T.ts.base = null; T.ts.rightOffset = 0; T.ts.barSpacing = 6
  T.baseW = 600; T.axisOf = null; T.lag = false; T.ts.W = 600; T.ahead = null
  localStorage.clear()
  localStorage.setItem('uct.barsHistory.enabled', '1')
})
/**
 * The chart of a ticker of its own (the store outlives a test). `rows`: the whole series; `page`: the newest rows /api/bars gives at
 * most; `states`: it names the first row (`history_from`). The deep history answers when `release()` is called ('down': it fails), whole,
 * or with its newest `partial` rows the first time. `full`: the full read a failed history queues, by its number: [ms, body, status].
 */
async function chart(tf, rows, { page = 600, states = false, partial = 0, full = null, warm = true } = {}) {
  const sym = `YNG${String.fromCharCode(65 + n++)}`
  try { localStorage.setItem('barspack.version', '2026-12-30') } catch { /* */ }
  let release
  const out = new Promise((r) => { release = r })
  const asks = { bars: 0, history: 0, full: 0, hang: false, tailMs: 20 }
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const answer = (body, status = 200) => {
      const r = { ok: status === 200, status, headers: { get: (h) => (status !== 200 && /^retry-after$/i.test(h) ? '1' : null) }, json: async () => body }
      r.clone = () => r
      return r
    }
    const later = (ms, ...a) => new Promise((res) => setTimeout(() => res(answer(...a)), ms))
    if (u.includes('/api/bars-history/')) {
      const short = partial > 0 && asks.history++ === 0
      if (!partial) asks.history++
      return out.then((down) => (down === 'down' ? answer({ error: 'down' }, 502)
        : answer({ ticker: sym, tf, sealed: true, bars: short ? rows.slice(-partial, -1) : rows.slice(0, -1), ...(short ? { partial: true } : {}) })))
    }
    if (full && Number(/[?&]bars=(\d+)/.exec(u)?.[1]) > 2000) { const [ms, body, status] = full(asks.full++); return later(ms, { ticker: sym, tf, ...body }, status) }
    const body = u.includes(`/api/bars/${sym}`) ? { ticker: sym, tf, bars: rows.slice(-Math.min(page, Number(/[?&]bars=(\d+)/.exec(u)?.[1] || 600))), ...(states ? { history_from: rows[0].t } : {}) } : {}
    if (body.bars) { asks.bars++; if (asks.hang) return new Promise(() => {}) }
    return later(asks.tailMs, body)
  }))
  let api = null
  let renders = 0
  const page_ = () => <StockChart sym={sym} tf={tf} className={`r${renders++}`} backgroundWarm={warm} forceExtendedHours={false} showRangeSelector viewLockKey={`uct.charts.viewLock.${sym}`} carryDragPlacement keepPresentOnSymbolChange onDateNavApi={(a) => { if (a) api = a }} />
  const view = render(page_())
  await wait(600)
  expect(STORE_ON, 'NON-VACUITY: the bar store serves the chart').toBe(true)
  const drawn = () => (T.series.find((s) => s.__data.some((p) => p.open !== undefined))?.__data || []).filter((p) => p.open !== undefined)
  const me = {
    asks, release, drawn,
    /** `ms` of a page that renders every 0.1 s: every bar centred meanwhile, in order. `at`: the history's answer, `polls`: the newest bars asked */
    watch: async (ms, { polls = [], at = null, down = false } = {}) => {
      const seen = new Set()
      const todo = [...polls.map((t) => [t, () => getBarStore().network.kick(viewKeyFor(sym, tf))]), ...(at == null ? [] : [[at, () => release(down ? 'down' : null)]])]
      for (const t0 = Date.now(); Date.now() - t0 < ms;) {
        for (const x of todo.splice(0)) { if (Date.now() - t0 >= x[0]) await act(async () => { x[1]() }); else todo.push(x) }
        view.rerender(page_())
        for (let i = 0; i < 5; i++) { await wait(20); const t = me.centred(); if (t != null) seen.add(t) }
      }
      return [...seen]
    },
    active: () => api.getDateMeta().activeRange,
    waits: () => view.container.textContent.includes('Loading chart history'),
    /** the first bar the chart holds (the library is handed a window of them) */
    first: () => new Date(api.getDateMeta().firstMs).toISOString().slice(0, 10),
    /** the bar at the centre of the view, when the view is where Origin puts it (as much blank left of it as there is right of it) */
    centred: () => { const r = T.ts.base == null ? null : { to: T.ts.base + T.ts.rightOffset }; if (!r) return null
      const from = r.to - T.ts.W / T.ts.barSpacing + 1; return from < -1 ? iso(drawn()[Math.round((from + r.to) / 2)]?.time) : null },
    press: (label) => {
      const btn = [...view.container.querySelectorAll('[data-guide="chart.range"] button')].find((b) => b.textContent === label)
      expect(btn, `the ${label} button`).toBeTruthy()
      act(() => { fireEvent.click(btn) })
    },
  }
  /** press, and wait until the check of the newest bars the press asks is out */
  me.pressAndCheck = async (label) => { const had = asks.bars; me.press(label); expect(await until(() => asks.bars > had, 1500), 'NON-VACUITY: the newest bars are asked').not.toBeNull() }
  return me
}
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(20) } return null }

describe('a range press on a young listing (D / W / M, the bar store)', () => {
  it('G1 TSEE: monthly, 4 bars, the start stated and the history still out: 3M then 6M, each in the click', async () => {
    const c = await chart('M', months(9), { states: true })
    expect(c.drawn().length, 'NON-VACUITY: the 4 months are drawn').toBe(4)
    expect(c.asks.history, 'NON-VACUITY: the history is out').toBe(1)
    for (const [label, val] of [['3M', 3], ['6M', 6]]) {
      c.press(label)
      expect(c.active(), `${label}, in the click`).toBe(val)
      expect(c.waits(), `${label} says it is loading`).toBe(false)
    }
  }, 20000)

  it('G2 VPFF: monthly, 6 bars, the history never asked: Origin first, in the click', async () => {
    const c = await chart('M', months(7), { states: true, warm: false })
    expect(c.drawn().length, 'NON-VACUITY: the 6 months are drawn').toBe(6)
    c.press('Origin')
    expect(c.active(), 'in the click').toBe('origin')
    expect(c.centred()).toBe('2026-07-01')
    expect(c.waits()).toBe(false)
  }, 20000)

  it.each([['monthly, 4 bars', 'M', () => months(9), '6M', 6], ['daily, 400 bars, the view full', 'D', () => days(400), 'Origin', 'origin'],
  ])('G3 %s, no word from the server, the history adds no row: framed when it ends, never at the timer', async (_n, tf, rows, label, val) => {
    const c = await chart(tf, rows())
    c.asks.hang = true
    c.press(label)
    await wait(500)
    expect(c.waits(), 'NON-VACUITY: the history is out, the press waits').toBe(true)
    expect(c.active()).not.toBe(val)
    await act(async () => { c.release() })
    expect(await until(() => c.active() === val, 1500), 'the press outlived the read it waited for').not.toBeNull()
    expect(c.waits()).toBe(false)
  }, 20000)

  it('G4 600 of 4,000 days drawn, the rest on their way: waits for them, then the true first bar and no other', async () => {
    const rows = days(4000)
    const c = await chart('D', rows)
    const short = c.first()
    expect(short, 'NON-VACUITY: a short chart').toBe(rows.at(-600).t)
    c.press('Origin')
    const seen = new Set()
    const look = setInterval(() => { const t = c.centred(); if (t != null) seen.add(t) }, 2)
    await wait(1500)
    expect(c.waits(), 'gave up on rows that are coming').toBe(true)
    expect(c.active()).not.toBe('origin')
    await act(async () => { c.release() })
    expect(await until(() => c.active() === 'origin', 3000), 'never framed').not.toBeNull()
    await wait(300)
    clearInterval(look)
    expect(c.first(), 'NON-VACUITY: the older days are held').toBe(rows[0].t)
    expect(c.centred()).toBe(rows[0].t)
    expect([...seen], 'a bar that is not the first was centred').toEqual([rows[0].t])
  }, 20000)

  it('G4b the older days are in the store, whole, and not drawn yet: framed as they are drawn, never on the first bar drawn before', async () => {
    const rows = days(4000)
    const c = await chart('D', rows)
    c.asks.hang = true
    T.ahead = rows
    c.press('Origin')
    await wait(800)
    expect(c.centred(), 'centred a bar that is not the first').toBeNull()
    expect(c.waits()).toBe(true)
    await act(async () => { c.release() })
    expect(await until(() => c.active() === 'origin', 3000), 'never framed').not.toBeNull()
    expect(c.centred()).toBe(rows[0].t)
  }, 20000)

  it('G4c the older days land while the check of the newest bars is still out: framed as they are drawn', async () => {
    const rows = days(4000)
    const c = await chart('D', rows)
    c.asks.hang = true
    await c.pressAndCheck('Origin')
    await act(async () => { c.release() })
    expect(await until(() => c.active() === 'origin', 3000), 'waited for a read that brings nothing older').not.toBeNull()
    expect(c.centred()).toBe(rows[0].t)
  }, 20000)

  // `ends`: the press is framed in the time watched. `polls`: the newest bars are asked again then, as a price poll or a reconnect does: a
  // read that starts and ends while the older rows are still to come. (The history answers partial once, and is asked again 5 s later.)
  it.each([
    ['fails, the full read is refused twice, then brings the days', { down: true, polls: [900, 2000], ends: true }],
    ['fails, the full read fails twice too (500), then brings the days', { down: true, status: 500, polls: [900, 2000], ends: true }],
    ['answers partial, the check of the newest bars out for 0.9 s', { partial: 600, at: 300, tailMs: 900 }],
    ['answered partial before the press, then comes whole', { partial: 600, at: null, polls: [1500], tailMs: 300, ends: true }],
    ['answers partial with 2,000 of the days', { partial: 2000, polls: [1500], tailMs: 300 }],
    ['comes late, whole', { at: 1500, ends: true }],
  ])('G7 rendered every 0.1 s, the history of an old name %s: never on a first bar that is not the first', async (_n, { down, status = 503, partial = 0, tailMs = 20, at = 50, polls = [], ends = false }) => {
    const rows = days(4000)
    const c = await chart('D', rows, { partial, ...(down ? { full: (k) => (k < 2 ? [400, { error: 'busy' }, status] : [400, { bars: rows }]) } : {}) })
    expect(c.first(), 'NON-VACUITY: a short chart').toBe(rows.at(-600).t)
    c.asks.tailMs = tailMs
    if (at == null) { await act(async () => { c.release() }); await wait(2000); expect(c.first(), 'NON-VACUITY: still short').toBe(rows.at(-600).t) }
    c.press('Origin')
    const asked = c.asks.bars
    const seen = await c.watch(4500, { polls, at, down })
    if (down) expect(c.asks.full, 'NON-VACUITY: the full read was refused, or failed, twice, and asked again').toBeGreaterThan(2)
    if (partial) expect(c.asks.bars, 'NON-VACUITY: the newest bars were asked meanwhile').toBeGreaterThan(asked)
    if (partial > 600) expect(c.first(), 'NON-VACUITY: the partial answer is drawn').toBe(rows.at(-2000).t)
    expect(seen).toEqual(ends ? [rows[0].t] : [])
    expect(c.active()).toBe(ends ? 'origin' : null)
    expect(c.waits()).toBe(!ends)
  }, 20000)

  it('G8 the history failed and every full read fails: the press waits for the timer, then is framed on the days there are', async () => {
    const rows = days(4000)
    const c = await chart('D', rows, { full: () => [400, { error: 'down' }, 500] })
    c.press('Origin')
    expect(await c.watch(4500, { polls: [900, 2000], at: 50, down: true }), 'framed while the full read is asked again').toEqual([])
    expect(c.asks.full, 'NON-VACUITY: the full read was asked, and asked again').toBeGreaterThan(1)
    expect(c.waits()).toBe(true)
    expect(await c.watch(2500), 'the timer').toEqual([rows.at(-600).t])
    expect(c.waits()).toBe(false)
  }, 20000)

  it('G9 5Y on 600 days, a partial history brings 2,000: they serve that range, framed as they land', async () => {
    const c = await chart('D', days(4000), { partial: 2000 })
    c.press('5Y')
    expect(c.waits(), 'NON-VACUITY: it waits for older rows').toBe(true)
    await act(async () => { c.release() })
    expect(await until(() => c.active() === 60, 2500), 'waited on for rows it does not need').not.toBeNull()
    expect(c.waits()).toBe(false)
  }, 20000)

  it('G6 the switch off, a partial history before the press: framed on the days at hand once the newest bars are in, as before', async () => {
    localStorage.setItem('uct.chart.youngRange', '0')
    const rows = days(4000)
    const c = await chart('D', rows, { partial: 600 })
    await act(async () => { c.release() })
    await wait(2000)
    c.asks.tailMs = 300
    c.press('Origin')
    expect((await c.watch(2000, { polls: [1500] }))[0]).toBe(rows.at(-600).t)
  }, 20000)

  it('G5 a partial history proves nothing: the press waits, as before', async () => {
    const c = await chart('M', months(9), { partial: 600 })
    c.press('6M')
    await act(async () => { c.release() })
    await wait(2500)
    expect(c.waits()).toBe(true)
    expect(c.active()).not.toBe(6)
  }, 20000)

  it.each([
    ['the start stated', 'M', () => months(9), '6M', 6, { states: true }, false],
    ['the history ends with no row', 'M', () => months(9), '6M', 6, {}, true],
    ['the older days land while the check of the newest bars is out', 'D', () => days(4000), 'Origin', 'origin', {}, true],
  ])('G6 the switch off, %s: the 6 s timer, as before', async (_n, tf, rows, label, val, says, ends) => {
    localStorage.setItem('uct.chart.youngRange', '0')
    const c = await chart(tf, rows(), says)
    c.asks.hang = tf === 'D'
    if (tf === 'D') await c.pressAndCheck(label)
    else c.press(label)
    if (ends) await act(async () => { c.release() })
    await wait(3000)
    expect(c.waits()).toBe(true)
    expect(await until(() => c.active() === val, 4500)).not.toBeNull()
  }, 20000)
})
