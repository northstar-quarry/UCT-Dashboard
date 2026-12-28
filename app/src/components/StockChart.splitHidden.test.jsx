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
//   H10 (2026-12-18) nor the pass of a layer a list ROW named (`rowAimUntil`, a resting mouse or a press): the same as H9
//   H11 (2026-12-28, `uct.press.tfUnsplit`, chart/tfUnsplit.js) nor the pass of the row a TIMEFRAME BUTTON named (`tfAim`): every
//       series and the report in its task. Only that row: another symbol, another timeframe or a lapsed mark is split as before
//   H12 ...and never a pass that would hand a line more than TF_UNSPLIT_MAX_ROWS rows
//   H9 (2026-12-17, the slow-PC typed sweeps) nor the pass of a layer a DECIDED typed name aims (`typedAimUntil`): every series
//      and the report in its task; once the aim lapsed, the next new row is split again
//   H5 the switch uct.splitHidden.off = '1' turns it off
//   H8 (2026-12-04) a hidden layer whose member documents are still in the worker (hostLanePendingFor) does NOT report
//      its row: a flip would show candles without their values; with nothing pending the same pass reports (H1)
//   H7 (rig 46981299642 owner@3: 'stale' with NOTHING waiting) a split still applying is the layer's PENDING work: the
//      press's freshener (flushCurrentNow) applies the rest and reports in its task; done, cancelled (a newer pass) or
//      unmounted, nothing is pending, and a cancelled split never reports its older row
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup, act, waitFor } from '@testing-library/react'

const lw = vi.hoisted(() => ({ log: [], writes: [], ids: 0, tick: 0, created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0 }))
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
    kind, id: ++lw.ids,
    // (`writes`: every setData AND update, in order, with the point it ends on: what the series holds last)
    setData(d) { lw.setData++; lw.log.push({ kind: this.kind, n: Array.isArray(d) ? d.length : 0, tick: lw.tick }); lw.writes.push({ op: 'set', id: this.id, kind: this.kind, n: Array.isArray(d) ? d.length : 0, last: Array.isArray(d) ? [...d].reverse().find((x) => x && (x.close !== undefined || x.value !== undefined)) || null : null, tick: lw.tick }) },
    update(p) { if (p && (p.close !== undefined || p.value !== undefined)) lw.writes.push({ op: 'update', id: this.id, kind: this.kind, last: p, tick: lw.tick }) }, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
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
// ⚡ (2026-12-04) H8: the worker's pending state for this chart's member documents, set by the test
const hostPend = vi.hoisted(() => ({ on: false }))
vi.mock('./chart/engine/hostLaneAsync', async (orig) => ({ ...(await orig()), hostLanePendingFor: () => hostPend.on }))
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
  Object.assign(lw, { log: [], writes: [], tick: 0, throwSetData: false, created: 0, removed: 0, setData: 0, autoSize: [], resize: [], last: null, subs: new Map(), reads: 0 })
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
/** What every average ends on after a clean, visible (never split) pass over `bars`: per line series, in creation order. */
async function referenceLines(bars) {
  const from = lw.writes.length
  const vis = createBoardVisibility({ layer: true })
  const v = render(<Pane vis={vis} sym="BBBB" bars={bars} />)
  await waitFor(() => expect(lw.writes.length).toBeGreaterThan(from))
  await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
  const fin = new Map()
  for (const w of lw.writes.slice(from)) if (w.kind === 'line') fin.set(w.id, w)
  v.unmount()
  return [...fin.values()].map((w) => w.last?.value).sort((a, b) => a - b)
}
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

  // H3e (review of #3801) the keep is for a NOOP re-run only: a re-run whose bars moved (the newest close changed, a row
  // appended) ends the split; the old row's averages never land over the new writes, and the one report names the new bars
  for (const [name, change] of [
    ['(i) the newest close changed', (bars) => bars.map((b, i) => (i === bars.length - 1 ? { ...b, c: b.c + 7, h: b.h + 7 } : b))],
    ['(ii) one row appended', (bars) => [...bars, { ...bars[bars.length - 1], t: '2026-02-21', o: 300, h: 301, l: 299, c: 300.5 }]],
  ]) {
    it(`H3e a same-symbol re-run mid-split whose bars moved, ${name}: written, no old average lands after it, one report of the new bars`, async () => {
      const reports = []
      const NEXT = change(BARS_B)
      const ref = await referenceLines(NEXT)   // (first: nothing else mounted writes while it reads)
      const { vis, view } = await hiddenNewRow(reports)
      expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line'), 'NON-VACUITY: the pass was split').toEqual([])
      lw.tick = 4
      const from = lw.writes.length
      act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={NEXT} onReport={(r) => reports.push(r)} />) })
      lw.tick = 5
      await idle()
      const after = lw.writes.slice(from)
      const lastC = NEXT[NEXT.length - 1].c
      // the candles carry the new newest bar
      const candleLast = after.filter((w) => w.kind === 'candle').at(-1)
      expect(candleLast?.last?.close, 'the re-run did not write the new newest candle').toBe(lastC)
      // per series, what it holds last: never an old-row set landing over a newer write
      const finalOf = new Map()
      for (const w of after) finalOf.set(w.id, w)
      // every average ends on what a clean pass over the NEW bars draws (a reference mount, visible: never split)
      const mineLines = [...finalOf.values()].filter((w) => w.kind === 'line').sort((a, b) => a.id - b.id).map((w) => w.last?.value).sort((a, b) => a - b)
      const pool = [...ref]
      for (const v of mineLines) {
        const k = pool.indexOf(v)
        expect(k, `an average ends on ${v}: not a value a clean pass over the new bars draws (${ref.join(', ')}): the OLD row landed`).toBeGreaterThanOrEqual(0)
        pool.splice(k, 1)
      }
      expect(after.filter((x) => x.kind === 'line').length, 'NON-VACUITY: the averages were written for the new bars').toBeGreaterThanOrEqual(OVERLAYS.length)
      const mine = reports.filter((r) => r.sym === 'BBBB')
      expect(mine.length, 'one report of the row').toBe(1)
      expect(mine[0].bars.length, 'the report names the new bars').toBe(NEXT.length)
      expect(mine[0].bars[mine[0].bars.length - 1].c).toBe(lastC)
      view.unmount()
    })
  }

  it('H3f (review of #3801) a KEPT split reports the newer pass: after a same-content re-run its report holds the latest committed bars', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    const REBUILT = BARS_B.map((b) => ({ ...b }))   // the same rows, a new array (a rebuilt answer of the same content)
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={REBUILT} onReport={(r) => reports.push(r)} />) })
    expect(lw.log.filter((x) => x.tick === 4 && x.kind === 'candle'), 'NON-VACUITY: the split was kept (no second full pass)').toEqual([])
    lw.tick = 5
    await idle()
    const mine = reports.filter((r) => r.sym === 'BBBB')
    expect(mine.length).toBe(1)
    expect(mine[0].bars[0], 'the kept split reported the ORIGINAL pass (its bars), not the newer one').toBe(REBUILT[0])
    view.unmount()
  })

  it('H3g (review of #3801) a kept split on a layer that is SHOWN is applied in the re-run own task, never left pending', async () => {
    const reports = []
    const { vis, view } = await hiddenNewRow(reports)
    lw.tick = 3
    // shown without the layer's own show hook running (the hardening: a re-run on a visible chart flushes by itself)
    vis.state = 'visible'
    lw.tick = 4
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    expect(lw.log.filter((x) => x.tick === 4 && x.kind === 'line').length, 'a visible chart kept the previous averages waiting').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length).toBe(1)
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

  it('H8 member documents still in the worker: the hidden pass reports nothing; nothing pending, it reports', async () => {
    hostPend.on = true
    try {
      const reports = []
      const { view } = await hiddenNewRow(reports)
      await idle()
      expect(lw.log.filter((x) => x.kind === 'line').length, 'NON-VACUITY: the split ran to its last series').toBeGreaterThanOrEqual(OVERLAYS.length)
      expect(reports.filter((r) => r.sym === 'BBBB'), 'reported while its values were in the worker').toEqual([])
      view.unmount()
    } finally { hostPend.on = false }
    const reports2 = []
    const r2 = await hiddenNewRow(reports2)
    await idle()
    expect(reports2.filter((r) => r.sym === 'BBBB').length, 'control: nothing pending, one report').toBe(1)
    r2.view.unmount()
  })

  // (2026-12-17, the slow-PC typed sweeps) the layer a DECIDED typed name aims (useDoubleBuffer `typedAimUntil`): the only press
  // left is Enter and it flips onto this layer, so its pass is whole (H1 is the control: the same row, no aim, split)
  it('H9 a hidden layer a decided typed name aims is not split: every series and the report in the pass task; once the aim lapsed, split again', async () => {
    const reports = []
    const vis = createBoardVisibility({ layer: true })
    vis.state = 'hidden'
    const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    lw.log.length = 0; reports.length = 0; lw.tick = 1
    vis.typedAimUntil = performance.now() + 60000
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    lw.tick = 2
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'candle').length, 'NON-VACUITY: the pass ran').toBeGreaterThan(0)
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length, 'an aimed layer was split: an average left for a later task').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length, 'the aimed layer did not report in its pass').toBe(1)
    await idle()
    expect(lw.log.filter((x) => x.tick === 2 && x.kind === 'line'), 'a series applied again after the pass').toEqual([])
    // the aim lapsed: the next new row is split again (the rule is the aim's, not the layer's)
    vis.typedAimUntil = performance.now() - 1
    lw.log.length = 0; reports.length = 0; lw.tick = 3
    act(() => { view.rerender(<Pane vis={vis} sym="CCCC" bars={FIXTURE_BARS} onReport={(r) => reports.push(r)} />) })
    lw.tick = 4
    expect(lw.log.filter((x) => x.tick === 3 && x.kind === 'line'), 'a lapsed aim still kept the pass whole').toEqual([])
    expect(reports.filter((r) => r.sym === 'CCCC'), 'reported before its series were applied').toEqual([])
    await idle()
    expect(reports.filter((r) => r.sym === 'CCCC').length).toBe(1)
    view.unmount()
  })

  // (2026-12-18, the slow-PC rig: a rest-named row reported 217 ms p50 after its re-target, 144 ms of it between the first pass and the
  // report) the layer a list ROW names (useDoubleBuffer `rowAimUntil`): the click is the press that follows, onto this layer
  it('H10 (2026-12-18) a hidden layer a list ROW named (rowAimUntil: a resting mouse, a press) is not split either: every series and the report in the pass task; once the aim lapsed, split again', async () => {
    const reports = []
    const vis = createBoardVisibility({ layer: true })
    vis.state = 'hidden'
    const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    lw.log.length = 0; reports.length = 0; lw.tick = 1
    vis.rowAimUntil = performance.now() + 60000
    act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={(r) => reports.push(r)} />) })
    lw.tick = 2
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'candle').length, 'NON-VACUITY: the pass ran').toBeGreaterThan(0)
    expect(lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length, 'an aimed layer was split: an average left for a later task').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(reports.filter((r) => r.sym === 'BBBB').length, 'the aimed layer did not report in its pass').toBe(1)
    await idle()
    expect(lw.log.filter((x) => x.tick === 2 && x.kind === 'line'), 'a series applied again after the pass').toEqual([])
    // the aim lapsed: the next new row is split again (the rule is the aim's, not the layer's)
    vis.rowAimUntil = performance.now() - 1
    lw.log.length = 0; reports.length = 0; lw.tick = 3
    act(() => { view.rerender(<Pane vis={vis} sym="CCCC" bars={FIXTURE_BARS} onReport={(r) => reports.push(r)} />) })
    lw.tick = 4
    expect(lw.log.filter((x) => x.tick === 3 && x.kind === 'line'), 'a lapsed aim still kept the pass whole').toEqual([])
    expect(reports.filter((r) => r.sym === 'CCCC'), 'reported before its series were applied').toEqual([])
    await idle()
    expect(reports.filter((r) => r.sym === 'CCCC').length).toBe(1)
    view.unmount()
  })

  it('H11 (red first) the row a timeframe button named is not split: every series and the report in the pass task; any other row is, as before', async () => {
    const reports = []
    const vis = createBoardVisibility({ layer: true })
    vis.state = 'hidden'
    const show = (sym, bars) => <Pane vis={vis} sym={sym} bars={bars} onReport={(r) => reports.push(r)} />
    const view = render(show('AAPL', FIXTURE_BARS))
    await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
    await idle()
    const pass = async (sym, bars, aim) => {
      vis.tfAim = aim
      lw.log.length = 0; reports.length = 0; lw.tick = 1
      act(() => { view.rerender(show(sym, bars)) })
      lw.tick = 2
      const inPass = { candle: lw.log.some((x) => x.tick === 1 && x.kind === 'candle'), lines: lw.log.filter((x) => x.tick === 1 && x.kind === 'line').length, reports: reports.length }
      await idle()
      return { ...inPass, linesLater: lw.log.filter((x) => x.tick === 2 && x.kind === 'line').length, reportsAll: reports.filter((r) => r.sym === sym).length }
    }
    const until = performance.now() + 60000
    const named = await pass('BBBB', BARS_B, { sym: 'bbbb', tf: 'D', until })
    expect(named.candle, 'NON-VACUITY: the pass ran').toBe(true)
    expect(named.lines, 'the named layer was split: an average left for a later task').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(named.reports, 'the named layer did not report in its pass').toBe(1)
    expect([named.linesLater, named.reportsAll]).toEqual([0, 1])
    // CONTROLS: the mark is the row's, for its time
    const split = { candle: true, lines: 0, reports: 0, reportsAll: 1 }
    expect(await pass('CCCC', FIXTURE_BARS, { sym: 'BBBB', tf: 'D', until }), 'another symbol').toMatchObject(split)
    expect(await pass('DDDD', BARS_B, { sym: 'DDDD', tf: '60', until }), 'another timeframe').toMatchObject(split)
    expect(await pass('EEEE', FIXTURE_BARS, { sym: 'EEEE', tf: 'D', until: performance.now() - 1 }), 'a lapsed mark').toMatchObject(split)
    expect(await pass('FFFF', BARS_B, null), 'no mark').toMatchObject(split)
    view.unmount()
  })

  it('H12 a pass that hands a line more than TF_UNSPLIT_MAX_ROWS rows stays split; one that hands it that many does not', async () => {
    const { TF_UNSPLIT_MAX_ROWS } = await import('./chart/tfUnsplit')
    const rows = (n) => Array.from({ length: n }, (_, i) => ({ t: new Date(Date.UTC(2026, 1, 20) - (n - 1 - i) * 86400000).toISOString().slice(0, 10), o: 10, h: 11, l: 9, c: 10 + (i % 7) / 10, v: 1000 }))
    const run = async (n) => {
      const reports = []
      const vis = createBoardVisibility({ layer: true })
      vis.state = 'hidden'
      const view = render(<Pane vis={vis} onReport={(r) => reports.push(r)} />)
      await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
      await idle()
      vis.tfAim = { sym: 'BBBB', tf: 'D', until: performance.now() + 60000 }
      lw.log.length = 0; reports.length = 0; lw.tick = 1
      act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={rows(n)} onReport={(r) => reports.push(r)} />) })
      lw.tick = 2
      // (this chart's bars are handed to it whole, `barsOverride`: every line is handed every row. A chart on the bar store is
      // handed the plot window, however deep it is: ChartPane.pressCommits PC4, tfUnsplit.test)
      const out = { candle: lw.log.some((x) => x.tick === 1 && x.kind === 'candle'), inPass: reports.length }
      await idle(); await idle()
      out.all = reports.filter((r) => r.sym === 'BBBB').length
      view.unmount(); cleanup()
      return out
    }
    expect(await run(TF_UNSPLIT_MAX_ROWS)).toEqual({ candle: true, inPass: 1, all: 1 })
    expect(await run(TF_UNSPLIT_MAX_ROWS + 1), 'every row handed to every line, in one task').toEqual({ candle: true, inPass: 0, all: 1 })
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
