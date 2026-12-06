// (2026-12-06) THE REST OF A HIDDEN PASS'S SPLIT, APPLIED AT THE PRESS (StockChart `finishSplit`, on the date-nav API).
// A hidden full pass applies candles and volume in its task and every other series one per task, reporting after the
// last (StockChart.splitHidden.test.jsx H1). The press that wants the row sets what is left in its own task:
//   F1 mid-split (candles + volume applied, N series waiting, not reported): finishSplit() returns true, all N series
//      are set in that call (as many as the split sets by itself), the layer reports exactly once, in the same task
//   F2 NEVER A STAGED PAINT, NOTHING RE-RENDERED OR RECOMPUTED: the call sets only the waiting series (no candle or
//      volume write, no series set twice, no React commit, no chart made), and what each series ends on is what the
//      split's own tasks leave (the same values as a split left alone)
//   F3 a second call returns false and applies nothing; no later task applies or reports again; nothing is left
//      pending on the layer (the freshener's flush has nothing to run)
//   F4 no split pending (it finished by itself): false, nothing written, nothing reported
//   F5 a visible chart never has a remainder: false, nothing written
//   F6 a split a newer pass cancelled is never finished: only the newer row's series and report
//   F7 member documents still in the worker (H8): the series are set, the layer still reports nothing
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
const { hasPendingCurrent, flushCurrentNow } = await import('./chart/boardVisibility')

const commits = { n: 0 }
function Pane({ vis, bars = FIXTURE_BARS, sym = 'AAPL', onReport, onApi }) {
  return (
    <Profiler id="fs" onRender={() => { commits.n += 1 }}>
      <LayerPaintContext.Provider value={(r) => onReport?.(r)}>
        <BoardVisibilityContext.Provider value={vis}>
          <StockChart sym={sym} tf="D" chartId="split" barsOverride={bars} overlays={OVERLAYS} onDateNavApi={onApi} />
        </BoardVisibilityContext.Provider>
      </LayerPaintContext.Provider>
    </Profiler>
  )
}
const idle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)) })
const setsAt = (tick, kind) => lw.writes.filter((w) => w.op === 'set' && w.tick === tick && (!kind || w.kind === kind))
/** per series id, the value its last set ended on */
const endsOf = (writes) => { const m = new Map(); for (const w of writes) if (w.op === 'set' && w.kind === 'line') m.set(w.id, w.last?.value); return [...m.values()].sort((a, b) => a - b) }

/** Mount a layer (hidden unless `visible`), let its first pass settle, then hand it a NEW row in tick 1: the split pass. */
async function newRow({ visible = false } = {}) {
  const reports = []
  const box = { api: null }
  const onApi = (a) => { if (a) box.api = a }
  const onReport = (r) => reports.push(r)
  const vis = createBoardVisibility({ layer: true })
  if (!visible) vis.state = 'hidden'
  const view = render(<Pane vis={vis} onReport={onReport} onApi={onApi} />)
  await waitFor(() => expect(lw.setData).toBeGreaterThan(0))
  await idle()
  expect(typeof box.api?.finishSplit, 'the date-nav API carries finishSplit').toBe('function')
  lw.log.length = 0; lw.writes.length = 0; reports.length = 0
  lw.tick = 1
  act(() => { view.rerender(<Pane vis={vis} sym="BBBB" bars={BARS_B} onReport={onReport} onApi={onApi} />) })
  lw.tick = 2
  const rerender = (sym, bars) => act(() => { view.rerender(<Pane vis={vis} sym={sym} bars={bars} onReport={onReport} onApi={onApi} />) })
  return { vis, view, reports, api: () => box.api, mine: () => reports.filter((r) => r.sym === 'BBBB'), rerender }
}
/** What a split LEFT ALONE does: how many series its own tasks set, and what each ends on. */
async function splitAlone() {
  const x = await newRow()
  expect(setsAt(1, 'line'), 'NON-VACUITY: the pass was split').toEqual([])
  await idle()
  const own = setsAt(2)
  expect(x.mine().length).toBe(1)
  x.view.unmount()
  return { n: own.length, kinds: own.map((w) => w.kind).sort(), ends: endsOf(own) }
}

describe('finishSplit: the rest of a hidden pass, set in the caller task', () => {
  it('F1 mid-split: true, every waiting series set in the call, one report, in the same task', async () => {
    const ref = await splitAlone()
    expect(ref.n, 'NON-VACUITY: series wait behind candles and volume').toBeGreaterThanOrEqual(OVERLAYS.length)
    const x = await newRow()
    expect(setsAt(1).map((w) => w.kind), 'NON-VACUITY: candles applied in the pass').toContain('candle')
    expect(setsAt(1, 'line'), 'NON-VACUITY: mid-split, the averages wait').toEqual([])
    expect(x.mine(), 'NON-VACUITY: not reported').toEqual([])
    lw.tick = 3
    const got = x.api().finishSplit()   // (no act, no await: ONE synchronous call; everything below is read in the same task)
    expect(got).toBe(true)
    expect(setsAt(3).length, 'every waiting series, as many as the split sets by itself').toBe(ref.n)
    expect(setsAt(3).map((w) => w.kind).sort()).toEqual(ref.kinds)
    expect(x.mine().length, 'reported exactly once, inside the call').toBe(1)
    expect(x.mine()[0].bars.length).toBe(BARS_B.length)
    expect(x.mine()[0].tf).toBe('D')
    x.view.unmount()
  })

  it('F2 never staged, nothing re-rendered or recomputed: only the waiting series are set, each once, to what the split itself leaves', async () => {
    const ref = await splitAlone()
    const x = await newRow()
    const made = lw.created
    const before = commits.n
    lw.tick = 3
    let got
    act(() => { got = x.api().finishSplit() })   // (act: a state write inside the call would commit here and be counted)
    expect(got).toBe(true)
    expect(commits.n, 'finishSplit made React render').toBe(before)
    expect(lw.created, 'a chart was made').toBe(made)
    const mine = setsAt(3)
    expect(mine.filter((w) => w.kind === 'candle' || w.kind === 'hist' || w.kind === 'histogram'), 'candles / volume written again inside the press').toEqual([])
    expect(new Set(mine.map((w) => w.id)).size, 'a series set twice').toBe(mine.length)
    expect(lw.writes.filter((w) => w.tick === 3 && w.op === 'update'), 'a live update inside the call').toEqual([])
    // every series is on the chart at the report: what each ends on is what a split left alone ends on
    expect(endsOf(mine)).toEqual(ref.ends)
    // ...and the candles were on it before (tick 1), so the report names a layer with every series set
    const order = lw.writes.filter((w) => w.op === 'set').map((w) => w.tick)
    expect(order.filter((t) => t === 1).length, 'NON-VACUITY: candles and volume in the pass task').toBeGreaterThanOrEqual(1)
    x.view.unmount()
  })

  it('F3 a second call returns false and applies nothing; no later task applies or reports again; nothing left pending', async () => {
    const x = await newRow()
    expect(hasPendingCurrent(x.vis), 'NON-VACUITY: the split is the layer pending work').toBe(true)
    lw.tick = 3
    expect(x.api().finishSplit()).toBe(true)
    expect(hasPendingCurrent(x.vis), 'the finished split is still registered as pending work').toBe(false)
    lw.tick = 4
    expect(x.api().finishSplit()).toBe(false)
    expect(setsAt(4), 'the second call wrote').toEqual([])
    expect(x.mine().length, 'the second call reported').toBe(1)
    let n = -1
    act(() => { n = flushCurrentNow(x.vis) })
    expect(n, 'a flush after it ran something').toBe(0)
    lw.tick = 5
    await idle()
    expect(setsAt(5), "the split's own task applied a series again").toEqual([])
    expect(setsAt(4)).toEqual([])
    expect(x.mine().length, 'reported twice').toBe(1)
    x.view.unmount()
  })

  it('F4 no split pending (it finished by itself): false, nothing written, nothing reported', async () => {
    const x = await newRow()
    await idle()
    expect(x.mine().length, 'NON-VACUITY: the split finished and reported').toBe(1)
    const w = lw.writes.length
    const before = commits.n
    lw.tick = 3
    let got
    act(() => { got = x.api().finishSplit() })
    expect(got).toBe(false)
    expect(lw.writes.length).toBe(w)
    expect(x.reports.length).toBe(1)
    expect(commits.n).toBe(before)
    x.view.unmount()
  })

  it('F5 a visible chart never has a remainder: its pass set everything and reported; false, nothing written', async () => {
    const x = await newRow({ visible: true })
    expect(setsAt(1, 'line').length, 'NON-VACUITY: a visible pass is never split').toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(x.mine().length).toBe(1)
    const w = lw.writes.length
    lw.tick = 3
    expect(x.api().finishSplit()).toBe(false)
    expect(lw.writes.length).toBe(w)
    expect(x.mine().length).toBe(1)
    x.view.unmount()
  })

  it('F6 a split a newer pass cancelled is never finished: the newer row split is, and only the newer row reports', async () => {
    const x = await newRow()
    const BARS_C = FIXTURE_BARS.slice(0, 150)
    lw.tick = 4
    x.rerender('CCCC', BARS_C)
    lw.tick = 6
    expect(x.api().finishSplit(), 'the newer pass is itself a split with a remainder').toBe(true)
    const lines = setsAt(6, 'line')
    expect(lines.length).toBeGreaterThanOrEqual(OVERLAYS.length)
    expect(lines.every((w) => w.n <= BARS_C.length), 'an old row series was set by the call').toBe(true)
    expect(x.reports.map((r) => r.sym)).toEqual(['CCCC'])
    await idle()
    expect(x.reports.map((r) => r.sym)).toEqual(['CCCC'])
    x.view.unmount()
  })

  it('F7 member documents still in the worker: the series are set, the layer still reports nothing (never candles without their values)', async () => {
    hostPend.on = true
    try {
      const x = await newRow()
      lw.tick = 3
      expect(x.api().finishSplit()).toBe(true)
      expect(setsAt(3, 'line').length).toBeGreaterThanOrEqual(OVERLAYS.length)
      expect(x.mine(), 'reported while its values were in the worker').toEqual([])
      x.view.unmount()
    } finally { hostPend.on = false }
  })
})
