// ⚡⚡ (2027-01-01, `uct.press.dateSwap`) THE REAL CHART PREPARED HIDDEN AT A DATE IS THE CHART THAT WENT THERE. Enter on a typed date
// shows a hidden chart that held the next ticker and was then given the front's ticker at that date (useDoubleBuffer
// `dateDraft`). Here the real StockChart walks both roads over the library's queue model (the double of
// StockChart.viewDatePaint): what it drew last, the candle at its right edge, and the double buffer's own proof.
//   R1 a trading day, a Sunday, a holiday, a half day and the Saturday after it (5m), a date after a name's last candle: the same
//      frame, that day's or the last earlier candle at the right edge, and the proof says 'ok'
//   R2 ⛔ a date before the first candle: the earliest candles on both roads, and the proof refuses it ('view-anchor')
//   R3 the date typed again as another day: the chart reports the new day on the same candles, and its frame is that day's
//   R5 before the library has drawn the hidden pass the chart reads at the frame it stated, in full; the first frame drawn is that one
//   R6 another date on the same candles: until the draw the chart says the date's frame is stated (`anchorUndrawn`, gone once it is drawn),
//      and (2027-01-02) reads at it already, as at every frame a hidden chart is given (StockChart `statedView`)
//   R4 ⛔ a chart at the day before is not proved for the day typed, whatever candle both end at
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

/** the memory the device reports (navigator.deviceMemory; undefined: none, as Safari and Firefox) */
const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { configurable: true, value: gb })
beforeEach(() => {
  cleanup(); memory(8)
  Object.assign(lw, { series: [], pending: [], ro: 0, width: 120, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0 })
  rafs = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { rafs.push(cb); return rafs.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const { default: StockChart } = await import('./StockChart')
const { LayerPaintContext } = await import('./chart/layerPaint')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')
const { dateViewParity } = await import('./chart/doubleBuffer')
const { rowsThrough } = await import('./chart/dateSwap')
const { lastAnchorIdx } = await import('./StockChart')

const HOLIDAYS = new Set(['2006-01-02', '2006-11-23', '2006-12-25'])
const candle = (t, i) => ({ t, o: 10 + (i % 50), h: 11 + (i % 50), l: 9 + (i % 50), c: 10.5 + (i % 50), v: 1000 + i })
const sessions = (fromIso, toIso) => {
  const out = []
  for (let ms = Date.parse(`${fromIso}T00:00:00Z`); ms <= Date.parse(`${toIso}T00:00:00Z`); ms += 86400000) {
    const iso = new Date(ms).toISOString().slice(0, 10), d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6 && !HOLIDAYS.has(iso)) out.push(iso)
  }
  return out
}
const daily = (a, b) => sessions(a, b).map(candle)
// 09:30 to 16:00 New York in November and December (UTC-5), to 13:00 on the day after Thanksgiving
const five = (a, b) => sessions(a, b).flatMap((iso) => {
  const open = Date.parse(`${iso}T14:30:00Z`) / 1000
  return Array.from({ length: iso === '2006-11-24' ? 42 : 78 }, (_, k) => open + k * 300)
}).map(candle)
const ROWS = { D: { AAA: daily('2005-01-03', '2007-12-31'), NEXT: daily('2004-06-01', '2008-06-30') }, 5: { AAA: five('2006-11-01', '2006-12-15'), NEXT: five('2006-10-16', '2006-12-20') } }
const W = 120

/** one StockChart, hidden (a layer that holds the next ticker first) or shown, driven to `dates` in turn */
async function road(hidden, tf, dates, sym = 'AAA') {
  cleanup()
  Object.assign(lw, { series: [], pending: [], ro: 0, width: 120, axisLen: 0, drawn: [], frames: [], drawQueued: false, created: 0 })
  rafs = []
  const vis = createBoardVisibility({ layer: true, current: true })
  if (hidden) vis.state = 'hidden'
  const reports = []
  let api = null
  const onApi = (a) => { api = a || api }
  const el = (s, date) => (
    <BoardVisibilityContext.Provider value={vis}>
      <LayerPaintContext.Provider value={reports.push.bind(reports)}>
        <StockChart sym={s} tf={tf} chartId={`date-swap-${hidden}`} barsOverride={ROWS[tf][s]} keepPresentOnSymbolChange onDateNavApi={onApi}
          anchorDate={date} anchorWidth={date ? W : null} hideAnchorMarker={date ? true : undefined} onAnchorRelease={date ? () => {} : undefined} />
      </LayerPaintContext.Provider>
    </BoardVisibilityContext.Provider>
  )
  const settle = async () => { await pump(6); await act(async () => { await new Promise((r) => setTimeout(r, 30)) }); await pump(4) }
  const view = render(el(hidden ? 'NEXT' : sym, null))
  await settle()
  const before = api.getDateMeta()
  const out = []
  for (const d of dates) {
    reports.length = 0
    const was = lw.drawn.length
    view.rerender(el(sym, d))
    // (the pass alone: no animation frame yet)
    for (let k = 0; k < 40 && !reports.some((r) => r.anchor); k++) await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    const early = api.getDateMeta(), mark = lw.drawn.length
    await settle()
    out.push({ early, drawnEarly: mark - was, after: lw.drawn.slice(mark), drawn: lw.drawn.at(-1), meta: api.getDateMeta(), report: reports.at(-1) })
  }
  view.unmount()
  return { before, out }
}
const round = (r) => [Math.round(r.from * 1e6) / 1e6, Math.round(r.to * 1e6) / 1e6]
const edge = (m) => new Date(m.rightMs).toISOString().slice(0, 16)

describe('the real chart, hidden at a typed date and gone to it', () => {
  it.each([
    ['D', 'a trading day', '2006-01-03', '2006-01-03T00:00'],
    ['D', 'a Sunday', '2006-01-08', '2006-01-06T00:00'],
    ['D', 'a holiday', '2006-01-02', '2005-12-30T00:00'],
    ['D', 'a day after the last candle', '2008-03-04', '2007-12-31T00:00'],
    ['5', 'a half day', '2006-11-24', '2006-11-24T17:55'],
    ['5', 'the Saturday after a half day', '2006-11-25', '2006-11-24T17:55'],
    ['5', 'a holiday', '2006-11-23', '2006-11-22T20:55'],
  ])('R1 %s, %s (%s): the same picture, the candle of %s at the right edge, proved', async (tf, _n, date, last) => {
    const h = await road(true, tf, [date])
    const f = await road(false, tf, [date])
    expect(edge(h.out[0].meta)).toBe(last)
    expect(round(h.out[0].drawn), 'the last frame each drew').toEqual(round(f.out[0].drawn))
    const i = lastAnchorIdx(ROWS[tf].AAA, date)
    expect(round(h.out[0].drawn)).toEqual([i + 0.5 - W, i + 0.5])
    expect(rowsThrough(ROWS[tf].AAA, date), 'the widget counts to the same candle').toBe(i + 1)
    expect([h.out[0].report.sym, h.out[0].report.anchor, h.out[0].report.bars === ROWS[tf].AAA]).toEqual(['AAA', `${date}|${W}`, true])
    expect(dateViewParity(f.before, h.out[0].meta, { date, width: W })).toBe('ok')
  })

  it('R2 a date before the first candle: the earliest candles on both roads, never proved', async () => {
    const h = await road(true, 'D', ['2004-08-02'])
    const f = await road(false, 'D', ['2004-08-02'])
    expect(round(h.out[0].drawn)).toEqual(round(f.out[0].drawn))
    expect(h.out[0].meta.anchorEarliest).toBe(true)
    expect(dateViewParity(f.before, h.out[0].meta, { date: '2004-08-02', width: W })).toBe('view-anchor')
    expect(rowsThrough(ROWS.D.AAA, '2004-08-02')).toBe(0)
  })

  it.each([['D', '2006-01-08'], ['D', '2006-01-02'], ['5', '2006-11-24']])('R5 %s, %s: proved before the library drew the pass, on a narrower plot too, and the first frame drawn is the date\'s', async (tf, date) => {
    const h = await road(true, tf, [date])
    const f = await road(false, tf, [date])
    const { early, after } = h.out[0], want = { date, width: W }
    expect(h.out[0].drawnEarly, 'NON-VACUITY: the library has not drawn').toBe(0)
    for (const plotWidthPx of [early.plotWidthPx, W / 20]) expect(dateViewParity(f.before, { ...early, plotWidthPx, anchorUndrawn: false }, want), `a plot of ${plotWidthPx}`).toBe('ok')
    expect(after.length).toBeGreaterThan(0)
    for (const r of after) expect(round(r)).toEqual(round(f.out[0].drawn))
  })

  it('R6 another date on the same candles, before the library drew it', async () => {
    const h = await road(true, 'D', ['2006-01-06', '2006-05-01'])
    const f = await road(false, 'D', ['2006-05-01'])
    const { early, after, drawnEarly, meta } = h.out[1], want = { date: '2006-05-01', width: W }
    expect(drawnEarly).toBe(0)
    expect(dateViewParity(f.before, { ...early, anchorUndrawn: false }, want), 'read at the frame it was given, before the draw').toBe('ok')
    expect(early.anchorUndrawn).toBe(true)
    expect(dateViewParity(f.before, early, want)).toBe('ok')
    expect(dateViewParity(f.before, early, { date: '2006-01-06', width: W }), 'the day it left').toBe('view-anchor')
    expect(meta.anchorUndrawn, 'drawn').toBe(false)
    expect(dateViewParity(f.before, meta, want)).toBe('ok')
    expect(after.length).toBeGreaterThan(0)
    for (const r of after) expect(round(r)).toEqual(round(f.out[0].drawn))
  })

  it.each([[4], [undefined]])('R7 a device that reports %s GB: the jump states nothing ahead, and draws the same picture', async (gb) => {
    memory(gb)
    const h = await road(true, 'D', ['2006-01-06', '2006-05-01'])
    const f = await road(false, 'D', ['2006-05-01'])
    expect([h.out[1].drawnEarly, h.out[1].early.anchorUndrawn], 'R6 reads true here with 8 GB').toEqual([0, false])
    expect(round(h.out[1].drawn)).toEqual(round(f.out[0].drawn))
  })

  it('R3 another day typed: reported at that day on the same candles, framed there; R4 the day before is never proved for it', async () => {
    const h = await road(true, 'D', ['2006-01-06', '2006-01-08', '2006-05-01'])
    expect(h.out.map((x) => x.report?.anchor)).toEqual([`2006-01-06|${W}`, `2006-01-08|${W}`, `2006-05-01|${W}`])
    expect(h.out.map((x) => edge(x.meta))).toEqual(['2006-01-06T00:00', '2006-01-06T00:00', '2006-05-01T00:00'])
    expect(round(h.out[0].drawn), 'NON-VACUITY: Friday and Sunday end at one candle').toEqual(round(h.out[1].drawn))
    expect(dateViewParity(h.before, h.out[0].meta, { date: '2006-01-08', width: W })).toBe('view-anchor')
    expect(dateViewParity(h.before, h.out[1].meta, { date: '2006-01-08', width: W + 1 })).toBe('view-anchor')
    expect(dateViewParity(h.before, h.out[1].meta, { date: '2006-01-08', width: W })).toBe('ok')
  })
})
