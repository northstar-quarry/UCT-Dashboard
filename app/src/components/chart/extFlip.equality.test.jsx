// ⭐ (E1, 2026-11-29) THE EQUALITY RAIL OF THE SESSION FLIP, on a REAL StockChart drawing into a REAL lightweight-charts
// 5.2 (jsdom; only the canvas context and the element size are stubbed, the library is untouched). Two paths:
//   TODAY  the front chart in one session; the toggle writes sessionToggleWrite(settings, other) and the SAME chart
//          redraws in the other session (it refilters the rows of the one 5m set, as #3187's one store key does)
//   FLIP   a second chart mounted in the other session with the blob the toggle would write (the session layer's
//          `stores`), mirrored to the front's view (extMirrorFrameFor), as the hidden layer is before the press
// and asserts the chart a session flip shows is the chart today's toggle draws: the visible range (logical, counted from
// the newest bar, and in time), the locks, every series on every pane (type, pane, every data point, its options), and
// the chart's own options (the crosshair's among them). Both directions (RTH -> extended, extended -> RTH), at present,
// panned into history, and under a view lock.
//   Q1-Q6 those six cases; Q7 CONTROL: the harness tells two different charts apart (a layer prepared in the WRONG
//   session, or never mirrored off its own default frame, is caught)
// (the measurement behind extViewParity: today's toggle keeps the frame counted from the newest bar exactly, in all three)
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import fixture from '../../pages/parityBars/intraday5m.json'
import { sessionToggleWrite } from '../../utils/viewSession'
import { extMirrorFrameFor } from './doubleBuffer'

const H = vi.hoisted(() => ({ charts: [] }))
vi.mock('lightweight-charts', async (orig) => {
  const real = await orig()
  return { ...real, createChart: (...a) => { const c = real.createChart(...a); H.charts.push(c); return c } }
})
vi.mock('../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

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
  // the library's autoSize: one observation of the box's size
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb }
    observe(el) { setTimeout(() => this.cb([{ target: el, contentRect: { width: 900, height: 500 }, contentBoxSize: [{ inlineSize: 900, blockSize: 500 }], devicePixelContentBoxSize: [{ inlineSize: 900, blockSize: 500 }] }], this), 0) }
    unobserve() {} disconnect() {}
  }
})
afterEach(() => { cleanup(); H.charts.length = 0; localStorage.clear() })

const StockChart = (await import('../StockChart')).default
const frame = () => new Promise((r) => setTimeout(r, 80))
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await frame() }) }
const BARS = fixture.bars
// the widget's settings as a toggle leaves them (a full blob over the canvas); the chart's default averages and volume draw
const BASE = Object.freeze({ chartType: 'candles', preset: 'custom' })

const chartOf = (props, io) => (
  <StockChart sym="NVDA" tf="5" barsOverride={BARS} onSettingsPersist={() => {}} keepPresentOnSymbolChange viewLockKey="uct.charts.viewLock.e1"
    onDateNavApi={(a) => { io.api = a }} {...props} />
)

// options hold formatter FUNCTIONS (a new closure per chart): compared by their source; a lock's absent vertical part
// (`top` / `bottom` null or missing: no vertical lock, doubleBuffer sameLock) is one thing
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'function' ? `fn:${x.toString()}` : x)))
const lockOf = (l) => (l ? Object.fromEntries(Object.entries(l).filter(([, x]) => x != null)) : l)
/** What a member sees of a chart: its view and everything drawn. */
function snapshot(chart, api) {
  const m = api.getDateMeta()
  const ts = chart.timeScale()
  const series = []
  chart.panes().forEach((p, pi) => p.getSeries().forEach((s) => series.push({ pane: pi, type: s.seriesType(), data: s.data(), opts: plain(s.options()) })))
  const r1 = (v) => Math.round(v * 1000) / 1000
  return {
    frame: { fromRight: r1(m.frame.fromRight), toRight: r1(m.frame.toRight), locked: m.frame.locked, lock: lockOf(m.frame.lock) },
    rows: m.rows,
    time: ts.getVisibleRange(),
    series,
    options: plain(chart.options()),
  }
}

/** TODAY: the front in session `from`, a view set, then the toggle. The front's view before the press, the chart after. */
async function today(from, view) {
  const io = {}
  const s0 = sessionToggleWrite(BASE, from)
  const A = render(chartOf({ settingsOverride: s0 }, io))
  await settle()
  if (view) { act(() => io.api.restoreView(view)); await settle() }
  const before = io.api.getDateMeta()
  A.rerender(chartOf({ settingsOverride: sessionToggleWrite(s0, !from) }, io))
  await settle()
  const snap = snapshot(H.charts[0], io.api)
  A.unmount()
  return { before, snap }
}
/** FLIP: a chart mounted in `session` with the toggle's blob, mirrored to the front's view `front` (the hidden layer). */
async function flip(from, session, front, { mirror = true } = {}) {
  const io = {}
  const n = H.charts.length
  const R = render(chartOf({ settingsOverride: sessionToggleWrite(sessionToggleWrite(BASE, from), session) }, io))
  await settle()
  if (mirror) {
    const f = extMirrorFrameFor(front, io.api.getDateMeta())
    if (f) { act(() => io.api.restoreView(f)); await settle() }
  }
  const snap = snapshot(H.charts[n], io.api)
  R.unmount()
  return snap
}

const CASES = [
  ['at present', null],
  ['panned into history', { fromRight: 140, toRight: 60, locked: false, lock: null, activeRange: null }],
  ['under a view lock', { fromRight: 120, toRight: -4, locked: true, lock: { anchorFrac: 120 / 124, width: 124, tf: '5' }, activeRange: null }],
]

describe('the session flip draws what today\'s toggle draws (a real chart, a real renderer)', () => {
  let q = 0
  for (const from of [false, true]) {
    for (const [label, view] of CASES) {
      q += 1
      it(`Q${q} ${from ? 'extended -> RTH' : 'RTH -> extended'}, ${label}`, async () => {
        const t = await today(from, view)
        const f = await flip(from, !from, t.before)
        expect(t.snap.series.length, 'NON-VACUITY: candles, volume and the averages drew').toBeGreaterThanOrEqual(5)
        expect(t.snap.series.find((s) => s.type === 'Candlestick').data.length, 'NON-VACUITY: rows on screen').toBeGreaterThan(100)
        // the toggle reached the other session (the fixture's every row extended; fewer in RTH)
        if (from) expect(t.snap.rows).toBeLessThan(BARS.length)
        else expect(t.snap.rows).toBe(BARS.length)
        expect(f.frame).toEqual(t.snap.frame)
        expect(f.rows).toBe(t.snap.rows)
        expect(f.time).toEqual(t.snap.time)
        expect(f.series.map((s) => [s.pane, s.type, s.data.length])).toEqual(t.snap.series.map((s) => [s.pane, s.type, s.data.length]))
        for (let i = 0; i < t.snap.series.length; i++) {
          expect(f.series[i].data, `series ${i} (${t.snap.series[i].type}) values`).toEqual(t.snap.series[i].data)
          expect(f.series[i].opts, `series ${i} (${t.snap.series[i].type}) options`).toEqual(t.snap.series[i].opts)
        }
        expect(f.options, 'the chart options (crosshair, layout, scales)').toEqual(t.snap.options)
      }, 30000)
    }
  }

  it('Q7 CONTROL: the harness tells different charts apart (the wrong session; never mirrored off its default frame)', async () => {
    const t = await today(false, CASES[1][1])
    const wrong = await flip(false, false, t.before)
    expect(wrong.rows, 'a layer left in the session the press leaves').not.toBe(t.snap.rows)
    const unmirrored = await flip(false, true, t.before, { mirror: false })
    expect(unmirrored.frame, 'a layer never mirrored to the front view').not.toEqual(t.snap.frame)
  }, 30000)
})
