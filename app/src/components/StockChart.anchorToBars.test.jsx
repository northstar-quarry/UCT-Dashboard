// ⛔ (review of #3081: mutant DS3 survived) THE DATE BOX'S ANCHOR REACHES THE BARS HOOK. A D/W/M chart at a date is never
// painted short of it (useBarSnapshotBars `anchorDate`, the dated-short refusal); StockChart hands it the date only in the
// date box's mode (anchorWidth) and never under a replay cutoff. Driven through the real StockChart with the store's
// hook (BARSTORE on), its arguments read.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act, waitFor, fireEvent } from '@testing-library/react'

const lw = vi.hoisted(() => ({ created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0, ranges: [] }))
// every adaptive frame loop made under the chart, with the options it was made with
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
  const series = {
    setData: () => { lw.setData++ }, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    dataByIndex: () => { lw.reads++; return null }, getPane: () => { lw.reads++; return { getHeight: () => 300, paneIndex: () => 0 } },
    barsInLogicalRange: () => null, data: () => { lw.reads++; return [] }, seriesType: () => 'Candlestick',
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
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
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
vi.mock('../utils/barsIDB', async (orig) => ({
  ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {}, mergeDelta: (_a, b) => b,
}))

// ── fixtures: weekday daily bars (YYYY-MM-DD) and a few sessions of 15m bars (epoch seconds, 9:30-16:00 ET) ──
const weekdays = (fromIso, toIso) => {
  const out = []
  for (let ms = Date.parse(`${fromIso}T00:00:00Z`); ms <= Date.parse(`${toIso}T00:00:00Z`); ms += 86400000) {
    const d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6) out.push(new Date(ms).toISOString().slice(0, 10))
  }
  return out
}
const dailyOf = (fromIso, toIso) => weekdays(fromIso, toIso).map((t, i) => ({ t, o: 10 + (i % 50), h: 11 + (i % 50), l: 9 + (i % 50), c: 10.5 + (i % 50), v: 1000 + i }))
const quarterHoursOf = (fromIso, toIso) => {
  const out = []
  for (const day of weekdays(fromIso, toIso)) {
    const open = Date.parse(`${day}T14:30:00Z`) / 1000
    for (let k = 0; k < 26; k++) out.push({ t: open + k * 900, o: 50, h: 51, l: 49, c: 50.5, v: 100 })
  }
  return out
}
const AAA = dailyOf('2005-01-03', '2007-12-31')
const BBB = dailyOf('2004-06-01', '2008-06-30')
const LATE = dailyOf('2010-01-04', '2012-12-31')   // listed after the date: no bar at 2006
const Q15 = quarterHoursOf('2005-12-27', '2006-01-10')
const idxOn = (bars, iso) => { let k = -1; const end = Date.parse(`${iso}T23:59:59Z`); bars.forEach((b, i) => { const ms = typeof b.t === 'number' ? b.t * 1000 : Date.parse(`${b.t}T00:00:00Z`); if (ms <= end) k = i }); return k }

beforeEach(() => {
  cleanup()
  Object.assign(lw, { created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0, ranges: [] })
  loops.length = 0
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const seen = vi.hoisted(() => [])
vi.mock('./chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('./chart/useBarSnapshotBars', async (orig) => {
  const m = await orig()
  return { ...m, useBarSnapshotBars: (p) => { seen.push({ anchorDate: p.anchorDate ?? null, tf: p.resolvedTf }); return m.useBarSnapshotBars(p) } }
})

const { default: StockChart } = await import('./StockChart')

const D = dailyOf('2005-01-03', '2007-12-31')
const last = () => seen[seen.length - 1]

describe('StockChart hands the date box anchor to the bars hook', () => {
  it('A1 in the date box mode (anchorDate + anchorWidth): the hook gets the date', async () => {
    const view = render(<StockChart sym="AAA" tf="D" chartId="a1" barsOverride={D} keepPresentOnSymbolChange anchorDate="2006-01-03" anchorWidth={120} hideAnchorMarker />)
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(last().anchorDate).toBe('2006-01-03')
    view.unmount()
  })
  it('A2 CONTROL: an anchorDate with no date-box width (the Desk marker), or under a replay cutoff: no date', async () => {
    seen.length = 0
    const v1 = render(<StockChart sym="AAA" tf="D" chartId="a2" barsOverride={D} anchorDate="2006-01-03" />)
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(last().anchorDate).toBe(null)
    v1.unmount()
    seen.length = 0
    const v2 = render(<StockChart sym="AAA" tf="D" chartId="a3" barsOverride={D} anchorDate="2006-01-03" anchorWidth={120} replayCutoff="2007-06-01" />)
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(last().anchorDate).toBe(null)
    v2.unmount()
  })
})
