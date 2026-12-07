// THE FRAME A VIEW-LOCKED CHART ENDS ON AFTER A SYMBOL SWITCH, HIDDEN AND SHOWN (2026-12-06), on the REAL StockChart and
// the REAL chart library (the production build as the build patches it, src/testing/chartLibraryBuilds), which applies a
// range and a right offset at its next DRAW. The draws are driven by the test (requestAnimationFrame is held and run by
// `draw()`), so "a draw landed before the split's last series" is a stated step and not the runner's timing.
//   T1 (rule A, the never-blank backstop judges the frame the pass set): a hidden layer under a horizontal view lock goes
//      from a symbol with 780 rows to one with 390; the previous range (400..802) lies past the new last index (389).
//      It ends on the lock's frame, not the pin.
//   T2 (rule B, a split pass restates its frame on the final axis before it reports): the same layer goes to a symbol
//      whose last bar is 11 buckets earlier. Three shapes, each ending on the lock's frame once the split has reported
//      and the library has drawn (without the restate: 11 bars left of it):
//        T2  a draw lands while the averages still hold the previous symbol's rows;
//        T2b no draw between the pass and the split's end (the pass's own offset is still waiting in the library);
//        T2c equal row counts (the pass's frame equals the range before it, so the pass states no offset at all).
//   T3 the same switches on a SHOWN chart end on the same frame.
//   T4 a data pass that sets no frame leaves a panned view alone; a blank view read in such a pass is still re-pinned.
//   T5 AT THE INSTANT OF THE REPORT, before any draw, getDateMeta already reads the lock's frame (the library's own
//      read-back is still the view before it): a press that ends the split in its own task decides on that read.
// Synthetic prices only.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'

const S = vi.hoisted(() => ({ chart: null, frames: [], scrolls: [], fakeRange: null }))
vi.mock('lightweight-charts', async () => {
  const builds = await import('../testing/chartLibraryBuilds')
  builds.stubCanvasForChartLibrary()
  const lib = (await builds.loadChartLibraryBuilds()).patched
  const createChart = (el, options) => {
    const chart = lib.createChart(el, { ...(options || {}), autoSize: false, width: 900, height: 500 })
    const ts = chart.timeScale()
    const setRange = ts.setVisibleLogicalRange.bind(ts)
    ts.setVisibleLogicalRange = (r) => { S.frames.push(r ? { from: r.from, to: r.to } : r); return setRange(r) }
    // (T4b) what the chart reads back as its visible range, for one pass: the library itself never holds a blank one
    const getRange = ts.getVisibleLogicalRange.bind(ts)
    ts.getVisibleLogicalRange = () => (S.fakeRange ? { ...S.fakeRange } : getRange())
    const scroll = ts.scrollToPosition.bind(ts)
    ts.scrollToPosition = (p, a) => { S.scrolls.push(p); return scroll(p, a) }
    S.chart = chart
    return chart
  }
  return { ...lib, createChart }
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())

const { default: StockChart } = await import('./StockChart')
const { BoardVisibilityContext, createBoardVisibility } = await import('./chart/boardVisibility')
const { LayerPaintContext } = await import('./chart/layerPaint')

// 5-minute RTH rows, Mon 2026-11-02 .. Fri 2026-11-13 (EST: 09:30 = 14:30 UTC), 78 a session
const DAYS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13]
const ALL_T = DAYS.flatMap((d) => Array.from({ length: 78 }, (_, i) => Date.UTC(2026, 10, d, 14, 30) / 1000 + i * 300))
const bar = (t, i, k) => { const c = 40 * k + Math.sin(i / 11) * 3 * k + i * 0.001; return { t, o: c - 0.2, h: c + 0.5, l: c - 0.6, c, v: 1000 + ((i * 7919 * k) % 500) } }
const rowsOf = (from, to, k) => ALL_T.slice(from, to).map((t, i) => bar(t, i, k))

const KEY = 'uct.charts.viewLock.hlf'
const LOCK = { anchorFrac: 0.94319, width: 401.3, tf: '5', top: null, bottom: null }
const OVERLAYS = [
  { enabled: true, type: 'EMA', period: 9, color: '#f00' },
  { enabled: true, type: 'SMA', period: 20, color: '#0f0' },
  { enabled: true, type: 'SMA', period: 50, color: '#00f' },
]
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

let api = null
function Pane({ vis, bars, sym, onReport }) {
  return (
    <LayerPaintContext.Provider value={(r) => onReport?.(r)}>
      <BoardVisibilityContext.Provider value={vis}>
        <StockChart sym={sym} tf="5" chartId="hlf" barsOverride={bars} overlays={OVERLAYS} viewLockKey={KEY}
          backgroundWarm={false} forceExtendedHours={false} onDateNavApi={(a) => { if (a) api = a }} />
      </BoardVisibilityContext.Provider>
    </LayerPaintContext.Provider>
  )
}
const { pinNewestRange } = await import('./chart/rightMargin')

// the library's draws, run by the test while `raf.manual`
const realRaf = window.requestAnimationFrame.bind(window)
const raf = { manual: false, q: [] }
window.requestAnimationFrame = (cb) => { if (!raf.manual) return realRaf(cb); raf.q.push(cb); return 100000 + raf.q.length }
const draw = () => act(() => { const q = raf.q.splice(0); for (const cb of q) cb(performance.now()) })

const WANT = { fromRight: LOCK.anchorFrac * LOCK.width, toRight: (LOCK.anchorFrac - 1) * LOCK.width }   // 378.50, -22.80
const frameOf = () => { const f = api.getDateMeta().frame; return { fromRight: f.fromRight, toRight: f.toRight } }
const expectLockFrame = (what) => {
  const f = frameOf()
  expect(Math.abs(f.fromRight - WANT.fromRight), `${what}: fromRight ${f.fromRight}, the lock's is ${WANT.fromRight}`).toBeLessThanOrEqual(0.01)
  expect(Math.abs(f.toRight - WANT.toRight), `${what}: toRight ${f.toRight}, the lock's is ${WANT.toRight}`).toBeLessThanOrEqual(0.01)
}
const seriesOf = (type) => S.chart.panes().flatMap((p) => p.getSeries()).filter((s) => s.seriesType() === type)
const candles = () => seriesOf('Candlestick')[0]

// A: 780 rows. FEWER: its last 390 (the same last bar). EARLIER: 669 rows ending 11 buckets before A2's last bar.
const A = rowsOf(0, 780, 1)
const FEWER = rowsOf(390, 780, 2)
const A2 = rowsOf(11, 780, 1)
const K = 11
const EARLIER = rowsOf(100, 780 - K, 2)
// ...and one with A2's row count (769) ending the same 11 buckets earlier
const EARLIER_EQ = rowsOf(0, 780 - K, 2)

beforeEach(() => { cleanup(); localStorage.clear(); S.frames.length = 0; S.scrolls.length = 0; S.fakeRange = null; api = null; raf.manual = false; raf.q.length = 0 })

/** Mount `from` under the lock and let it settle; then hand the layer `to` (the switch's pass), draws held. */
async function switched(from, to, { hidden }) {
  localStorage.setItem(KEY, JSON.stringify(LOCK))
  const vis = createBoardVisibility({ layer: true })
  if (hidden) vis.state = 'hidden'
  const reports = []
  const at = { report: null, library: null }   // what getDateMeta and the library read inside the report, before any draw
  const el = (sym, bars) => <Pane vis={vis} sym={sym} bars={bars} onReport={(r) => {
    reports.push(r.sym)
    if (r.sym === 'BBBB') { at.report = frameOf(); at.library = S.chart.timeScale().getVisibleLogicalRange() }
  }} />
  const view = render(el('AAAA', from))
  await wait(600)
  expect(api.getDateMeta().frame.locked, 'the chart holds the lock').toBe(true)
  expectLockFrame('the first symbol')
  const before = S.chart.timeScale().getVisibleLogicalRange()
  S.frames.length = 0; S.scrolls.length = 0; reports.length = 0
  raf.manual = true
  act(() => { view.rerender(el('BBBB', to)) })
  const inPass = { reported: reports.includes('BBBB'), lines: seriesOf('Line').map((s) => s.data().length) }
  return { view, reports, before, inPass, at }
}
/** The split's last series applied and the layer reported (its tasks are the chart's own; no draw is run here). */
async function untilReported(reports) {
  for (let i = 0; i < 400 && !reports.includes('BBBB'); i++) await wait(5)
  expect(reports.filter((s) => s === 'BBBB').length, 'the layer reported its row once').toBe(1)
}

describe('a view-locked chart ends a symbol switch on its lock frame', () => {
  for (const drawFirst of [true, false]) {
    it(`T1 hidden, to a symbol with fewer rows (the previous range past its last bar), ${drawFirst ? 'a draw' : 'no draw'} before the split ends: the lock frame, not the pin`, async () => {
      const c = await switched(A, FEWER, { hidden: true })
      expect(c.before.from, 'NON-VACUITY: the previous range lies past the new last index').toBeGreaterThan(FEWER.length - 1)
      expect(c.inPass.reported, 'NON-VACUITY: the pass was split (no report in it)').toBe(false)
      expect(candles().data().length).toBe(FEWER.length)
      if (drawFirst) await draw()
      await untilReported(c.reports)
      await draw(); await draw()
      // the pass set the lock's frame, and nothing replaced it
      const lastIdx = FEWER.length - 1
      expect(S.frames.length, `the frames the pass set: ${JSON.stringify(S.frames)}`).toBe(1)
      expect(S.frames[0].from).toBeCloseTo(lastIdx - WANT.fromRight, 6)
      expect(S.frames[0].to).toBeCloseTo(lastIdx - WANT.toRight, 6)
      expectLockFrame('after the split')
      c.view.unmount()
    }, 30000)
  }

  for (const [id, name, to, drawFirst] of [
    ['T2', 'a draw while the averages hold the previous rows', EARLIER, true],
    ['T2b', 'no draw between the pass and the end of the split', EARLIER, false],
    ['T2c', 'equal row counts (the pass states no offset)', EARLIER_EQ, false],
    ['T2d', 'equal row counts, a draw while the averages hold the previous rows', EARLIER_EQ, true],
  ]) {
    it(`${id} hidden, to a symbol whose last bar is 11 buckets earlier, ${name}: the lock frame once the split has reported and the library has drawn`, async () => {
      const c = await switched(A2, to, { hidden: true })
      expect(A2[A2.length - 1].t - to[to.length - 1].t, 'NON-VACUITY: the new last bar is 11 buckets earlier').toBe(K * 300)
      expect(c.before.from, 'NON-VACUITY: the previous range holds real bars of the new symbol (rule A is not in play)').toBeLessThan(to.length - 1)
      expect(c.inPass.reported, 'NON-VACUITY: the pass was split (no report in it)').toBe(false)
      expect(c.inPass.lines.length, 'NON-VACUITY: later tasks exist (the averages)').toBeGreaterThanOrEqual(OVERLAYS.length)
      if (to === EARLIER_EQ) {
        expect(to.length, 'NON-VACUITY: equal row counts').toBe(A2.length)
        expect(S.scrolls, 'NON-VACUITY: the pass stated no offset (its frame equals the range before it)').toEqual([])
      } else {
        expect(S.scrolls.length, 'NON-VACUITY: the pass stated its right offset').toBe(1)
        // ...on an axis that still held the previous symbol's later points: K short of the frame's own
        expect(S.scrolls[0]).toBeCloseTo(-WANT.toRight - K, 6)
      }
      if (drawFirst) {
        await draw()
        expect(c.reports.includes('BBBB'), 'NON-VACUITY: the draw landed before the split ended').toBe(false)
      }
      await untilReported(c.reports)
      await draw()
      // no mirror, no restoreView: only the pass and its split have written the view
      expectLockFrame('after the split and one draw')
      expect(S.scrolls[S.scrolls.length - 1], 'the offset restated on the final axis').toBeCloseTo(-WANT.toRight, 6)
      await draw(); await wait(50)
      expectLockFrame('and it stays')
      c.view.unmount()
    }, 30000)
  }

  for (const [name, from, to, drawFirst] of [
    ['a last bar 11 buckets earlier, a draw mid-split', A2, EARLIER, true],
    ['a last bar 11 buckets earlier, no draw', A2, EARLIER, false],
    ['equal row counts, a draw mid-split', A2, EARLIER_EQ, true],
    ['equal row counts, no draw', A2, EARLIER_EQ, false],
    ['fewer rows, a draw mid-split', A, FEWER, true],
  ]) {
    it(`T5 hidden, ${name}: getDateMeta reads the lock frame inside the report, before any draw`, async () => {
      const c = await switched(from, to, { hidden: true })
      if (drawFirst) await draw()
      await untilReported(c.reports)
      const f = c.at.report
      expect(Math.abs(f.fromRight - WANT.fromRight), `at the report: fromRight ${f.fromRight}, the lock's is ${WANT.fromRight} (the library read ${JSON.stringify(c.at.library)})`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(f.toRight - WANT.toRight), `at the report: toRight ${f.toRight}, the lock's is ${WANT.toRight}`).toBeLessThanOrEqual(0.01)
      // eslint-disable-next-line no-console
      console.log(`[T5 ${name}] at the report the library read back ${JSON.stringify(c.at.library)} = toRight ${to.length - 1 - c.at.library.to}`)
      // ...and the same after the draw, now from the library itself
      await draw()
      expectLockFrame('after the draw')
      expect(S.chart.timeScale().getVisibleLogicalRange().to, 'the library applied it').toBeCloseTo(to.length - 1 - WANT.toRight, 6)
      c.view.unmount()
    }, 30000)
  }

  for (const [name, from, to] of [['fewer rows', A, FEWER], ['a last bar 11 buckets earlier', A2, EARLIER], ['a last bar 11 buckets earlier and equal row counts', A2, EARLIER_EQ]]) {
    it(`T3 shown, to a symbol with ${name}: the same lock frame`, async () => {
      const c = await switched(from, to, { hidden: false })
      expect(c.inPass.reported, 'NON-VACUITY: a shown pass is never split (it reported in the pass)').toBe(true)
      await draw(); await draw()
      expect(candles().data().length).toBe(to.length)
      expectLockFrame('the shown chart')
      c.view.unmount()
    }, 30000)
  }
})

describe('T4 the never-blank backstop, in a pass that sets no frame', () => {
  const changed = (bars, i) => bars.map((x, k) => (k === i ? { ...x, c: x.c + 0.1, h: x.h + 0.2 } : x))
  async function mounted() {
    const vis = createBoardVisibility({ layer: true })
    const el = (bars) => <Pane vis={vis} sym="AAAA" bars={bars} />
    const view = render(el(A))
    await wait(600)
    return { view, el }
  }

  it('a view panned to real bars: a data pass changes nothing', async () => {
    const { view, el } = await mounted()
    act(() => { S.chart.timeScale().setVisibleLogicalRange({ from: 100, to: 300 }) })
    await wait(200)
    expect(S.chart.timeScale().getVisibleLogicalRange()).toEqual({ from: 100, to: 300 })
    S.frames.length = 0; S.scrolls.length = 0
    const NEXT = changed(A, 400)
    act(() => { view.rerender(el(NEXT)) })
    await wait(300)
    expect(candles().data()[400].close, 'NON-VACUITY: the pass wrote the new bars').toBeCloseTo(NEXT[400].c, 9)
    expect(S.frames, 'a frame was set').toEqual([])
    expect(S.scrolls, 'the offset was restated').toEqual([])
    expect(S.chart.timeScale().getVisibleLogicalRange()).toEqual({ from: 100, to: 300 })
    view.unmount()
  }, 30000)

  // ⛔ The library would not hold a blank range here: setVisibleLogicalRange({900, 1100}) on 780 rows read back
  // {778, 978}, and {-300, -100} read back {-199, 1} (one bar kept in view). So the blank view is what the chart READS
  // BACK during this one pass (the wrapper above); everything else is the library's own.
  it('a blank view read back (no real bar in it): the same data pass re-pins the newest bar', async () => {
    const { view, el } = await mounted()
    const plotW = api.getDateMeta().plotWidthPx
    S.frames.length = 0; S.scrolls.length = 0
    const NEXT = changed(A, 400)
    S.fakeRange = { from: 900, to: 1100 }
    act(() => { view.rerender(el(NEXT)) })
    S.fakeRange = null
    await wait(300)
    expect(candles().data()[400].close, 'NON-VACUITY: the pass wrote the new bars').toBeCloseTo(NEXT[400].c, 9)
    const pin = pinNewestRange(A.length - 1, 200, plotW, 0, null)
    expect(S.frames.length, `the frames the pass set: ${JSON.stringify(S.frames)}`).toBe(1)
    expect(S.frames[0].from).toBeCloseTo(pin.from, 6)
    expect(S.frames[0].to).toBeCloseTo(pin.to, 6)
    // (only the frame the pass SET is asserted: its offset restate reads the same injected range for the axis's base,
    // so where the library ends up afterwards says nothing about a real blank view)
    expect(pin.from, 'the pin shows the newest bar').toBeLessThan(A.length - 1)
    expect(pin.to).toBeGreaterThan(A.length - 1)
    view.unmount()
  }, 30000)
})
