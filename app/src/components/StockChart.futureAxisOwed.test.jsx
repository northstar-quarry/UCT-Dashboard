// ⭐⭐ (2026-12-22, look-the-same (c)) BARS THAT ARRIVE AFTER THE CHART MOUNTED WRITE ITS FUTURE AXIS ON EVERY RUN. The chart
// is made by the first `updateChart` pass that has bars, and the effect that writes the hidden future-axis line
// (`_applyFutureWs`) is declared above it: on the commit where the bars land it ran FIRST, found no chart and returned, and
// the axis landed only when a metadata answer re-called it later. /r/chart?fixedbars= (its fixture lands after mount)
// flipped by one series (2,329 px) between runs, so the draws rail could not sign an exact count.
//   F1 bars after mount, no metadata ever lands: the future-axis line holds its 40 daily places past the newest bar
//   F2 the debt is paid once: a later pass over new bars of the same day writes the axis no more
//   F3 CONTROL bars in hand at mount: the same axis
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const lw = vi.hoisted(() => ({ created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0, ranges: [], series: [] }))
const loops = vi.hoisted(() => [])
vi.mock('./chart/adaptiveFrameLoop', async (orig) => {
  const m = await orig()
  return { ...m, createAdaptiveFrameLoop: (o) => { loops.push(o); return m.createAdaptiveFrameLoop(o) } }
})
// the chart's live subscriptions: every subscribe* adds the handler, its unsubscribe* removes it
const track = vi.hoisted(() => (obj) => {
  for (const k of Object.keys(obj)) {
    const m = /^(un)?subscribe(.+)$/.exec(k)
    if (!m) continue
    obj[k] = (fn) => { const s = lw.subs.get(m[2]) || new Set(); lw.subs.set(m[2], s); if (m[1]) s.delete(fn); else s.add(fn) }
  }
  return obj
})

vi.mock('lightweight-charts', () => {
  const makeSeries = (options) => {
  const s = {
    __options: { ...(options || {}) }, __data: [],
    setData: (d) => { lw.setData++; s.__writes = (s.__writes || 0) + 1; s.__data = [...(d || [])] }, update: (p) => { if (p) s.__data = [...s.__data, p] }, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    dataByIndex: () => { lw.reads++; return null }, getPane: () => { lw.reads++; return { getHeight: () => 300, paneIndex: () => 0 } },
    barsInLogicalRange: () => null, data: () => { lw.reads++; return [] }, seriesType: () => 'Candlestick',
  }
  lw.series.push(s)
  return s
  }
  // Same surface as the smoke harness, except timeScale() is a STABLE object whose
  // setVisibleLogicalRange forwards to the test spy (the smoke version is a no-op).
  const timeScale = track({
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => {
      lw.last = r
      lw.ranges.push({ from: r.from, to: r.to })
    },
    getVisibleLogicalRange: () => { lw.reads++; return lw.last },
    setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
    unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
    resetTimeScale: () => {}, options: () => ({}), width: () => 600,
    // Extra surface the overlay children (ChartVLineOverlay et al.) touch — they only
    // mount once there are bars, so the smoke harness never needed these.
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0,
    timeToIndex: () => 0, height: () => 40, scrollPosition: () => 0,
  })
  const chart = track({
    addSeries: (_c, o) => makeSeries(o), addCandlestickSeries: (o) => makeSeries(o), addHistogramSeries: (o) => makeSeries(o),
    addLineSeries: (o) => makeSeries(o), addAreaSeries: (o) => makeSeries(o), addBarSeries: (o) => makeSeries(o),
    removeSeries: () => {}, applyOptions: (o) => { if (o && 'autoSize' in o) lw.autoSize.push(o.autoSize) }, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: (w, h, f) => { lw.resize.push([w, h, f]) }, remove: () => { lw.removed++ }, takeScreenshot: () => document.createElement('canvas'),
  })
  return {
    createChart: (container) => {
      lw.created++
      const el = document.createElement('div')   // the library's own element, inside the container
      container?.appendChild?.(el)
      chart.chartElement = () => el
      return chart
    },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, createSeriesMarkers: () => ({ setMarkers: () => {} }),
    // Beyond the smoke harness: these are only reached once REAL bars flow through
    // the paint path (the smoke tests render with no bars, so they never touch them).
    BaselineSeries: {}, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
  }
})

// Realtime feeds open EventSource/WS — jsdom has neither. Neutralize them.
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
// A deep hook (useJ2ChartMarkers → useWatchlistAlerts) needs AuthProvider; stub it.
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// jsdom has no IndexedDB; the bars cache layer would otherwise swallow the fetch.
vi.mock('../utils/barsIDB', () => ({
  idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b,
}))


const weekdays = (fromIso, toIso) => {
  const out = []
  for (let ms = Date.parse(`${fromIso}T00:00:00Z`); ms <= Date.parse(`${toIso}T00:00:00Z`); ms += 86400000) {
    const d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6) out.push(new Date(ms).toISOString().slice(0, 10))
  }
  return out
}
const BARS = weekdays('2025-01-02', '2025-12-31').map((t, i) => ({ t, o: 10 + (i % 7), h: 12 + (i % 7), l: 9 + (i % 7), c: 11 + (i % 7), v: 1000 + i }))

beforeEach(() => {
  cleanup()
  Object.assign(lw, { created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0, ranges: [], series: [] })
  loops.length = 0
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))   // no metadata EVER lands: nothing can re-call the axis
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const { default: StockChart } = await import('./StockChart')
const futureAxis = () => lw.series.filter((s) => s.__options.priceScaleId === '' && s.__options.color === 'rgba(0,0,0,0)')
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }

describe('the future axis of a chart whose bars arrive after it mounted', () => {
  it('F1+F2 the axis holds its places past the newest bar, and is written once', async () => {
    const view = render(<StockChart sym="AAA" tf="D" chartId="fws" barsOverride={null} barsOverridePending />)
    await settle()
    view.rerender(<StockChart sym="AAA" tf="D" chartId="fws" barsOverride={BARS} />)
    await settle()
    const fa = futureAxis()
    expect(fa).toHaveLength(1)
    expect(fa[0].__data.length).toBe(40)
    expect(fa[0].__data[0].time > BARS[BARS.length - 1].t).toBe(true)
    expect(fa[0].__writes).toBe(1)
    const pass = lw.setData
    view.rerender(<StockChart sym="AAA" tf="D" chartId="fws" barsOverride={BARS.map((x) => ({ ...x, v: x.v + 1 }))} />)
    await settle()
    expect(lw.setData).toBeGreaterThan(pass)                  // a real second pass ran
    expect(futureAxis()).toHaveLength(1)
    expect(futureAxis()[0].__writes).toBe(1)                  // ...and wrote the axis no more
  })

  it('F3 CONTROL bars in hand at mount: the same axis', async () => {
    render(<StockChart sym="AAA" tf="D" chartId="fws" barsOverride={BARS} />)
    await settle()
    expect(futureAxis()).toHaveLength(1)
    expect(futureAxis()[0].__data.length).toBe(40)
  })
})
