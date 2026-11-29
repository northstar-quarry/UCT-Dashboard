// ⛔⛔ (2026-11-29, cloud dated A/B 46209241352: VISIBLE_CHANGE on 48/48 dated D switches, both sides) THE FRAME THE
// LIBRARY DRAWS, not the calls the chart makes. A dated switch showed the PREVIOUS view's right margin on the new series
// (CNCK first drawn at logical 1150.9..1282.5 = NICM's frame measured from the right), then its earliest bars two frames
// later (-0.08..131.5): a time shift and a price rescale 29-64 ms after it was shown. Every jsdom rail was green because
// its fake applied setVisibleLogicalRange at once and ignored scrollToPosition.
//
// lightweight-charts does neither: it QUEUES both (InvalidateMask: ApplyRange, then ApplyRightOffset) and applies them,
// in order, at its next draw; and right after setData it reports the view re-based on the new axis (the old right
// offset kept). updateChart's RESTATE step (a frame as a distance from the newest bar, scrollToPosition) restates the
// frame its pass set through `_setFrame`; the date's anchor frame did not go through it, so the restate read the
// re-based range back and queued the OLD right offset after the anchor's range: the draw kept the anchor's width at the
// previous view's margin. The anchor's re-assert (a frame later) put it right.
//
// This file's fake models exactly that queue (setVisibleLogicalRange and scrollToPosition queue; a draw per animation
// frame applies them in order; setData re-bases the reported view, keeping its right offset), and checks the FIRST
// frame the library draws after each dated switch.
//   P1 a symbol listed after the date: its earliest bars in the first drawn frame
//   P2 a symbol that holds the date: the date's frame in the first drawn frame
//   P3 back from an earliest frame to a symbol that holds the date: likewise
//   P0 (non-vacuity) the model reproduces the defect class: a raw scrollToPosition queued after a range wins the draw
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

const lw = vi.hoisted(() => ({
  series: [], pending: [], ro: 0, width: 120, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0,
}))
const track = vi.hoisted(() => (obj) => {
  for (const k of Object.keys(obj)) {
    if (/^(un)?subscribe/.test(k)) obj[k] = () => {}
  }
  return obj
})

vi.mock('lightweight-charts', () => {
  const axisLen = () => Math.max(0, ...lw.series.map((s) => s.rows.length))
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
      setData: (d) => { s.rows = Array.isArray(d) ? d : []; lw.axisLen = axisLen(); invalidate() },
      update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      dataByIndex: (i) => s.rows[i] ?? null, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      barsInLogicalRange: () => null, data: () => s.rows, seriesType: () => 'Candlestick',
    }
    lw.series.push(s)
    return api
  }
  const timeKey = (t) => (t && typeof t === 'object' ? `${t.year}-${t.month}-${t.day}` : String(t))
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
const AAA = dailyOf('2005-01-03', '2007-12-31')
const BBB = dailyOf('2004-06-01', '2008-06-30')
const LATE = dailyOf('2010-01-04', '2012-12-31')   // listed after the date: no bar at 2006
// ...with a history of another length than the symbol before it (equal counts re-base to the same numbers: no restate)
const LATE5 = dailyOf('2010-01-04', '2014-12-31')
const idxOn = (bars, iso) => { let k = -1; const end = Date.parse(`${iso}T23:59:59Z`); bars.forEach((b, i) => { if (Date.parse(`${b.t}T00:00:00Z`) <= end) k = i }); return k }
const W = 120
const atDate = (bars) => { const to = idxOn(bars, '2006-01-03') + 0.5; return { from: to - W, to } }
const EARLIEST = { from: -0.5, to: W - 0.5 }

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
  Object.assign(lw, { series: [], pending: [], ro: 0, width: 120, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0 })
  rafs = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { rafs.push(cb); return rafs.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const { default: StockChart } = await import('./StockChart')
const Chart = ({ sym, bars }) => (
  <StockChart sym={sym} tf="D" chartId="view-date-paint" barsOverride={bars} keepPresentOnSymbolChange
    anchorDate="2006-01-03" anchorWidth={W} hideAnchorMarker onAnchorRelease={() => {}} />
)
const near = (r, w) => !!r && Math.abs(r.from - w.from) < 1e-6 && Math.abs(r.to - w.to) < 1e-6
/** The first frame the library draws after `mark` that holds the new series (its axis), and every one after it. */
const drawnSince = (mark) => lw.drawn.slice(mark)

describe('StockChart at a date: the FIRST frame the library draws after a switch (lightweight-charts queue model)', () => {
  it('P0 non-vacuity: the model lets a right offset queued after a range move the drawn frame', async () => {
    const view = render(<Chart sym="AAA" bars={AAA} />)
    await pump(4)
    expect(near(lw.drawn[lw.drawn.length - 1], atDate(AAA)), `AAA at the date: ${JSON.stringify(lw.drawn.slice(-3))}`).toBe(true)
    // what the defect did: a range, then a raw right offset read off the re-based view
    const { createChart } = await import('lightweight-charts')
    const ts = createChart(document.createElement('div')).timeScale()
    ts.setVisibleLogicalRange(EARLIEST)
    ts.scrollToPosition(lw.ro)
    const mark = lw.drawn.length
    await pump(1)
    expect(near(lw.drawn[mark], EARLIEST)).toBe(false)
    view.unmount()
  })
  for (const [label, from, to, want] of [
    ['P1 a symbol listed after the date: its earliest bars', ['AAA', AAA], ['LATE5', LATE5], () => EARLIEST],
    ['P2 a symbol that holds the date: the date', ['AAA', AAA], ['BBB', BBB], () => atDate(BBB)],
    ['P3 from an earliest frame back to a symbol that holds the date: the date', ['LATE', LATE], ['BBB', BBB], () => atDate(BBB)],
  ]) {
    it(`${label}, in the first frame drawn and every one after`, async () => {
      const view = render(<Chart sym={from[0]} bars={from[1]} />)
      await pump(6)
      const mark = lw.drawn.length
      view.rerender(<Chart sym={to[0]} bars={to[1]} />)
      await pump(6)
      const after = drawnSince(mark)
      expect(after.length, 'non-vacuity: the switch drew').toBeGreaterThan(0)
      const w = want()
      for (const r of after) expect(near(r, w), `every drawn frame at ${JSON.stringify(w)}; drawn: ${JSON.stringify(after)}`).toBe(true)
      view.unmount()
    })
  }
})
