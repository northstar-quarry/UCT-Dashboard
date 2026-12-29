// app/src/components/StockChart.typedDate.test.jsx
//
// ⚡⚡ (2026-12-29, the dates lane; chart/pressSwitch `uct.press.typedDate`) A TYPED DATE ON TWO REAL CHARTS, on the library members run and
// the real bar store: the double buffer's two layers (useDoubleBuffer), daily bars, the row ahead on the hidden one.
//   P1 ENTER SHOWS ONE PICTURE: the view of the chart in front at the first frame after Enter is the view two seconds later; it was the
//      layer that drew the date while it was typed, and neither chart is handed a row or a frame in the press
//   P2 NOTHING MOVES BEFORE ENTER: from the first digit to Enter the chart in front draws nothing and holds its view
//   P3 THE SAME PICTURE AS TODAY'S ENTER: with the switch off, the chart that Enter redraws makes, call for call, the drawing the
//      swapped one makes (one full redraw of each, recorded)
//   P4 Enter 5 ms after the last digit, before the drawing began: today's path, the same picture, and nothing is drawn twice
//   P5 the member's last-price line on: today's path. Without that rule the swapped chart draws one line today's Enter hides
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { memo, useMemo, useRef } from 'react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const DATE = '2015-03-13'
const DAYS = []
for (let ms = Date.UTC(2009, 0, 5); ms <= Date.UTC(2026, 10, 13); ms += 86_400_000) { const wd = new Date(ms).getUTCDay(); if (wd && wd !== 6) DAYS.push(new Date(ms).toISOString().slice(0, 10)) }
const rowsOf = (sym) => { const k = sym === 'AAA' ? 1 : 3; return DAYS.map((t, i) => { const c = 40 * k + Math.sin(i / 23) * 9 * k + i * 0.01; return { t, o: c - 0.3, h: c + 0.9, l: c - 1.1, c, v: 100000 + ((i * 7919 * k) % 900000) } }) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 20_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(15) } return false }

let M, rec, draws, was
beforeEach(async () => {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  localStorage.clear()
  was = globalThis.IS_REACT_ACT_ENVIRONMENT
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const m = /\/api\/bars\/(AAA|BBB)\?tf=D(&|$)/.exec(String(url))
    return Promise.resolve(json(m ? { ticker: m[1], tf: 'D', bars: rowsOf(m[1]), newest_bar_is_forming: false } : {}))
  }))
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    db: await import('./chart/useDoubleBuffer'), dbm: await import('./chart/doubleBuffer'), ps: await import('./chart/pressSwitch'),
    nf: await import('./chart/neighborFrames'), bv: await import('./chart/boardVisibility'),
    paint: (await import('./chart/layerPaint')).LayerPaintContext, look: (await import('./chart/pane/paneLook')).PANE_LOOK,
  }))
  M.nf.__setNeighborFramesForTests(true)
  M.nf.publishScanNeighbors('AAA', ['BBB'], [])
  M.dbm.__setDoubleBufferForTests(true)
  M.dbm.__resetDoubleBufferStatsForTests()
  M.bv.__resetPressRenderForTests()
  rec = installRecordingCanvas()
  // every canvas call, counted by the layer it is in (none: a canvas not in a layer)
  draws = { 0: 0, 1: 0 }
  const get = HTMLCanvasElement.prototype.getContext, ctx = get.call(null)
  const spies = {}
  for (const i of [0, 1]) spies[i] = new Proxy({}, { get: (_t, k) => { if (k === 'clearRect' || k === 'fillRect' || k === 'stroke' || k === 'fill') draws[i] += 1; return ctx[k] }, set: (_t, k, v) => { ctx[k] = v; return true } })
  HTMLCanvasElement.prototype.getContext = function getContext() { const l = this?.closest?.('[data-layer]')?.getAttribute('data-layer'); return l == null ? ctx : spies[l] }
}, 90_000)
afterEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = was; cleanup(); vi.unstubAllGlobals(); M.ps.__setPressTypedDateForTests(null); M.dbm.__setDoubleBufferForTests(null); M.nf.__setNeighborFramesForTests(null) })

/** The widget's two layers, as ChartWidget renders them (a layer's props are its symbol, timeframe and date alone). */
function host(more = {}) {
  const { StockChart, db, bv, paint: Paint, look } = M
  const box = { db: null, inst: [null, null], els: [null, null], renders: [0, 0] }
  const SETTINGS = Object.freeze({ s: 1 }), RELEASE = () => {}
  const Layer = memo(function Layer({ i, sym, tf, date, width }) {
    box.renders[i] += 1
    const onApi = useMemo(() => (api) => { box.inst[i] = api ? { getDateMeta: (o) => api.getDateMeta?.(o), viewDo: (op, a) => api[op]?.(a), finishSplit: () => api.finishSplit?.(), focus: () => {} } : null }, [i])
    return <StockChart {...look} {...more} sym={sym} tf={tf} backgroundWarm={false} liveUpdates={false} onDateNavApi={onApi}
      anchorDate={date} anchorWidth={width} hideAnchorMarker={date ? true : undefined} onAnchorRelease={date ? RELEASE : undefined} />
  })
  function Host({ anchor }) {
    const scope = useRef({}), member = useRef({ m: 1 })
    const d = db.useDoubleBuffer({ eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D'], settings: SETTINGS, cutoff: null, anchor, scope: scope.current, member: member.current, parentVis: null,
      panes: () => box.inst, layerEls: () => box.els })
    box.db = d
    return d.handles.map((h, i) => {
      if (!d.syms[i]) return null
      const a = db.anchorOfKey(db.layerAnchorOf(d, i, anchor))
      return (
        <div key={i} data-layer={i} ref={(el) => { box.els[i] = el }}>
          <bv.BoardVisibilityContext.Provider value={h}><Paint.Provider value={d.reporters[i]}>
            <Layer i={i} sym={d.syms[i]} tf={d.tfs[i]} date={a ? a.date : null} width={a ? a.width : null} />
          </Paint.Provider></bv.BoardVisibilityContext.Provider>
        </div>
      )
    })
  }
  const v = render(<Host anchor={null} />)
  box.go = (anchor) => { box.db.enterDate(anchor); v.rerender(<Host anchor={anchor} />) }
  return box
}
const chartIn = (box, i) => S.charts.find((c) => { try { return box.els[i]?.contains(c.chartElement()) } catch { return false } })
const viewOf = (box, i) => { const m = box.inst[i]?.getDateMeta(); return m?.frame ? { from: Math.round(m.frame.fromRight * 10) / 10, to: Math.round(m.frame.toRight * 10) / 10, last: m.rightMs } : null }
const work = () => S.calls.filter((c) => c.m === 'setData' || c.m === 'update' || c.m === 'frame').length

/** AAA in front with BBB drawn ahead; the date typed; Enter `after` ms later. */
async function press({ on, after, more }) {
  M.ps.__setPressTypedDateForTests(on)
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  const box = host(more)
  expect(await until(() => box.db.syms[1] === 'BBB' && viewOf(box, 0) && viewOf(box, 1)), 'both layers up, the row ahead on the hidden one').toBe(true)
  await wait(700)
  expect(box.db.front).toBe(0)
  const f0 = viewOf(box, 0), width = f0.from - f0.to
  const key = `${DATE}|${width}`
  const before = draws[0], renders0 = box.renders[0]
  box.db.prepareDate(key)
  await wait(after)
  const typed = { drawn: draws[0] - before, view: viewOf(box, 0), was: f0, renders: box.renders[0] - renders0, layer: M.db.anchorBaseOf(box.db.anchs[1]), key }
  const w0 = work(), r0 = box.renders.slice()
  act(() => { box.go(key) })
  const inPress = { work: work() - w0, renders: box.renders.map((n, i) => n - r0[i]) }
  // the first frame after Enter: the library's own, then ours
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
  const front = box.db.front
  const first = viewOf(box, front)
  await wait(2000)
  return { box, front, first, end: viewOf(box, front), typed, inPress, log: M.dbm.doubleBufferStats().log.filter((e) => e.press === 'date'), stats: M.dbm.doubleBufferStats().typedDate }
}
const rightDay = (ms) => new Date(ms).toISOString().slice(0, 10)

describe('a typed date on two real charts', () => {
  it('P1 P2 Enter shows the layer that drew the date: one view, no row handed over in the press, nothing moved before it', async () => {
    const r = await press({ on: true, after: 400 })
    expect(r.typed.layer, 'NON-VACUITY: the hidden layer was set to the date').toBe(r.typed.key)
    expect(r.typed.drawn, 'P2 the chart in front drew while the date was typed').toBe(0)
    expect(r.typed.renders).toBe(0)
    expect(r.typed.view).toEqual(r.typed.was)
    expect(r.log.map((e) => e.why), JSON.stringify(r.log)).toEqual(['flip'])
    expect(r.front, 'P1 the layer is in front').toBe(1)
    expect(r.inPress, 'the press did chart work').toEqual({ work: 0, renders: [0, 0] })
    expect(rightDay(r.first.last)).toBe(DATE)
    expect(r.first, 'the first frame after Enter is the view 2 s later').toEqual(r.end)
    expect(r.box.db.syms[0], 'the old front is on the row ahead, at the date').toBe('BBB')
    expect(viewOf(r.box, 0)).toMatchObject({ last: r.end.last })
  }, 90_000)

  it('P3 the same picture as today\'s Enter, call for call', async () => {
    const drawing = async (on) => {
      const r = await press({ on, after: 400 })
      const chart = chartIn(r.box, r.front)
      expect(chart, 'the chart in front').toBeTruthy()
      const out = { front: r.front, end: r.end, calls: rec.drawingOf(chart) }
      cleanup()
      M.dbm.__resetDoubleBufferStatsForTests(); M.nf.__resetScanForTests(); M.nf.publishScanNeighbors('AAA', ['BBB'], [])
      return out
    }
    const today = await drawing(false), swapped = await drawing(true)
    expect([today.front, swapped.front], 'NON-VACUITY: one was redrawn, the other swapped').toEqual([0, 1])
    expect(swapped.end).toEqual(today.end)
    expect(today.calls.length).toBeGreaterThan(500)
    const at = today.calls.findIndex((c, i) => c !== swapped.calls[i])
    expect(at, `first difference: ${today.calls.slice(at, at + 3)} / ${swapped.calls.slice(at, at + 3)} of ${today.calls.length} / ${swapped.calls.length}`).toBe(-1)
    expect(swapped.calls.length).toBe(today.calls.length)
  }, 120_000)

  it('P5 the member\'s last-price line on: nothing is drawn ahead, Enter takes today\'s path', async () => {
    const r = await press({ on: true, after: 400, more: { hidePriceLine: false } })
    expect(r.box.inst[0].getDateMeta().priceLine ?? null, 'NON-VACUITY: read off the chart').not.toBe(null)
    expect(r.stats).toMatchObject({ drawn: 0, held: { 'price-line': 1 } })
    expect(r.front).toBe(0)
    expect(r.log).toEqual([])
    expect(rightDay(r.end.last)).toBe(DATE)
  }, 90_000)

  it('P4 Enter before the drawing began: today\'s path, and the date is drawn once', async () => {
    const r = await press({ on: true, after: 0 })
    expect(r.stats).toMatchObject({ drawn: 0, dropped: 1 })
    expect(r.front, 'the front drew the date').toBe(0)
    expect(r.log).toEqual([])
    expect(rightDay(r.end.last)).toBe(DATE)
    expect(r.box.db.syms[1], 'the hidden layer kept the row ahead').toBe('BBB')
  }, 90_000)
})
