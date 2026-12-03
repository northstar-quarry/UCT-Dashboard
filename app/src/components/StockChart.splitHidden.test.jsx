// (2026-11-28, the zoomed-out tc flip profile: a 56-75 ms task after each flip, the hidden layer's full pass of its new
// row setting every series at once) A HIDDEN LAYER'S FULL PASS IS SPLIT ACROSS TASKS, and a half-applied layer never
// reaches the screen:
//   H1 a hidden pass applies candles and volume in its own task; every other series (the averages) in later tasks; the
//      layer reports its row (layerPaint) only after the last
//   H2 a SHOW mid-split (the layer handle's change: a flip, a kept show, a board tab's return, a re-show) applies every
//      remaining series in the show's own task, then reports
//   H2b the same for a show of the BOARD the layer sits in (a kept board's return: its slot is shown within it)
//   H3 a NEWER pass mid-split cancels the old split: the old row's remaining series are never applied, and the newer pass
//      applies every series in full
//   H3b the same for a newer pass over the SAME row: every series ends applied (never a noop over dropped ones)
//   H3c (rig 47041480971: 13 of 216 tf presses restaged a hidden layer twice, the same row 5-50 ms apart) a re-run over
//       the SAME row with nothing new does not cancel the split: candles and volume are not set again, the split's own
//       tasks apply the averages, one report
//   H3d ...inside a SYNCHRONOUS pass (the press's freshener) the kept split's rest is applied and reported in it
//   H6 a hidden pass inside a SYNCHRONOUS pass (the press's freshener, #3082) is never split: series and report in it
//   H4 a visible pass is never split (every series in its task, the report in it)
//   H5 the switch uct.splitHidden.off = '1' turns it off
//   H7 (rig 46981299642 owner@3: 'stale' with NOTHING waiting) a split still applying is the layer's PENDING work: the
//      press's freshener (flushCurrentNow) applies the rest and reports in its task; done, cancelled (a newer pass) or
//      unmounted, nothing is pending, and a cancelled split never reports its older row
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act, waitFor } from '@testing-library/react'

const lw = vi.hoisted(() => ({ log: [], tick: 0, created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0 }))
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
  const mk = (kind) => ({
    kind,
    setData(d) { lw.setData++; lw.log.push({ kind: this.kind, n: Array.isArray(d) ? d.length : 0, tick: lw.tick }) }, update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    dataByIndex: () => { lw.reads++; return null }, getPane: () => { lw.reads++; return { getHeight: () => 300, paneIndex: () => 0 } },
    barsInLogicalRange: () => null, data: () => { lw.reads++; return [] }, seriesType: () => 'Candlestick',
  })
  // Same surface as the smoke harness, except timeScale() is a STABLE object whose
  // setVisibleLogicalRange forwards to the test spy (the smoke version is a no-op).
  const timeScale = track({
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => {
      lw.last = r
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
    addSeries: (type) => mk(type && type.__k ? type.__k : 'other'), addCandlestickSeries: () => mk('candle'), addHistogramSeries: () => mk('hist'),
    addLineSeries: () => mk('line'), addAreaSeries: () => mk('area'), addBarSeries: () => mk('bar'),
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
    CandlestickSeries: { __k: 'candle' }, HistogramSeries: { __k: 'hist' }, LineSeries: { __k: 'line' }, AreaSeries: { __k: 'area' }, BarSeries: { __k: 'bar' }, createSeriesMarkers: () => ({ setMarkers: () => {} }),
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

const BAR_DATES = Array.from({ length: 200 }, (_, i) =>
  new Date(Date.UTC(2026, 1, 20) - (199 - i) * 86400000).toISOString().slice(0, 10))
const FIXTURE_BARS = BAR_DATES.map((t, i) => ({ t, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 1000 + i }))

beforeEach(() => {
  cleanup()
  Object.assign(lw, { log: [], tick: 0, throwSetData: false, created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0 })
  loops.length = 0
  try { localStorage.clear() } catch { /* jsdom always has it */ }
  vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(String(url).includes('/api/bars/') ? { ticker: 'AAPL', bars: FIXTURE_BARS } : {}),
  })))
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
})

const { default: StockChart } = await import('./StockChart')
const { Profiler } = await import('react')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')

const { LayerPaintContext } = await import('./chart/layerPaint')

const OVERLAYS = [
  { enabled: true, type: 'EMA', period: 9, color: '#f00' },
  { enabled: true, type: 'SMA', period: 20, color: '#0f0' },
  { enabled: true, type: 'SMA', period: 50, color: '#00f' },
]
const BARS_B = FIXTURE_BARS.map((b) => ({ ...b, o: b.o + 1, h: b.h + 1, l: b.l + 1, c: b.c + 1 }))
function Pane({ vis, bars = FIXTURE_BARS, sym = 'AAPL', onReport }) {
  return (
    <LayerPaintContext.Provider value={(r) => onReport?.(r)}>
      <BoardVisibilityContext.Provider value={vis}>
        <StockChart sym={sym} tf="D" chartId="split" barsOverride={bars} overlays={OVERLAYS} />
      </BoardVisibilityContext.Provider>
    </LayerPaintContext.Provider>
  )
}
const lines = () => lw.log.filter((x) => x.kind === 'line')
const idle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)) })

/** Mount a hidden layer, let its first pass (which creates the series) settle, then hand it a NEW row: the split pass. */
async function hiddenNewRow(reports) {
  const vis = createBoardVisibility({ layer: true })
  vis.state = 'hidden'
  const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
  await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
  await idle()
  expect(lines().length, 'NON-VACUITY: the averages exist (their first pass created them)').toBeGreaterThan(0)
  lw.log.length = 0
  reports.length = 0
  lw.tick = 1
  act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
  lw.tick = 2
  return { vis, view }
}

describe('a hidden layer full pass is split across tasks', () => {
  it('H1 candles and volume in the pass task, the averages after it; the report after the last', async () => {
    const reports = []
    const { view } = await hiddenNewRow(reports)
    const inTask = lw.log.filter((x) => x.tick === 1).map((x) => x.kind)
    expect(inTask, 'candles in the pass').toContain('candle')
    expect(inTask.filter((k) => k === 'line'), 'an average applied inside the pass').toEqual([])
    expect(reports.filter((r) => r.sym === 'BBBB'), 'reported before its series were applied').toEqual([])
    await idle()
    expect(lw.log.filter((x) => x.tick === 2 && x.kind === 'line').length).toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBe(1)
    view.unmount()
  })

  it('H2 a SHOW mid-split applies every remaining series in the show own task, then reports', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    lw.tick = 3
    act(() => { vis.set('visible') })
    const atShow = lw.log.filter((x) => x.tick === 3 && x.kind === 'line').length
    expect(atShow, 'the layer reached the screen with its averages unapplied').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBe(1)
    await idle()
    expect(lw.log.filter((x) => x.tick === 3 && x.kind === 'line').length, 'a series applied twice').toBe(atShow)
    view.unmount()
  })

  it('H2b ...and so does a show of the BOARD the layer sits in (a kept board return: a slot shown in a hidden board)', async () => {
    const reports = []
    const board = createBoardVisibility({ layer: true })
    act(() => { board.set('hidden') })
    const slot = createBoardVisibility({ layer: true, parent: board })
    const view = render(<Pane vis={slot} onReport={(r) => reports.push(r)} />)
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    lw.log.length = 0; reports.length = 0; lw.tick = 1
    act(() => { view.rerender(<Pane vis={slot} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line'), 'NON-VACUITY: the pass was split').toEqual([])
    lw.tick = 3
    act(() => { board.set('visible') })
    expect(lw.log.filter((x) => x.tick === 3 && x.kind === 'line').length, 'the board showed a half-applied layer').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBe(1)
    view.unmount()
  })

  it('H3 a NEWER pass mid-split cancels it: the old row remaining series are never applied; the newer pass applies all', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    const BARS_C = FIXTURE_BARS.slice(0, 150)
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="CCCC" bars={BARS_C} onReport={(r) => reports.push(r)} />) })
    lw.tick = 5
    await idle()
    const linesAfter = lw.log.filter((x) => x.kind === 'line' && x.tick >= 4)
    expect(linesAfter.length, 'NON-VACUITY: the newer pass applied its averages').toBeGreaterThanOrEqual(OVERLAYS.length)
    // every average applied after the newer pass holds the NEWER row (150 bars of history, not the old 200)
    expect(linesAfter.every((x) => x.n <= BARS_C.length), 'an old row average was applied after the newer pass').toBe(true)
    expect(reports.map((r) => r.sym)).toEqual(['CCCC'])
    view.unmount()
  })

  it('H3b ...even a newer pass over the SAME row (a re-run with nothing new): it applies every series again, never a noop over what the cancel dropped', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    lw.tick = 5
    await idle()
    expect(lw.log.filter((x) => x.kind === 'line' && x.tick >= 4).length, 'the cancelled averages were never applied').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBeGreaterThanOrEqual(1)
    view.unmount()
  })

  it('H3c (rig 47041480971: the same row restaged twice) a re-run over the SAME row with nothing new lets the split finish: candles and volume are not set again, each average once, one report', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    const atPass = lw.log.filter((x) => x.tick === 1).map((x) => x.kind)
    expect(atPass, 'NON-VACUITY: the pass set the candles').toContain('candle')
    expect(atPass.filter((k) => k === 'line'), 'NON-VACUITY: the pass was split').toEqual([])
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    expect(lw.log.filter((x) => x.tick === 4 && (x.kind === 'candle' || x.kind === 'histogram')), 'the re-run set the candles / volume again: a second full pass of the same row').toEqual([])
    lw.tick = 5
    await idle()
    // the split's own tasks applied the averages (tick 5: after the re-run), and the re-run applied none itself
    expect(lw.log.filter((x) => x.kind === 'line' && x.tick === 4), 'the re-run applied averages itself').toEqual([])
    expect(lw.log.filter((x) => x.kind === 'line' && x.tick === 5).length, 'the split finished: every average applied').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length, 'one report of the row').toBe(1)
    view.unmount()
  })

  it('H3d ...and a same-row re-run inside a SYNCHRONOUS pass (the press freshener) applies the split rest and reports in it, never a second full pass', async () => {
    const { runSyncPass } = await import('./chart/boardVisibility')
    const { flushSync } = await import('react-dom')
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    lw.tick = 4
    act(() => { runSyncPass(() => flushSync(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })) })
    expect(lw.log.filter((x) => x.tick === 4 && x.kind === 'line').length, 'the synchronous pass left the split rest unapplied').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length, 'the synchronous pass did not report the row').toBe(1)
    expect(lw.log.filter((x) => x.tick === 4 && (x.kind === 'candle' || x.kind === 'histogram')), 'a second full pass of the same row').toEqual([])
    lw.tick = 5
    await idle()
    expect(lw.log.filter((x) => x.tick === 5 && x.kind === 'line'), 'a series applied again after the flush').toEqual([])
    expect(reports.filter((r) => r.sym === 'BBBB').length, 'reported twice').toBe(1)
    view.unmount()
  })

  it('H6 (review of #3141) a hidden pass inside a SYNCHRONOUS pass (the freshener) is never split: every series and the report in it', async () => {
    const { runSyncPass } = await import('./chart/boardVisibility')
    const { flushSync } = await import('react-dom')
    const reports = []
    const vis = createBoardVisibility({ layer: true })
    vis.state = 'hidden'
    const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    lw.log.length = 0; reports.length = 0; lw.tick = 1
    // a full plan (a prepended history page: the same row, more bars), brought current synchronously
    const DEEPER = [...BAR_DATES.slice(0, 50).map((t, i) => ({ t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: 5, h: 6, l: 4, c: 5.5, v: 10 })), ...FIXTURE_BARS]
    act(() => { runSyncPass(() => flushSync(() => { view.rerender(<Pane vis={vis} bars={DEEPER} onReport={(r) => reports.push(r)} />) })) })
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length, 'a synchronous pass was split').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'AAPL').length, 'NON-VACUITY: the synchronous pass reported').toBeGreaterThanOrEqual(1)
    view.unmount()
  })

  it('H4 a visible pass is never split', async () => {
    const reports = []
    const vis = createBoardVisibility({ layer: true })
    const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    lw.log.length = 0; reports.length = 0; lw.tick = 1
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    lw.tick = 2
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length).toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBe(1)
    view.unmount()
  })

  it("H7 mid-split the layer has pending work; the freshener's flush applies the rest and reports in its own task", async () => {
    const { hasPendingCurrent, flushCurrentNow } = await import('./chart/boardVisibility')
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    expect(reports.filter((r) => r.sym === 'BBBB'), 'NON-VACUITY: mid-split, not yet reported').toEqual([])
    expect(hasPendingCurrent(vis), 'a split still applying is not pending work').toBe(true)
    lw.tick = 3
    let n = 0
    act(() => { n = flushCurrentNow(vis) })
    expect(n).toBeGreaterThanOrEqual(1)
    expect(lw.log.filter((x) => x.tick === 3 && x.kind === 'line').length, 'the flush left averages unapplied').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.map((r) => r.sym), 'the flush did not report the row in its task').toEqual(['BBBB'])
    expect(hasPendingCurrent(vis), 'still pending after the flush').toBe(false)
    await idle()
    expect(reports.map((r) => r.sym), 'reported twice').toEqual(['BBBB'])
    view.unmount()
  })

  it('H7b a split that finishes on its own, or is unmounted, leaves nothing pending', async () => {
    const { hasPendingCurrent } = await import('./chart/boardVisibility')
    const reports = []
    const a = await hiddenNewRow(reports)
    expect(hasPendingCurrent(a.vis), 'NON-VACUITY').toBe(true)
    await idle()
    expect(reports.map((r) => r.sym)).toEqual(['BBBB'])
    expect(hasPendingCurrent(a.vis)).toBe(false)
    a.view.unmount()
    const b = await hiddenNewRow([])
    expect(hasPendingCurrent(b.vis), 'NON-VACUITY').toBe(true)
    b.view.unmount()
    expect(hasPendingCurrent(b.vis)).toBe(false)
  })

  it('H7c a split a newer pass cancelled is never flushed: only the newer row reports', async () => {
    const { flushCurrentNow } = await import('./chart/boardVisibility')
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="CCCC" bars={FIXTURE_BARS.slice(0, 150)} onReport={(r) => reports.push(r)} />) })
    act(() => { flushCurrentNow(vis) })
    await idle()
    expect(reports.map((r) => r.sym)).toEqual(['CCCC'])
    view.unmount()
  })

  it('H5 the switch turns it off', async () => {
    localStorage.setItem('uct.splitHidden.off', '1')
    const reports = []
    await hiddenNewRow(reports)
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length).toBeGreaterThanOrEqual(OVERLAYS.length)
    localStorage.removeItem('uct.splitHidden.off')
  })
})
