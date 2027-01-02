// ⛔⛔ (2027-01-02, found while eight charts were loaded 16 times over: a 15m and a 1m chart opened with 52 candles instead of 78
// and 390) THE VIEW A CHART OPENS WITH IS THE ONE IT ASKED FOR, ALSO WHEN ITS NEXT ROWS COME BEFORE THE LIBRARY HAS DRAWN.
//
// lightweight-charts queues `setVisibleLogicalRange` for its next draw and reports the view BEFORE it until then. A chart's
// rows arrive in phases (a saved copy, then the server's answer, then the older history), each a pass of its own. When the
// second one ran before the first one was drawn, the pass read the library's own start view (6 px a candle over the whole
// box, no price column yet) as "the member's view" and kept THAT through the new rows: the chart stayed zoomed in, and kept
// that width through every later switch of the ticker (the width is carried) until the page was loaded again or the view reset.
// Cure: what was asked and is not drawn yet is the view (`window.askedView`, chart/windowedChart.js).
//
// This file's fake is StockChart.viewDatePaint.test's: a range and a position queue, a draw per animation frame applies
// them in order, setData re-bases the reported view.
//   F0 (non-vacuity) the model reports the library's own view until it draws
//   F1 the longer history before the first draw: the opening view, in the first drawn frame and in every one after
//   F2 the same number of rows before the first draw: likewise, also when the library's start view has a wider right margin (F2b: the
//      net that puts a drifted newest candle back judged, and kept, that view)
//   F3 three phases before the first draw: likewise
//   F4 (control) the longer history after the first draw: as before
//   F5 another ticker before the first draw: the opening width is the one that is carried
//   F9 newer candles that join before the first draw (an append, no frame of its own), then the older history: the opening view, its newest
//      candle as far from the right edge as ever (F9b: as many rows, six of them newer)
//   F10 the same under a saved view (no net puts the newest candle back there)
//   F8 each of those passes restates its frame as a distance from the newest bar, as before (an axis that gained points in between)
//   F6 a view the member moved (drawn) is still what a later phase keeps
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const lw = vi.hoisted(() => ({
  series: [], pending: [], ro: 0, width: 58, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0,
}))
const track = vi.hoisted(() => (obj) => {
  for (const k of Object.keys(obj)) {
    if (/^(un)?subscribe/.test(k)) obj[k] = () => {}
  }
  return obj
})

vi.mock('lightweight-charts', () => {
  const axisLen = () => Math.max(0, ...lw.series.map((s) => s.rows.length))
  const timeKey = (t) => (t && typeof t === 'object' ? `${t.year}-${t.month}-${t.day}` : String(t))
  const view = () => { const to = lw.axisLen - 1 + lw.ro; return { from: to - lw.width, to } }
  // the library's draw: one per animation frame in which something was invalidated; the queue applied in order
  const draw = () => {
    lw.drawQueued = false
    for (const [kind, v] of lw.pending.splice(0)) {
      if (kind === 'range') { lw.width = v.to - v.from; lw.ro = v.to - (lw.axisLen - 1) } else lw.ro = v
    }
    lw.drawn.push(view())
  }
  const invalidate = () => {
    if (lw.drawQueued) return
    lw.drawQueued = true
    lw.frames.push(draw)
  }
  const longest = () => lw.series.reduce((a, s) => (s.rows.length > (a?.rows.length || 0) ? s : a), null)
  const makeSeries = () => {
    const s = { rows: [] }
    const api = {
      // the axis re-bases at once (the old right offset kept): what getVisibleLogicalRange reports mid-pass
      setData: (d) => { s.rows = Array.isArray(d) ? d.slice() : []; lw.axisLen = axisLen(); invalidate() },
      update: (p) => {
        const n = s.rows.length, same = n > 0 && timeKey(s.rows[n - 1].time) === timeKey(p.time)
        if (same) s.rows[n - 1] = p; else s.rows.push(p)
        lw.axisLen = axisLen(); invalidate()
      },
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      dataByIndex: (i) => s.rows[i] ?? null, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      barsInLogicalRange: () => null, data: () => s.rows, seriesType: () => 'Candlestick',
    }
    lw.series.push(s)
    return api
  }
  const timeScale = track({
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => { lw.pending.push(['range', { from: r.from, to: r.to }]); invalidate() },
    getVisibleLogicalRange: () => (lw.axisLen > 0 ? view() : null),
    scrollPosition: () => lw.ro,
    scrollToPosition: (o) => { lw.pending.push(['ro', o]); invalidate() },
    timeToIndex: (t) => { const s = longest(); if (!s) return null; const k = timeKey(t); const i = s.rows.findIndex((r) => timeKey(r.time) === k); return i >= 0 ? i : null },
    setVisibleRange: () => {}, subscribeVisibleLogicalRangeChange: () => {}, unsubscribeVisibleLogicalRangeChange: () => {},
    timeToCoordinate: () => 0, coordinateToTime: () => null, resetTimeScale: () => {}, options: () => ({ barSpacing: 6, rightOffset: 0 }), width: () => 600,
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0, height: () => 40, scrollToRealTime: () => {},
  })
  const chart = track({
    addSeries: makeSeries, addCandlestickSeries: makeSeries, addHistogramSeries: makeSeries,
    addLineSeries: makeSeries, addAreaSeries: makeSeries, addBarSeries: makeSeries,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  })
  return {
    createChart: (container) => {
      lw.created++
      const el = document.createElement('div')
      container?.appendChild?.(el)
      chart.chartElement = () => el
      return chart
    },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, createSeriesMarkers: () => ({ setMarkers: () => {} }),
    BaselineSeries: {}, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
  }
})

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../utils/barsIDB', () => ({ idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b }))

const weekdays = (fromIso, toIso) => {
  const out = []
  for (let ms = Date.parse(`${fromIso}T00:00:00Z`); ms <= Date.parse(`${toIso}T00:00:00Z`); ms += 86400000) {
    const d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6) out.push(new Date(ms).toISOString().slice(0, 10))
  }
  return out
}
const dailyOf = (fromIso, toIso) => weekdays(fromIso, toIso).map((t, i) => ({ t, o: 10 + (i % 50), h: 11 + (i % 50), l: 9 + (i % 50), c: 10.5 + (i % 50), v: 1000 + i }))
const LONG = dailyOf('2005-01-03', '2014-12-31')
const SHORT = LONG.slice(-600)          // (the first phase: the newest 600 rows)
const MID = LONG.slice(-1500)
const SAME = SHORT.map((b) => ({ ...b, v: b.v + 1 }))   // (as many rows, another answer)
const OTHER = dailyOf('2008-01-02', '2014-12-31')
const LONG6 = dailyOf('2005-01-03', '2015-01-08')       // (the same rows and 6 newer candles)
const SHORT6 = LONG6.slice(-606)                          // (the first phase's rows and the 6)
const SAME6 = LONG6.slice(-600)                           // (as many rows, 6 of them newer)

// the page's animation frames, pumped by hand: the library's draw and the chart's own frame callbacks, in the order queued
let rafs = []
const pump = async (n = 1) => {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      const q = lw.frames.splice(0).concat(rafs.splice(0))
      for (const cb of q) { try { cb(performance.now()) } catch { /* a callback's own */ } }
    })
  }
}

beforeEach(() => {
  cleanup()
  Object.assign(lw, { series: [], pending: [], ro: 0, width: 58, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0 })
  rafs = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { rafs.push(cb); return rafs.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const { default: StockChart } = await import('./StockChart')
const LOCK = 'uct.charts.viewLock.first-view-kept'
const Chart = ({ sym = 'AAA', bars, locked = false }) => (
  <StockChart sym={sym} tf="D" chartId="first-view-kept" barsOverride={bars} keepPresentOnSymbolChange viewLockKey={locked ? LOCK : null} />
)
/** A drawn view as the member sees it: how many candles wide, and how far the newest candle stands from the right edge. */
const seen = (r, rows) => ({ wide: Math.round((r.to - r.from) * 100) / 100, right: Math.round((r.to - (rows.length - 1)) * 100) / 100 })
/** The view the chart opens with when its whole answer is there at once. */
const openingView = async (bars, locked = false) => {
  const view = render(<Chart bars={bars} locked={locked} />)
  await pump(6)
  const out = seen(lw.drawn[lw.drawn.length - 1], bars)
  view.unmount()
  Object.assign(lw, { series: [], pending: [], ro: 0, width: 58, axisLen: 0, drawn: [], frames: [], drawQueued: false })
  rafs = []
  return out
}

describe('StockChart opens with the view it asked for (lightweight-charts queue model)', () => {
  it('F0 non-vacuity: until it draws, the model reports the library\'s own view, not the asked one', async () => {
    const want = await openingView(LONG)
    expect(want.wide).toBeGreaterThan(62)                       // (the opening view is not the model's 58 candles)
    const view = render(<Chart bars={SHORT} />)
    const { createChart } = await import('lightweight-charts')
    const ts = createChart(document.createElement('div')).timeScale()
    expect(seen(ts.getVisibleLogicalRange(), SHORT).wide).toBe(58)
    await pump(1)
    expect(seen(ts.getVisibleLogicalRange(), SHORT)).toEqual(want)
    view.unmount()
  })
  for (const [label, phases, between, model] of [
    ['F1 the longer history before the first draw', [SHORT, LONG], 0],
    ['F2 as many rows, another answer, before the first draw', [SHORT, SAME], 0],
    ['F2b likewise, the library\'s start view with a right margin wider than the chart\'s own', [SHORT, SAME], 0, { ro: 11 }],
    ['F3 three phases before the first draw', [SHORT, MID, LONG], 0],
    ['F4 control: the longer history after the first draw', [SHORT, LONG], 1],
    ['F9 six newer candles, then the older history, before the first draw', [SHORT, SHORT6, LONG6], 0],
    ['F9b as many rows, six of them newer, then the older history, before the first draw', [SHORT, SAME6, LONG6], 0],
  ]) {
    it(`${label}: the opening view, in every drawn frame`, async () => {
      const last = phases[phases.length - 1]
      const want = await openingView(last)
      Object.assign(lw, model || {})
      const view = render(<Chart bars={phases[0]} />)
      for (const rows of phases.slice(1)) { if (between) await pump(between); view.rerender(<Chart bars={rows} />) }
      const mark = lw.drawn.length
      await pump(6)
      const after = lw.drawn.slice(mark)
      expect(after.length, 'non-vacuity: it drew').toBeGreaterThan(0)
      for (const r of after) expect(seen(r, last)).toEqual(want)
      view.unmount()
    })
  }
  it('F10 a saved view (the lock), newer candles and the older history before the first draw: the saved view, its newest candle where the member had it', async () => {
    const save = () => localStorage.setItem(LOCK, JSON.stringify({ anchorFrac: 0.8, width: 50, tf: 'D', hLocked: true }))
    save()
    const want = await openingView(LONG6, true)
    expect(want).toEqual({ wide: 50, right: 10 })
    for (const phases of [[SHORT, SHORT6, LONG6], [SHORT, SAME6, LONG6], [SHORT, LONG6]]) {
      save()
      const view = render(<Chart bars={phases[0]} locked />)
      for (const rows of phases.slice(1)) view.rerender(<Chart bars={rows} locked />)
      const mark = lw.drawn.length
      await pump(6)
      const after = lw.drawn.slice(mark)
      expect(after.length).toBeGreaterThan(0)
      for (const r of after) expect(seen(r, LONG6)).toEqual(want)
      view.unmount()
      Object.assign(lw, { series: [], pending: [], ro: 0, width: 58, axisLen: 0, drawn: [], frames: [], drawQueued: false })
      rafs = []
    }
  })
  it('F8 a second pass that frames before the first draw says its frame as a distance from the newest bar too', async () => {
    const view = render(<Chart bars={SHORT} />)
    expect(lw.pending.map((p) => p[0]).slice(-2), 'the first pass: a range, then its restate').toEqual(['range', 'ro'])
    const before = lw.pending.length
    view.rerender(<Chart bars={LONG} />)
    expect(lw.pending.length, 'non-vacuity: the second pass framed').toBeGreaterThan(before)
    expect(lw.pending.map((p) => p[0]).slice(-2)).toEqual(['range', 'ro'])
    view.unmount()
  })
  it('F5 another ticker before the first draw: the opening width is carried to it', async () => {
    const want = await openingView(OTHER)
    const view = render(<Chart bars={SHORT} />)
    view.rerender(<Chart sym="BBB" bars={OTHER} />)
    const mark = lw.drawn.length
    await pump(6)
    const after = lw.drawn.slice(mark)
    expect(after.length).toBeGreaterThan(0)
    for (const r of after) expect(seen(r, OTHER).wide).toBeCloseTo(want.wide, 1)
    view.unmount()
  })
  it('F6 a drawn view of the member\'s own is what a later phase keeps', async () => {
    const view = render(<Chart bars={SHORT} />)
    await pump(6)
    Object.assign(lw, { width: 200, ro: -40 })                  // (the library's own drag: applied at once, drawn)
    const { createChart } = await import('lightweight-charts')
    const moved = seen(createChart(document.createElement('div')).timeScale().getVisibleLogicalRange(), SHORT)
    view.rerender(<Chart bars={LONG} />)
    await pump(6)
    expect(moved.wide).toBe(200)
    expect(seen(lw.drawn[lw.drawn.length - 1], LONG)).toEqual(moved)
    view.unmount()
  })
})
