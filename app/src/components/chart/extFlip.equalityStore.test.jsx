// ⭐ (E1 review of #3295) THE SESSION FLIP THROUGH THE REAL STORE PATH, on a REAL StockChart drawing into a REAL
// lightweight-charts 5.2 (jsdom), the BarStore ON (the module graph loaded with the switch, testing/barStoreModes), no
// `barsOverride`: the chart asks the store, the store asks /api/bars (stubbed with the intraday 5m fixture, the session
// the request names), and the 5m set is one key for both sessions (#3187: the toggle refilters).
//   S1-S4 TODAY (the front's toggle) and FLIP (a chart mounted in the other session with the toggle's blob, mirrored to
//         the front's view) draw the same chart: frame, rows, time range, locks, every series' data and options, the
//         chart's options. Both directions, at present and panned.
//   S5 ⛔ (review F1) THE PAGE-GLOBAL SESSION IS THE SHOWN CHART'S: a front in RTH and a session layer in EXTENDED on
//         hidden layer handles: after the session layer drew, viewShowExtended() is still the front's (RTH); at the
//         flip (the handles swap) it follows the new front (EXTENDED), and back. CONTROL: the hidden chart did draw
//         extended rows (it would have published them before the fix).
//   S6 (the rig's question) THE DEBUG HANDLE FOLLOWS THE SHOWN CHART on a session flip: window.__uctChartDebug[chartId]
//         is the front's (RTH rows) while the session layer is hidden, the session layer's (extended rows) after the
//         flip, the front's again after the flip back; the manifest slot is held by a shown chart throughout
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { createElement } from 'react'
import fixture from '../../pages/parityBars/intraday5m.json'
import { loadWithBarStore } from '../../testing/barStoreModes'
import { pinWallClock } from '../../testing/pinnedWallClock'

const H = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async (orig) => {
  const real = await orig()
  return { ...real, createChart: (...a) => { const c = real.createChart(...a); H.charts.push(c); return c } }
})
vi.mock('../../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../hooks/livePriceStore', () => ({
  registerTickers: () => () => {}, subscribe: () => () => {}, getSnapshot: () => ({}),
  pollNow: () => {}, setUnauthorizedHandler: () => {}, __resetForTest: () => {},
}))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// just after the fixture's last bar (Tue 2025-11-04 20:00 ET)
const clock = pinWallClock('2025-11-05T01:06:00Z')
afterAll(() => clock.restore())

const BARS = fixture.bars
const etMinutes = (t) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t * 1000))
  return Number(p.find((x) => x.type === 'hour').value) * 60 + Number(p.find((x) => x.type === 'minute').value)
}
const RTH = BARS.filter((b) => { const m = etMinutes(b.t); return m >= 570 && m < 960 })
const asked = []
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (!u.includes('/api/bars')) return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
    asked.push(u)
    const rows = /session=rth/i.test(u) ? RTH : BARS
    const body = { ticker: 'NVDA', tf: '5', bars: rows }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
}

beforeAll(() => {
  const ctx = new Proxy({}, {
    get: (_t, k) => {
      if (k === 'canvas') return { width: 900, height: 500 }
      if (k === 'measureText') return () => ({ width: 30, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) })
      return () => {}
    },
    set: () => true,
  })
  HTMLCanvasElement.prototype.getContext = () => ctx
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 900 }, configurable: true })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get() { return 500 }, configurable: true })
  HTMLElement.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500 } }
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb }
    observe(el) { setTimeout(() => this.cb([{ target: el, contentRect: { width: 900, height: 500 }, contentBoxSize: [{ inlineSize: 900, blockSize: 500 }], devicePixelContentBoxSize: [{ inlineSize: 900, blockSize: 500 }] }], this), 0) }
    unobserve() {} disconnect() {}
  }
})

let M
beforeAll(async () => {
  stubFetch()
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('../StockChart')).default,
    index: await import('../../data/barStore/index'),
    viewSession: await import('../../utils/viewSession'),
    db: await import('./doubleBuffer'),
    bv: await import('./boardVisibility'),
  }))
}, 60000)
afterEach(() => { cleanup(); H.charts.length = 0; localStorage.removeItem('uct.charts.viewLock.e1s') })

const frame = () => new Promise((r) => setTimeout(r, 80))
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await frame() }) }
const BASE = Object.freeze({ chartType: 'candles', preset: 'custom' })
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'function' ? `fn:${x.toString()}` : x)))
const lockOf = (l) => (l ? Object.fromEntries(Object.entries(l).filter(([, x]) => x != null)) : l)

const chartOf = (props, io) => createElement(M.StockChart, {
  sym: 'NVDA', tf: '5', backgroundWarm: false, onSettingsPersist: () => {}, keepPresentOnSymbolChange: true, viewLockKey: 'uct.charts.viewLock.e1s',
  onDateNavApi: (a) => { io.api = a }, ...props,
})
function snapshot(chart, api) {
  const m = api.getDateMeta()
  const series = []
  chart.panes().forEach((p, pi) => p.getSeries().forEach((s) => series.push({ pane: pi, type: s.seriesType(), data: s.data(), opts: plain(s.options()) })))
  const r1 = (v) => Math.round(v * 1000) / 1000
  return {
    frame: { fromRight: r1(m.frame.fromRight), toRight: r1(m.frame.toRight), locked: m.frame.locked, lock: lockOf(m.frame.lock) },
    rows: m.rows, time: chart.timeScale().getVisibleRange(), series, options: plain(chart.options()),
  }
}
const W = (s, on) => M.viewSession.sessionToggleWrite(s, on)
async function today(from, view) {
  const io = {}
  const s0 = W(BASE, from)
  const A = render(chartOf({ settingsOverride: s0 }, io))
  await settle()
  if (view) { act(() => io.api.restoreView(view)); await settle() }
  const before = io.api.getDateMeta()
  A.rerender(chartOf({ settingsOverride: W(s0, !from) }, io))
  await settle()
  const snap = snapshot(H.charts.at(-1), io.api)
  A.unmount()
  return { before, snap }
}
async function flip(from, front) {
  const io = {}
  const n = H.charts.length
  const R = render(chartOf({ settingsOverride: W(W(BASE, from), !from) }, io))
  await settle()
  const f = M.db.extMirrorFrameFor(front, io.api.getDateMeta())
  if (f) { act(() => io.api.restoreView(f)); await settle() }
  const snap = snapshot(H.charts[n], io.api)
  R.unmount()
  return snap
}

describe('the session flip through the BarStore (no barsOverride)', () => {
  it('non-vacuity: the BarStore is ON in this graph, and the chart asked the store\'s endpoint', async () => {
    expect(M.__barStore).toBe(true)
  })

  const CASES = [['at present', null], ['panned into history', { fromRight: 140, toRight: 60, locked: false, lock: null, activeRange: null }]]
  let q = 0
  for (const from of [false, true]) {
    for (const [label, view] of CASES) {
      q += 1
      it(`S${q} ${from ? 'extended -> RTH' : 'RTH -> extended'}, ${label}`, async () => {
        asked.length = 0
        const t = await today(from, view)
        const f = await flip(from, t.before)
        expect(asked.length, 'NON-VACUITY: the store fetched the bars').toBeGreaterThan(0)
        if (from) expect(t.snap.rows).toBe(RTH.length)
        else expect(t.snap.rows, 'the extended rows (more than RTH)').toBeGreaterThan(RTH.length)
        expect(t.snap.series.find((s) => s.type === 'Candlestick').data.length).toBeGreaterThan(100)
        expect(f.frame).toEqual(t.snap.frame)
        expect(f.rows).toBe(t.snap.rows)
        expect(f.time).toEqual(t.snap.time)
        expect(f.series.map((s) => [s.pane, s.type, s.data.length])).toEqual(t.snap.series.map((s) => [s.pane, s.type, s.data.length]))
        for (let i = 0; i < t.snap.series.length; i++) {
          expect(f.series[i].data, `series ${i} (${t.snap.series[i].type}) values`).toEqual(t.snap.series[i].data)
          expect(f.series[i].opts, `series ${i} options`).toEqual(t.snap.series[i].opts)
        }
        expect(f.options).toEqual(t.snap.options)
      }, 60000)
    }
  }

  it('S5 the page-global session is the SHOWN chart\'s: a hidden session layer never publishes it; a flip hands it over', async () => {
    const { BoardVisibilityContext, createBoardVisibility } = M.bv
    const front = createBoardVisibility({ layer: true })
    const spare = createBoardVisibility({ layer: true })
    spare.state = 'hidden'
    const ioF = {}, ioS = {}
    render(createElement('div', null,
      createElement(BoardVisibilityContext.Provider, { value: front }, chartOf({ settingsOverride: W(BASE, false) }, ioF)),
    ))
    await settle()
    expect(M.viewSession.viewShowExtended(), 'the front (RTH) published').toBe(false)
    render(createElement(BoardVisibilityContext.Provider, { value: spare }, chartOf({ settingsOverride: W(BASE, true), viewLockKey: 'uct.charts.viewLock.e1s2' }, ioS)))
    await settle()
    expect(ioS.api.getDateMeta().rows, 'CONTROL: the hidden layer drew the EXTENDED rows').toBeGreaterThan(RTH.length)
    expect(M.viewSession.viewShowExtended(), 'a hidden session layer published its session').toBe(false)
    act(() => { front.flip('hidden'); spare.flip('visible') })
    expect(M.viewSession.viewShowExtended(), 'the new front (extended) publishes at the flip').toBe(true)
    act(() => { spare.flip('hidden'); front.flip('visible') })
    expect(M.viewSession.viewShowExtended(), 'and back').toBe(false)
  }, 60000)

  it('S6 the debug handle (and the manifest) follow the SHOWN chart through a session flip and back', async () => {
    const { BoardVisibilityContext, createBoardVisibility } = M.bv
    const paneLayout = await import('./engine/paneLayout')
    const front = createBoardVisibility({ layer: true })
    const spare = createBoardVisibility({ layer: true })
    spare.state = 'hidden'
    const ioF = {}, ioS = {}
    render(createElement(BoardVisibilityContext.Provider, { value: front }, chartOf({ chartId: 'flip-chart', settingsOverride: W(BASE, false) }, ioF)))
    await settle()
    render(createElement(BoardVisibilityContext.Provider, { value: spare }, chartOf({ chartId: 'flip-chart', settingsOverride: W(BASE, true), viewLockKey: 'uct.charts.viewLock.e1s3' }, ioS)))
    await settle()
    const rowsF = ioF.api.getDateMeta().rows, rowsS = ioS.api.getDateMeta().rows
    expect(rowsS, 'NON-VACUITY: the two sessions hold different rows').toBeGreaterThan(rowsF)
    const handle = () => window.__uctChartDebug?.['flip-chart']
    expect(handle().newestIndex(), 'before: the front (RTH)').toBe(rowsF - 1)
    act(() => { front.flip('hidden'); spare.flip('visible') })
    expect(handle().newestIndex(), 'after the session flip: the shown (extended) chart').toBe(rowsS - 1)
    expect(paneLayout.currentPaneManifest(), 'the manifest slot is held by the shown chart').not.toBe(null)
    act(() => { spare.flip('hidden'); front.flip('visible') })
    expect(handle().newestIndex(), 'and back').toBe(rowsF - 1)
  }, 60000)
})
