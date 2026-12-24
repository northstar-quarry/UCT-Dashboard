// StockChart in the /charts date box's mode (owner, 2026-11-27): the member went to a date (Go to date, a year, the step
// buttons) and every next symbol opens framed at the SAME date and span instead of snapping to the present.
//   V1 daily: 1/3/2006 at the right edge (+0.5 bar) with the member's span; the next symbol opens there too
//   V2 15m: the right edge is the last 15m bar of that day, the span in 15m bars
//   V3 a symbol with no bar at the date: its EARLIEST bars, with a note naming both dates (never the present, never blank)
//   V4 the date cleared: the present again
//   V5 a range button / Reset view hand the date back (onAnchorRelease); the pass reports its anchor; getDateMeta reads
//      the anchor and the frame it gives (the double buffer's proof)
//   V6 (the cold-ticker measurement, 2026-11-28) an anchor read off the chart's OWN view after the member zoomed it
//      (anchorFromView) keeps the member's view: no snap to the day's last bar; the same new anchor without the flag frames
//   V7 (review of #2947, H1) INTRADAY, the real chart: at 1/3/2006 on 15m the chart reads the window ending at the date
//      (its newest bar is that day's last), and the date box's jumps (chart widget dateBoxNav) keep the date through a
//      step back, a zoom, a forward step at the window's end (the next day) and a later past date; only the present
//      clears it. A winter extended-hours bar (19:00 ET) is dated in ET
//   V8 (review of #2947, M2) a date before the HELD rows while the history is still loading: a loading cue, never the
//      false "No D bars at 1/3/2006"; the note once the whole history is here
//   V10 (2026-12-09, GO TO A DATE: 62 ms of script inside the date box's Enter) the date box's anchor (`hideAnchorMarker`)
//      projects NOTHING for the marker line it never draws (one Date and one ISO string per bar of the series, every
//      anchored render); a surface that draws the line (CONTROL) still gets the projection, bar for bar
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
vi.mock('../utils/barsIDB', () => ({
  idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b,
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

const { default: StockChart } = await import('./StockChart')
const { createDateBoxNav, barDayOf } = await import('../pages/charts/widgets/dateBoxNav')
const { LayerPaintContext } = await import('./chart/layerPaint')

// the /charts workspace's chart: the date box's anchor (anchorDate + anchorWidth), no marker line, present kept on a switch
const Chart = ({ sym, tf = 'D', bars, date = '2006-01-03', width = 120, onRelease, onApi, fromView, pending }) => (
  <StockChart sym={sym} tf={tf} chartId="view-date" barsOverride={bars} barsOverridePending={pending} keepPresentOnSymbolChange
    anchorDate={date} anchorWidth={date ? width : null} hideAnchorMarker onAnchorRelease={onRelease} onDateNavApi={onApi}
    anchorFromView={fromView} />
)
const framedAt = async (bars, iso, width) => {
  const to = idxOn(bars, iso) + 0.5
  await waitFor(() => {
    expect(lw.last).toBeTruthy()
    expect(lw.last.to).toBeCloseTo(to, 6)
    expect(lw.last.from).toBeCloseTo(to - width, 6)
  })
}

describe('StockChart: the date the member went to (the date box anchor, owner 2026-11-27)', () => {
  it('V1 frames 1/3/2006 at the right edge with the member\'s span (daily), and every next symbol opens there too', async () => {
    const view = render(<Chart sym="AAA" bars={AAA} />)
    await framedAt(AAA, '2006-01-03', 120)
    view.rerender(<Chart sym="BBB" bars={BBB} />)        // the next symbol: the same date, the same span, never the present
    await framedAt(BBB, '2006-01-03', 120)
    expect(document.querySelector('[data-view-date-note]')).toBe(null)
    view.unmount()
  })
  it('V2 on 15m: the right edge is the last 15m bar of 1/3/2006, with the span in 15m bars', async () => {
    const view = render(<Chart sym="AAA" tf="15" bars={Q15} width={78} />)
    await framedAt(Q15, '2006-01-03', 78)
    view.unmount()
  })
  it('V3 a symbol with no bar at that date shows its EARLIEST bars with a note, never the present or a blank', async () => {
    const view = render(<Chart sym="AAA" bars={AAA} />)
    await framedAt(AAA, '2006-01-03', 120)
    view.rerender(<Chart sym="LATE" bars={LATE} />)
    await waitFor(() => {
      expect(lw.last.from).toBeCloseTo(-0.5, 6)
      expect(lw.last.to).toBeCloseTo(119.5, 6)
    })
    const note = await waitFor(() => { const n = document.querySelector('[data-view-date-note]'); expect(n).toBeTruthy(); return n })
    expect(note.textContent).toMatch(/1\/3\/2006/)
    expect(note.textContent).toMatch(/1\/4\/2010/)
    view.unmount()
  })
  it('V3c (2026-12-10) a symbol that did not trade at the date (delisted, listed again): its last bars before it, and the chart says so', async () => {
    const GAP = [...dailyOf('2005-01-03', '2005-06-30'), ...dailyOf('2006-11-01', '2007-12-31')]
    const note = () => document.querySelector('[data-view-date-note]')
    const view = render(<Chart sym="GAP" bars={GAP} />)
    await framedAt(GAP, '2005-06-30', 120)
    expect(note()?.textContent).toBe('No 1D bars at 1/3/2006: showing the last before it, 6/30/2005')
    view.rerender(<Chart sym="GAP" bars={GAP} date="2007-01-07" />)          // a Sunday: no note
    await framedAt(GAP, '2007-01-05', 120)
    expect(note()).toBe(null)
    view.rerender(<Chart sym="GAP" bars={GAP} date="2006-01-03" />)
    await waitFor(() => expect(note()).toBeTruthy())
    view.rerender(<Chart sym="GAP" bars={GAP} date={null} />)
    await waitFor(() => expect(note(), 'the present').toBe(null))
    view.unmount()
  })
  // ⛔ (2026-12-22, goal scorecard OFFHRS1222) BEZ 1m at 5/19/2023 drew the rows under the symbol from before its current listing
  // (to 1/27/2011) and BTQ 5m at 5/1/2012 those of 12/15/2010, with no word: no day is held before the date (the days start at
  // the current listing), so the gap was never proved. The symbol's FINAL listing after the date proves it, and the note names
  // the listing and what the rows shown are, never an issuer (review of #6008, F1).
  const listed = (sym, ipo) => {
    localStorage.setItem(`tipo:${sym}`, JSON.stringify({ t: Date.now(), d: ipo }))   // (useTickerIpo's own seed)
    vi.stubGlobal('fetch', vi.fn((u) => Promise.resolve({ ok: true, json: () => Promise.resolve(String(u).includes(`/api/ticker-ipo/${sym}`) ? { symbol: sym, ...ipo } : {}) })))
  }
  const FINAL_2010 = { list_date: '2010-01-04', first_trade_date: '2010-01-04', first_trade_final: true }
  it('V3e a date before a reused symbol\'s CURRENT LISTING: the earlier rows shown, and the chart says so, naming the listing', async () => {
    const OLD = quarterHoursOf('2005-06-27', '2005-06-30')
    const note = () => document.querySelector('[data-view-date-note]')
    listed('REUSE', FINAL_2010)
    const view = render(<Chart sym="REUSE" tf="15" bars={OLD} width={78} />)
    await framedAt(OLD, '2005-06-30', 78)
    const n = await waitFor(() => { const x = note(); expect(x).toBeTruthy(); return x })
    expect(n.textContent).toMatch(/^No 15\S* bars at 1\/3\/2006\. REUSE's current listing began 1\/4\/2010; shown: earlier rows under the symbol, to 6\/30\/2005$/)
    view.unmount()
  })
  it('V3e CONTROL a PROVISIONAL listing (first_trade_final false) proves nothing: nothing is said', async () => {
    const OLD = quarterHoursOf('2005-06-27', '2005-06-30')
    listed('PROV', { ...FINAL_2010, first_trade_final: false })
    const view = render(<Chart sym="PROV" tf="15" bars={OLD} width={78} />)
    await framedAt(OLD, '2005-06-30', 78)
    await new Promise((r) => setTimeout(r, 300))
    expect(document.querySelector('[data-view-date-note]')).toBe(null)
    view.unmount()
  })
  it('V3e a gap the DAYS prove (the same company listed again) with a final listing after the date: the listing named too', async () => {
    const GAP = [...dailyOf('2005-01-03', '2005-06-30'), ...dailyOf('2006-11-01', '2007-12-31')]
    listed('RELIST', { list_date: '2006-11-01', first_trade_date: '2006-11-01', first_trade_final: true })
    const view = render(<Chart sym="RELIST" bars={GAP} />)
    await framedAt(GAP, '2005-06-30', 120)
    const n = await waitFor(() => { const x = document.querySelector('[data-view-date-note]'); expect(x?.textContent).toMatch(/current listing/); return x })
    expect(n.textContent).toBe("No 1D bars at 1/3/2006. RELIST's current listing began 11/1/2006; shown: earlier rows under the symbol, to 6/30/2005")
    view.unmount()
  })
  it('V3e CONTROL the same rows with no listing known: an intraday host\'s rows alone prove nothing, nothing is said', async () => {
    const OLD = quarterHoursOf('2005-06-27', '2005-06-30')
    const view = render(<Chart sym="NOLIST" tf="15" bars={OLD} width={78} />)
    await framedAt(OLD, '2005-06-30', 78)
    await new Promise((r) => setTimeout(r, 300))
    expect(document.querySelector('[data-view-date-note]')).toBe(null)
    view.unmount()
  })
  it('V3d CONTROL rows that end before the date while more are on their way: nothing is said yet', async () => {
    const view = render(<Chart sym="AAA" bars={dailyOf('2005-01-03', '2005-06-30')} pending />)
    await new Promise((r) => setTimeout(r, 300))
    expect(document.querySelector('[data-view-date-note]')).toBe(null)
    view.unmount()
  })
  // ⛔⛔ (2026-11-28, cloud A/B 46156650194 B runs 7-8: VISIBLE_CHANGE on 12 dated typed switches, a -3,208-bar time shift
  // 96 ms after shown) FROM A CLAMPED FRAME TO A SERIES THAT HOLDS THE DATE: the previous symbol had no bar at the date (its
  // earliest bars framed), the next one has rows there. Its FIRST frame is the date's frame on the NEW series, never the
  // previous view's bars-from-right re-anchored a frame later.
  it('V3b from a clamped (earliest) frame, the next symbol that holds the date opens AT the date, in its first frame', async () => {
    const view = render(<Chart sym="LATE" bars={LATE} />)
    await waitFor(() => { expect(lw.last?.from).toBeCloseTo(-0.5, 6) })   // LATE: its earliest bars (no bar at 2006)
    const mark = lw.ranges.length
    view.rerender(<Chart sym="BBB" bars={BBB} />)
    await framedAt(BBB, '2006-01-03', 120)
    const to = idxOn(BBB, '2006-01-03') + 0.5
    const after = lw.ranges.slice(mark)
    expect(after.length, 'non-vacuity: the switch framed').toBeGreaterThan(0)
    for (const r of after) {
      expect(r.to, `every frame of the switch ends at the date (frames: ${JSON.stringify(after)})`).toBeCloseTo(to, 6)
      expect(r.from).toBeCloseTo(to - 120, 6)
    }
    view.unmount()
  })
  it('V4 cleared (no date): the next frame is the present again', async () => {
    const view = render(<Chart sym="AAA" bars={AAA} />)
    await framedAt(AAA, '2006-01-03', 120)
    view.rerender(<Chart sym="AAA" bars={AAA} date={null} />)
    await waitFor(() => { expect(lw.last.to).toBeGreaterThan(AAA.length - 1) })
    view.unmount()
  })
  it('N1 on D a re-target that changes ONLY the date reports the committed pass at the new date (no data pass runs)', async () => {
    const seen = []
    // ONE reporter for the chart's life, as the double buffer's (a new function per render is a new updateChart: a pass)
    const report = (r) => { seen.push(r) }
    const el = (p) => <LayerPaintContext.Provider value={report}><Chart {...p} /></LayerPaintContext.Provider>
    const view = render(el({ sym: 'AAA', bars: AAA, date: '2006-01-03' }))
    await framedAt(AAA, '2006-01-03', 120)
    await waitFor(() => expect(seen.at(-1)?.anchor).toBe('2006-01-03|120'))
    const setData0 = lw.setData
    const n0 = seen.length
    view.rerender(el({ sym: 'AAA', bars: AAA, date: '2006-06-01' }))
    await framedAt(AAA, '2006-06-01', 120)
    await waitFor(() => expect(seen.at(-1)?.anchor, 'no report at the new date').toBe('2006-06-01|120'))
    expect(lw.setData, 'NON-VACUITY: a date-only re-target runs no data pass').toBe(setData0)
    expect(seen.length).toBe(n0 + 1)
    expect(seen.at(-1).bars, 'the report names the bars the chart drew').toBe(seen[n0 - 1].bars)
    expect(seen.at(-1).sym).toBe('AAA')
    // ...and a Go to that date flips to it (the flip rule on this report; the date before is refused 'anchor')
    const { flipDecision } = await import('./chart/doubleBuffer')
    const rep = seen.at(-1)
    const want = (anchor) => ({ sym: 'AAA', tf: rep.tf, ext: rep.ext, settings: undefined, cutoff: null, anchor })
    expect(flipDecision(want('2006-06-01|120'), rep, () => rep.bars, () => 'ok')).toMatchObject({ flip: true })
    expect(flipDecision(want('2006-06-01|120'), seen[n0 - 1], () => rep.bars, () => 'ok'), 'CONTROL: the report before the move').toMatchObject({ flip: false, why: 'anchor' })
    // back to the present (the date cleared): reported again, at no date
    view.rerender(el({ sym: 'AAA', bars: AAA, date: null }))
    await waitFor(() => expect(seen.at(-1)?.anchor, 'no report at the present').toBe(null))
    expect(lw.setData, 'NON-VACUITY: no data pass').toBe(setData0)
    expect(seen.at(-1).bars).toBe(rep.bars)
    view.unmount()
  })
  it('V5 a range button or Reset view hands the date back (onAnchorRelease); the chart reports its anchor and the frame it gives', async () => {
    const onRelease = vi.fn()
    let api = null
    const seen = []
    const view = render(
      <LayerPaintContext.Provider value={(r) => { seen.push(r) }}>
        <Chart sym="AAA" bars={AAA} onRelease={onRelease} onApi={(a) => { api = a }} />
      </LayerPaintContext.Provider>,
    )
    await framedAt(AAA, '2006-01-03', 120)
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(seen[seen.length - 1].anchor).toBe('2006-01-03|120')
    const m = api.getDateMeta()
    const lastIdx = AAA.length - 1
    const to = idxOn(AAA, '2006-01-03') + 0.5
    expect(m.anchor).toEqual({ date: '2006-01-03', width: 120 })
    expect(m.anchorFrame.toRight).toBeCloseTo(lastIdx - to, 6)
    expect(m.anchorFrame.fromRight).toBeCloseTo(lastIdx - to + 120, 6)
    act(() => { api.applyRange(12) })
    expect(onRelease).toHaveBeenCalledTimes(1)
    act(() => { api.resetView() })
    expect(onRelease).toHaveBeenCalledTimes(2)
    view.unmount()
  })
  // ⭐ (2026-11-28, the correctness builder's VISIBLE_CHANGE: a 6-bar time shift one frame after a switch) A SWITCH FROM A
  // VIEW WHOSE RIGHT MARGIN IS NOT THE DEFAULT (a date before the held rows: the earliest bars at +0.5) PAINTS ITS FIRST
  // FRAME AT THE MARGIN IT KEEPS, and no later frame moves it: with the date kept, and with the date gone in the same switch
  it('V9 a switch from a non-default right margin: its first frame is its last (no time shift a frame later)', async () => {
    for (const nextDate of ['2004-01-02', null]) {
      const view = render(<Chart sym="AAA" bars={AAA} date="2004-01-02" width={120} />)
      await waitFor(() => { expect(lw.last).toBeTruthy(); expect(lw.last.to).toBeCloseTo(119.5, 6) })   // the earliest bars, +0.5
      await new Promise((r) => setTimeout(r, 200))
      lw.ranges.length = 0
      view.rerender(<Chart sym="BBB" bars={BBB} date={nextDate} width={120} />)
      await new Promise((r) => setTimeout(r, 600))
      const seen = lw.ranges.filter((r, i, a) => i === 0 || Math.abs(r.from - a[i - 1].from) > 1e-6 || Math.abs(r.to - a[i - 1].to) > 1e-6)
      expect(seen.length, `${nextDate ?? 'date gone'}: frames ${JSON.stringify(seen)}`).toBe(1)
      view.unmount()
      cleanup()
    }
  })
  it("V9b a COLD switch (the new symbol's bars not in yet) with the date gone: still one frame once they land", async () => {
    const view = render(<Chart sym="AAA" bars={AAA} date="2004-01-02" width={120} />)
    await waitFor(() => { expect(lw.last).toBeTruthy(); expect(lw.last.to).toBeCloseTo(119.5, 6) })
    await new Promise((r) => setTimeout(r, 200))
    view.rerender(<Chart sym="BBB" bars={[]} date={null} width={120} />)
    await new Promise((r) => setTimeout(r, 200))
    lw.ranges.length = 0
    view.rerender(<Chart sym="BBB" bars={BBB} date={null} width={120} />)
    await new Promise((r) => setTimeout(r, 600))
    const seen = lw.ranges.filter((r, i, a) => i === 0 || Math.abs(r.from - a[i - 1].from) > 1e-6 || Math.abs(r.to - a[i - 1].to) > 1e-6)
    expect(seen.length, `frames ${JSON.stringify(seen)}`).toBe(1)
    expect(seen[0].to, 'the present: newest at its margin').toBeGreaterThan(BBB.length - 1)
    view.unmount()
  })
  // (review of #3004, residual) the date cleared in a LATER commit than the switch is the member's own act: ONE frame, the
  // present, after the switch's own frame at the date
  it('V9c the date cleared a commit after the switch: one more frame, the present', async () => {
    const view = render(<Chart sym="AAA" bars={AAA} date="2004-01-02" width={120} />)
    await waitFor(() => { expect(lw.last).toBeTruthy(); expect(lw.last.to).toBeCloseTo(119.5, 6) })
    view.rerender(<Chart sym="BBB" bars={BBB} date="2004-01-02" width={120} />)
    await new Promise((r) => setTimeout(r, 300))
    lw.ranges.length = 0
    view.rerender(<Chart sym="BBB" bars={BBB} date={null} width={120} />)
    await new Promise((r) => setTimeout(r, 600))
    const seen = lw.ranges.filter((r, i, a) => i === 0 || Math.abs(r.from - a[i - 1].from) > 1e-6 || Math.abs(r.to - a[i - 1].to) > 1e-6)
    expect(seen.length, `frames ${JSON.stringify(seen)}`).toBe(1)
    expect(seen[0].to).toBeGreaterThan(BBB.length - 1)
    view.unmount()
  })
  it('V8 (M2) while the history is still loading, a date before the held rows shows a loading cue, never the false note', async () => {
    const view = render(<Chart sym="LATE" bars={LATE} pending />)
    await waitFor(() => expect(document.querySelector('[data-view-date-loading]')).toBeTruthy())
    expect(document.querySelector('[data-view-date-note]'), 'it said "no bars at the date" before its history was here').toBe(null)
    view.rerender(<Chart sym="LATE" bars={LATE} pending={false} />)
    const note = await waitFor(() => { const n = document.querySelector('[data-view-date-note]'); expect(n).toBeTruthy(); return n })
    expect(note.textContent).toMatch(/1\/3\/2006/)
    expect(document.querySelector('[data-view-date-loading]')).toBe(null)
    view.unmount()
  })
  it('V7 (H1) intraday at the date: a step back, a zoom, a forward step and a later past date keep the date; the present clears it', async () => {
    const W15 = quarterHoursOf('2005-12-27', '2006-01-03')   // the window ending at the date (`@to=`): its newest bar is 1/3's last
    let api = null
    const view = render(<Chart sym="AAA" tf="15" bars={W15} width={78} onApi={(a) => { api = a }} />)
    await framedAt(W15, '2006-01-03', 78)
    await waitFor(() => expect(api).toBeTruthy())
    let date = { date: '2006-01-03', width: 78 }
    const nav = createDateBoxNav({
      meta: () => api.getDateMeta(), stepPane: (d) => act(() => { api.stepBar(d) }), setDate: (v) => { date = v }, getDate: () => date,
      tf: '15', presentRef: { current: null }, now: () => Date.parse('2026-11-27T20:00:00Z'),
    })
    nav.stepBar(-1)                                         // one 15m bar back, the same day
    expect(date, 'a step back dropped the date').toEqual({ date: '2006-01-03', width: 78 })
    const last = W15.length - 1
    lw.last = { from: last + 0.5 - 200, to: last + 0.5 }    // the member zooms out to 200 bars, the right edge at 1/3's last bar
    nav.fromView()
    expect(date, 'a zoom dropped the date').toEqual({ date: '2006-01-03', width: 200, fromView: true })
    nav.stepBar(1)                                          // at the window's end: the next day
    expect(date, 'a forward step dropped the date').toEqual({ date: '2006-01-04', width: 200 })
    nav.goToDate(Date.UTC(2010, 0, 4))                      // a later past date
    expect(date?.date, 'a later past date dropped the date').toBe('2010-01-04')
    nav.goToDate(Date.UTC(2026, 10, 27))                    // the present
    expect(date).toBe(null)
    expect(barDayOf(Date.parse('2006-01-04T00:00:00Z'), '15')).toBe('2006-01-03')   // 19:00 ET on 1/3 (winter): ET
    expect(barDayOf(Date.parse('2006-01-04T00:00:00Z'), 'D')).toBe('2006-01-04')    // a daily bar's calendar date
    view.unmount()
  })
  it("V6 an anchor read off the chart's own view after the member zoomed it keeps that view; without the flag it frames", async () => {
    const zoomOut = async (view) => {
      await framedAt(AAA, '2006-01-03', 120)
      const plot = document.querySelector('[data-guide="chart.plot"]')
      expect(plot).toBeTruthy()
      fireEvent.wheel(plot)                                  // the member's zoom (StockChart: userViewMovedRef)
      lw.last = { from: 200, to: 420 }                       // where the member's zoom left the view
      return view
    }
    const a = await zoomOut(render(<Chart sym="AAA" bars={AAA} />))
    a.rerender(<Chart sym="AAA" bars={AAA} date="2006-02-15" width={220} fromView />)
    await new Promise((r) => { setTimeout(r, 800) })         // the anchor's re-assert burst has run
    expect(lw.last).toEqual({ from: 200, to: 420 })          // kept: the member's own view
    a.unmount()
    const b = await zoomOut(render(<Chart sym="AAA" bars={AAA} />))
    b.rerender(<Chart sym="AAA" bars={AAA} date="2006-02-15" width={220} />)   // a jump of the date box: framed there
    await framedAt(AAA, '2006-02-15', 220)
    b.unmount()
  })
  it('V10 the date box (marker hidden) projects nothing per bar for the marker; a surface that draws the line still does', async () => {
    const rows = quarterHoursOf('2005-06-01', '2006-01-10')
    expect(rows.length, 'NON-VACUITY: a series far longer than any per-render ISO use').toBeGreaterThan(3000)
    const spy = vi.spyOn(Date.prototype, 'toISOString')
    try {
      const hidden = render(<Chart sym="AAA" tf="15" bars={rows} date={null} width={78} />)
      await waitFor(() => { expect(lw.last).toBeTruthy() })
      spy.mockClear()
      hidden.rerender(<Chart sym="AAA" tf="15" bars={rows} date="2006-01-03" width={78} />)
      await framedAt(rows, '2006-01-03', 78)
      const hiddenCalls = spy.mock.calls.length
      hidden.unmount()
      expect(hiddenCalls, `the hidden marker was projected (${hiddenCalls} ISO strings for ${rows.length} bars)`).toBeLessThan(rows.length / 4)
      // CONTROL: the same anchor with the marker DRAWN (no hideAnchorMarker): the overlay is handed one ISO time per bar
      const shown = render(<StockChart sym="AAA" tf="15" chartId="view-date" barsOverride={rows} keepPresentOnSymbolChange />)
      await waitFor(() => { expect(lw.last).toBeTruthy() })
      spy.mockClear()
      shown.rerender(<StockChart sym="AAA" tf="15" chartId="view-date" barsOverride={rows} keepPresentOnSymbolChange anchorDate="2006-01-03" anchorWidth={78} />)
      await framedAt(rows, '2006-01-03', 78)
      expect(spy.mock.calls.length, 'CONTROL: a drawn marker line is projected bar for bar').toBeGreaterThanOrEqual(rows.length)
      shown.unmount()
    } finally { spy.mockRestore() }
  })
  // 🔬 (2026-12-19, class D of the date sweeps: rows handed, the view never at the date) WHERE THE DATED CHART FRAMED goes to
  // the page's date-window log (chart/dateFrameDiag), only with the device diagnostics on
  it('V11 each date-box framing decision is logged (diag on): framed at the date, the member view kept', async () => {
    const frames = () => (window.__uctDateWindow?.log || []).filter((r) => r.kind === 'frame')
    delete window.__uctDateWindow
    const off = render(<Chart sym="AAA" bars={AAA} />)
    await framedAt(AAA, '2006-01-03', 120)
    expect(frames(), 'off: nothing kept').toEqual([])
    off.unmount()
    localStorage.setItem('uct.deviceStore.diag', '1')
    try {
      const view = render(<Chart sym="AAA" bars={AAA} />)
      await framedAt(AAA, '2006-01-03', 120)
      view.rerender(<Chart sym="AAA" bars={AAA} date="2006-02-15" width={220} />)
      await framedAt(AAA, '2006-02-15', 220)
      const at = idxOn(AAA, '2006-02-15')
      const f = frames().filter((r) => r.anchor === '2006-02-15|220' && r.outcome === 'framed')
      expect(f.length).toBeGreaterThan(0)
      expect(f[0]).toMatchObject({ sym: 'AAA', tf: 'D', key: 'frame', anchorIdx: at, earliest: false, rows: AAA.length, first: AAA[0].t, last: AAA.at(-1).t })
      expect(f[0].to).toBeCloseTo(at + 0.5, 6)
      expect(f.some((r) => r.where === 'anchor'), 'the anchor change itself framed').toBe(true)
      // the member zooms, then the date moves to the view (fromView): kept, and said so
      fireEvent.wheel(document.querySelector('[data-guide="chart.plot"]'))
      view.rerender(<Chart sym="AAA" bars={AAA} date="2006-03-01" width={220} fromView />)
      await waitFor(() => { expect(frames().some((r) => r.anchor === '2006-03-01|220' && r.outcome === 'kept')).toBe(true) })
      view.unmount()
    } finally { localStorage.removeItem('uct.deviceStore.diag'); delete window.__uctDateWindow }
  })
  // owner 12-23: the first presses of ◀ only used up the blank space right of the newest bar, so the date box did not move
  it('V12 the date box\'s ◀ changes the date on the first press, whatever blank space the chart keeps on its right', async () => {
    let api = null
    const view = render(<Chart sym="AAA" bars={AAA} date={null} onApi={(a) => { api = a }} />)
    await waitFor(() => { expect(api).toBeTruthy(); expect(lw.last).toBeTruthy() })
    const last = AAA.length - 1
    const shown = () => new Date(api.getDateMeta({ lite: true }).rightMs).toISOString().slice(0, 10)
    const press = (dir) => act(() => { api.stepBar(dir) })
    lw.last = { from: last + 12 - 200, to: last + 12 }     // the default look: the newest bar, then 12 blank slots
    expect(shown()).toBe(AAA[last].t)
    for (const back of [1, 2, 3]) { press(-1); expect(shown(), `press ${back}`).toBe(AAA[last - back].t) }
    expect(lw.last.to - lw.last.from, 'the span is kept').toBeCloseTo(200, 6)
    expect(lw.last.to, 'the bar sits at the right edge, as Go to date puts it').toBeCloseTo(last - 3 + 0.5, 6)
    for (const back of [2, 1, 0]) { press(1); expect(shown()).toBe(AAA[last - back].t) }
    // the newest bar flush at the right edge (no blank slot): still exactly one bar
    lw.last = { from: last + 0.5 - 200, to: last + 0.5 }
    press(-1)
    expect(lw.last.to).toBeCloseTo(last - 0.5, 6)
    // CONTROL: `exact` (UCT Agent, which reads the window back): the window moves by exactly what was asked
    lw.last = { from: last + 12 - 200, to: last + 12 }
    act(() => { api.stepBar(-5, { exact: true }) })
    expect(lw.last).toEqual({ from: last + 7 - 200, to: last + 7 })
    view.unmount()
  })
  it('V13 a live commit after a few presses leaves the chart at the date stepped to', async () => {
    const at = async (move) => {
      let api = null
      const onApi = (a) => { api = a }
      const view = render(<Chart sym="AAA" bars={AAA} date={null} onApi={onApi} />)
      await waitFor(() => { expect(api).toBeTruthy(); expect(lw.last).toBeTruthy() })
      const last = AAA.length - 1
      lw.last = { from: last + 5 - 200, to: last + 5 }     // 5 presses: 4.5 bars past the edge, inside the guard's 2-3% of the span
      act(() => { move(api) })
      const stood = { ...lw.last }
      const tick = AAA.map((b, i) => (i === last ? { ...b, c: b.c + 0.25 } : b))
      view.rerender(<Chart sym="AAA" bars={tick} date={null} onApi={onApi} />)
      await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
      const now = { ...lw.last }
      view.unmount()
      return { stood, now }
    }
    const pressed = await at((api) => { for (let i = 0; i < 5; i++) api.stepBar(-1) })
    expect(pressed.now).toEqual(pressed.stood)
    // CONTROL: the same distance, not the member's: the drift guard does re-pin it (so the line above can fail)
    const drifted = await at((api) => { api.stepBar(-9.5, { exact: true }) })
    expect(drifted.stood.to).toBeCloseTo(pressed.stood.to, 6)
    expect(drifted.now).not.toEqual(drifted.stood)
  })
  // owner 12-23 (seen on the built page): on the main chart every other press did nothing. The library applies a range at its
  // next draw; this file's mock applies it at once, so here the draw is held back as the browser holds it
  it('V14 the main chart\'s date follows every press, with the range applied at the next draw as the library does', async () => {
    let api = null
    let date = null
    const view = render(<Chart sym="AAA" bars={AAA} date={null} onApi={(a) => { api = a }} />)
    await waitFor(() => { expect(api).toBeTruthy(); expect(lw.last).toBeTruthy() })
    const last = AAA.length - 1
    lw.last = { from: last + 12 - 200, to: last + 12 }
    const nav = createDateBoxNav({
      meta: () => api.getDateMeta(), setDate: (v) => { date = v }, getDate: () => date, tf: 'D', presentRef: { current: null },
      stepPane: (d) => {
        const drawn = lw.last
        const to = api.stepBar(d)
        const set = lw.last
        lw.last = drawn                                      // not drawn yet: the read-back is still the old view
        queueMicrotask(() => { lw.last = set })
        return to
      },
    })
    for (const back of [1, 2, 3]) {
      await act(async () => { nav.stepBar(-1) })
      expect(date?.date, `press ${back}`).toBe(AAA[last - back].t)
    }
    await act(async () => { nav.stepBar(1) })
    expect(date?.date).toBe(AAA[last - 2].t)
    await act(async () => { nav.stepBar(1) })
    await act(async () => { nav.stepBar(1) })
    expect(date, 'back at the newest bar the date goes').toBe(null)
    view.unmount()
  })
})
