// ⚡ (2026-12-02, cloud rig 46990435020) A PASS THAT CHANGES NOTHING DRAWS NOTHING — on a REAL StockChart drawing into a
// REAL lightweight-charts 5.2 (jsdom; only the canvas context and the element size are stubbed, the library untouched).
// The rig measured ~153 ms per timeframe press (owner board, 4x) in the chart's frames, most of it after the press showed:
// every StockChart pass re-handed the library its whole option set (chart, scales, series colours), the watermark and
// the swing / prior-day / zone primitives their options, and the averages' newest point, and each of those is a FULL
// invalidation in lightweight-charts (every pane, both axes, the axis-width measure). Master, on a re-render whose only
// change is a new-but-equal settings object: 1 chart applyOptions and 1,828 canvas calls. Now: none and none.
//   N1  the equal pass writes nothing and draws nothing
//   N2-N5  CONTROLS, one per kind of real change, each applied and drawn in the SAME pass: timeframe, symbol, settings,
//          theme (so "nothing" above is not a chart that stopped listening)
//   N6  RE-ASSERTION (as master): the member or the library moves a scale / the crosshair outside the chart's pass
//       (`chart/optionsCovered.js` compares with the library's LIVE options, never with what was applied last), and the
//       next equal pass puts the chart's own values back exactly as master's unconditional apply did
// Unit rails for the compare itself: chart/optionsCovered.test.js.
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import fixture from '../../pages/parityBars/intraday5m.json'

const H = vi.hoisted(() => ({ charts: [], draws: [] }))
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
      return (...a) => { H.draws.push(k) }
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
const SET = Object.freeze({ chartType: 'candles', preset: 'custom' })
const noop = () => {}

/** One chart, rendered with `props`; `again(next)` re-renders it and settles; counts are reset just before. */
async function mount(props) {
  const io = {}
  const onD = (a) => { io.api = a }
  const el = (p) => <StockChart sym="NVDA" tf="5" barsOverride={BARS} onSettingsPersist={noop} keepPresentOnSymbolChange onDateNavApi={onD} settingsOverride={{ ...SET }} {...p} />
  const R = render(el(props))
  await settle()
  const chart = H.charts[H.charts.length - 1]
  const ao = vi.spyOn(chart, 'applyOptions')
  return {
    chart, io, ao,
    async again(next) {
      H.draws.length = 0; ao.mockClear()
      R.rerender(el({ ...props, ...next }))
      await settle()
      return { draws: H.draws.length, applies: ao.mock.calls.length }
    },
  }
}
const candlesOf = (chart) => chart.panes()[0].getSeries().find((s) => s.seriesType() === 'Candlestick')

describe('a pass that changes nothing draws nothing (rig 46990435020)', () => {
  it('N1 an equal pass (a new settings object with the same values) hands the library nothing and draws nothing', async () => {
    const c = await mount({})
    const r = await c.again({ settingsOverride: { ...SET } })
    expect(r.applies).toBe(0)
    expect(r.draws).toBe(0)
  })

  it('N2 CONTROL: a timeframe change draws in the same pass', async () => {
    const c = await mount({})
    const r = await c.again({ tf: '15' })
    expect(r.draws).toBeGreaterThan(0)
  })

  it('N3 CONTROL: a symbol change hands the new bars and draws in the same pass', async () => {
    const c = await mount({})
    const fewer = BARS.slice(0, BARS.length - 40)
    const before = candlesOf(c.chart).data().length
    const r = await c.again({ sym: 'AAPL', barsOverride: fewer })
    expect(r.draws).toBeGreaterThan(0)
    expect(candlesOf(c.chart).data().length).not.toBe(before)
  })

  it('N4 CONTROL: a settings change (the candle colours) reaches the series and draws in the same pass', async () => {
    const c = await mount({ userCandleColors: true })
    const up0 = candlesOf(c.chart).options().upColor
    const r = await c.again({ settingsOverride: { ...SET, candles: { upColor: '#123456', downColor: '#654321' } } })
    expect(r.draws).toBeGreaterThan(0)
    expect(candlesOf(c.chart).options().upColor).not.toBe(up0)
    expect(candlesOf(c.chart).options().downColor).toBe('#654321')
  })

  it('N5 CONTROL: a theme change reaches the chart options and draws in the same pass', async () => {
    const c = await mount({})
    const bg0 = JSON.stringify(c.chart.options().layout.background)
    const r = await c.again({ canvasTheme: 'sunrise' })
    expect(r.applies).toBeGreaterThan(0)
    expect(r.draws).toBeGreaterThan(0)
    expect(JSON.stringify(c.chart.options().layout.background)).not.toBe(bg0)
  })

  it('N7 WRONG CHART: a newest point that turns undrawable (volume NaN) becomes whitespace in the library, never the old bar', async () => {
    const c = await mount({})
    const vol = () => c.chart.panes().flatMap((p) => p.getSeries()).find((x) => x.seriesType() === 'Histogram')
    const last = BARS[BARS.length - 1]
    const lib0 = vol().data().at(-1)
    expect(lib0.value, 'non-vacuity: the newest volume bar is drawn').toBe(last.v)
    await c.again({ barsOverride: [...BARS.slice(0, -1), { ...last, v: NaN }] })
    // (the library's `data()` leaves whitespace rows out: the newest slot holds no drawn row at all)
    const at = vol().data().find((p) => p.time === lib0.time)
    expect(at?.value, 'the newest slot no longer draws the old volume').toBeUndefined()
    expect(vol().data().at(-1).value, 'non-vacuity: the bars before it are still drawn').toBe(BARS[BARS.length - 2].v)
  })

  it('N6 RE-ASSERTION as master: a scale or crosshair the library moved outside the pass is put back by the next equal pass', async () => {
    const c = await mount({})
    const ps = c.chart.priceScale('right')
    const held = JSON.parse(JSON.stringify({ ps: ps.options(), cross: c.chart.options().crosshair.mode }))
    // what a price-axis drag / an autoscale toggle / another code path does: the LIBRARY's state moves, not the app's
    ps.applyOptions({ autoScale: false, scaleMargins: { top: 0.41, bottom: 0.37 } })
    c.chart.applyOptions({ crosshair: { mode: held.cross === 0 ? 1 : 0 } })
    expect(ps.options().autoScale).toBe(false)
    const r = await c.again({ settingsOverride: { ...SET } })
    expect(r.applies).toBeGreaterThan(0)
    // the chart never names `autoScale` in its pass, so master's apply left a member's autoscale-off alone, and so does this
    // (measured on master's files: false after the pass); the margins and the crosshair mode it DOES name are put back
    expect(ps.options().autoScale).toBe(false)
    expect(ps.options().scaleMargins).toEqual(held.ps.scaleMargins)
    expect(c.chart.options().crosshair.mode).toBe(held.cross)
  })
})
