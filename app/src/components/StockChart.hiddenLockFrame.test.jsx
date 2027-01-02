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
//   T6 (2027-01-02) the layer a TYPED name aimed is drawn whole, no split: right after its pass and before any draw it reads the lock's
//      frame, and the press may show it (viewParity); also for names whose newest candle is one or eleven buckets later than the one before
//      it held. (The library keeps the distance to the newest candle by itself: these hold without `statedView` too.)
//   T7 the same with no lock: it reads at the pin.
//   T8 a new bar appended to a hidden chart, and T9 a frame the mirror writes (restoreView): read at once, as the next draw shows them.
//   T10 a lock wider than the axis holds: read as the library clamps it, split or not.
//   T11 a typed name drawn from the saved copy, then its newest candles (the answer): read at once as the next draw shows them.
//   T12 the hidden chart held another timeframe (the member went to it and back, or the page drew it ahead), and a typed name or a named
//      row aims it at the front's: the press it prepares is a symbol press, which the lock frames. Until then it was pinned at the width of
//      the other timeframe's view, as a timeframe press is, and only the mirror's next quiet task put it right: behind Enter for a typed name.
//   T13 ...and one the re-target only says to prepare a symbol press (`symAim`: MS, GOOG, a name aimed by a pause in the typing), its pass split.
//      CONTROL prepared for a timeframe press it is pinned as before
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
const { viewParity } = await import('./chart/doubleBuffer')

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
function Pane({ vis, bars, sym, onReport, keepPresent = false, tf = '5' }) {
  return (
    <LayerPaintContext.Provider value={(r) => onReport?.(r)}>
      <BoardVisibilityContext.Provider value={vis}>
        <StockChart sym={sym} tf={tf} chartId="hlf" barsOverride={bars} overlays={OVERLAYS} viewLockKey={KEY}
          backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange={keepPresent} onDateNavApi={(a) => { if (a) api = a }} />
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
// ...and one that ends ONE bucket before A2: what a hidden chart holds when a candle closed since it was drawn
const ONE_BEFORE = rowsOf(0, 779, 2)

beforeEach(() => { cleanup(); localStorage.clear(); S.frames.length = 0; S.scrolls.length = 0; S.fakeRange = null; api = null; raf.manual = false; raf.q.length = 0 })

/** Mount `from` under the lock and let it settle; then hand the layer `to` (the switch's pass), draws held. */
async function switched(from, to, { hidden, typed = false, lock = true, keepPresent = false }) {
  if (lock) localStorage.setItem(KEY, JSON.stringify(lock === true ? LOCK : lock))
  const vis = createBoardVisibility({ layer: true })
  if (hidden) vis.state = 'hidden'
  const reports = []
  const at = { report: null, library: null }   // what getDateMeta and the library read inside the report, before any draw
  const el = (sym, bars) => <Pane vis={vis} sym={sym} bars={bars} keepPresent={keepPresent} onReport={(r) => {
    reports.push(r.sym)
    if (r.sym === 'BBBB') { at.report = frameOf(); at.library = S.chart.timeScale().getVisibleLogicalRange() }
  }} />
  const view = render(el('AAAA', from))
  await wait(600)
  expect(api.getDateMeta().frame.locked, 'the chart holds the lock').toBe(!!lock)
  if (lock === true) expectLockFrame('the first symbol')
  const front = api.getDateMeta()   // what the chart on screen says of the same view (T6, T7)
  if (typed) vis.typedAimUntil = performance.now() + 60000   // (a decided typed name's layer: useDoubleBuffer markTypedAim)
  const before = S.chart.timeScale().getVisibleLogicalRange()
  S.frames.length = 0; S.scrolls.length = 0; reports.length = 0
  raf.manual = true
  act(() => { view.rerender(el('BBBB', to)) })
  const inPass = { reported: reports.includes('BBBB'), lines: seriesOf('Line').map((s) => s.data().length) }
  return { view, el, reports, before, inPass, at, front }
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

describe('a hidden chart says the frame it was given before the library has drawn it', () => {
  const shows = (front) => viewParity(front, api.getDateMeta(), { tf: '5' })

  for (const [name, from, to] of [
    ['fewer rows', A, FEWER],
    ['more rows', FEWER, A],
    ['a last bar 11 buckets earlier', A2, EARLIER],
    ['a last bar 11 buckets earlier and equal row counts', A2, EARLIER_EQ],
    ['a last bar 11 buckets later', EARLIER_EQ, A2],
    ['a last bar one bucket later', ONE_BEFORE, A2],
  ]) {
    it(`T6 a typed name's layer under the lock, to a symbol with ${name}: the lock frame before any draw and after it`, async () => {
      const c = await switched(from, to, { hidden: true, typed: true })
      expect(c.inPass.reported, 'NON-VACUITY: the pass was not split (it reported in it)').toBe(true)
      expect(raf.q.length, 'NON-VACUITY: the library has a draw waiting').toBeGreaterThan(0)
      expectLockFrame('right after the pass')
      expect(shows(c.front), 'the press may show it').toBe('ok')
      await draw()
      expectLockFrame('after the draw')
      expect(S.chart.timeScale().getVisibleLogicalRange().to, 'the library applied it').toBeCloseTo(to.length - 1 - WANT.toRight, 6)
      expect(shows(c.front)).toBe('ok')
      c.view.unmount()
    }, 30000)
  }

  for (const [name, from, to] of [['more rows', FEWER, A], ['fewer rows', A, FEWER], ['a last bar 11 buckets earlier', A2, EARLIER],
    ['a last bar 11 buckets later', EARLIER_EQ, A2], ['a last bar one bucket later', ONE_BEFORE, A2]]) {
    it(`T7 a typed name's layer with no lock, to a symbol with ${name}: at the pin before any draw and after it`, async () => {
      const c = await switched(from, to, { hidden: true, typed: true, lock: false, keepPresent: true })
      expect(c.inPass.reported, 'NON-VACUITY: the pass was not split').toBe(true)
      const m = api.getDateMeta()
      const pin = pinNewestRange(to.length - 1, c.front.frame.fromRight - c.front.frame.toRight, m.plotWidthPx, m.pinReserve || 0, null)
      expect(m.frame.toRight, 'right after the pass').toBeCloseTo(to.length - 1 - pin.to, 6)
      expect(m.frame.fromRight).toBeCloseTo(to.length - 1 - pin.from, 6)
      expect(shows(c.front), 'the press may show it').toBe('ok')
      await draw()
      expect(frameOf().toRight, 'after the draw').toBeCloseTo(to.length - 1 - pin.to, 6)
      expect(shows(c.front)).toBe('ok')
      c.view.unmount()
    }, 30000)
  }

  for (const lock of [true, false]) {
    it(`T11 a typed name's newest candles land on its saved copy, ${lock ? 'under the lock' : 'with no lock'}: read at once as the draw shows them`, async () => {
      const COPY = rowsOf(0, 750, 2), WHOLE = rowsOf(0, 780, 2)
      const c = await switched(A, COPY, { hidden: true, typed: true, lock, keepPresent: !lock })
      await draw(); await draw()
      expect(shows(c.front), 'the saved copy').toBe('ok')
      act(() => { c.view.rerender(c.el('BBBB', WHOLE)) })
      expect(candles().data().length, 'NON-VACUITY: the newest candles are on the chart').toBe(WHOLE.length)
      const said = frameOf(), word = shows(c.front)
      await draw(); await draw()
      const shown = frameOf()
      expect(Math.abs(said.toRight - shown.toRight), `${JSON.stringify(said)} before the draw, ${JSON.stringify(shown)} after it`).toBeLessThanOrEqual(0.01)
      expect(Math.abs(said.fromRight - shown.fromRight)).toBeLessThanOrEqual(0.01)
      expect(word, 'the press may show it at once').toBe('ok')
      expect(shows(c.front)).toBe('ok')
      c.view.unmount()
    }, 30000)
  }

  for (const [name, aim] of [['a typed name', 'typedAimUntil'], ['a row named by the mouse', 'rowAimUntil']]) {
    it(`T12 a hidden chart that held another timeframe, aimed by ${name}: the lock frame at once and after the draw`, async () => {
      localStorage.setItem(KEY, JSON.stringify(LOCK))
      const vis = createBoardVisibility({ layer: true }); vis.state = 'hidden'
      const reports = []
      const el = (sym, tf, rows) => <Pane vis={vis} sym={sym} tf={tf} bars={rows} keepPresent onReport={(r) => reports.push(`${r.sym}@${r.tf}`)} />
      const view = render(el('AAAA', '15', A.filter((_, i) => i % 3 === 0)))
      await wait(600)
      const was = frameOf()
      expect(Math.abs(was.toRight - WANT.toRight), 'NON-VACUITY: the lock was made on 5m and does not frame the 15m chart').toBeGreaterThan(1)
      vis[aim] = performance.now() + 60000
      raf.manual = true; reports.length = 0
      act(() => { view.rerender(el('BBBB', '5', FEWER)) })
      expect(reports, 'NON-VACUITY: the pass was not split').toContain('BBBB@5')
      expectLockFrame('right after the pass')
      await draw(); await draw()
      expectLockFrame('after the draw')
      // ...and a later phase of its rows (the answer) keeps it
      act(() => { view.rerender(el('BBBB', '5', rowsOf(300, 780, 2))) })
      await draw(); await draw()
      expectLockFrame('after the answer')
      view.unmount()
    }, 30000)
  }

  for (const symAim of [true, false]) {
    it(`T13 ${symAim ? 're-targeted to another symbol at the front\'s timeframe with no aim mark (its pass is split)' : 'CONTROL prepared for a timeframe press'}: ${symAim ? 'the lock frame' : 'the pin'} after the draw`, async () => {
      localStorage.setItem(KEY, JSON.stringify(LOCK))
      const vis = createBoardVisibility({ layer: true }); vis.state = 'hidden'
      const el = (sym, tf, rows) => <Pane vis={vis} sym={sym} tf={tf} bars={rows} keepPresent />
      const view = render(el('AAAA', '15', A.filter((_, i) => i % 3 === 0)))
      await wait(600)
      vis.symAim = symAim   // (useDoubleBuffer, at the re-target)
      act(() => { view.rerender(el('BBBB', '5', FEWER)) })
      await wait(600)
      expect(candles().data().length, 'NON-VACUITY: the candles of the pass are on the chart').toBe(FEWER.length)
      if (symAim) expectLockFrame('after the draw')
      else expect(Math.abs(frameOf().toRight - WANT.toRight), 'CONTROL: as a timeframe press is framed').toBeGreaterThan(1)
      view.unmount()
    }, 30000)
  }

  const hiddenUnderLock = async (bars) => {
    localStorage.setItem(KEY, JSON.stringify(LOCK))
    const vis = createBoardVisibility({ layer: true })
    vis.state = 'hidden'
    const el = (rows) => <Pane vis={vis} sym="AAAA" bars={rows} />
    const view = render(el(bars))
    await wait(600)
    expectLockFrame('the hidden chart')
    raf.manual = true
    return { view, el }
  }

  it('T8 a new bar on a hidden chart under the lock: the lock frame before any draw and after it', async () => {
    const { view, el } = await hiddenUnderLock(A.slice(0, -1))
    act(() => { view.rerender(el(A)) })
    expect(candles().data().length, 'NON-VACUITY: the pass wrote the new bar').toBe(A.length)
    expectLockFrame('right after the new bar')
    await draw(); await draw()
    expectLockFrame('after the draw')
    view.unmount()
  }, 30000)

  for (const typed of [true, false]) {
    it(`T10 a lock wider than the axis holds, ${typed ? "a typed name's layer" : 'a split pass'}: what it reads before the draw is what the draw shows`, async () => {
      const c = await switched(A2, EARLIER_EQ, { hidden: true, typed, lock: { ...LOCK, width: 20000 } })
      if (!typed) await untilReported(c.reports)
      const said = frameOf()
      await draw()
      const shown = frameOf(), w = api.getDateMeta().plotWidthPx
      expect(shown.fromRight - shown.toRight, 'NON-VACUITY: the axis holds less than the lock').toBeCloseTo(w / 0.1 - 1, 0)
      expect(shown.fromRight - shown.toRight).toBeLessThan(20000 - 100)
      expect(Math.abs(said.fromRight - shown.fromRight), `${JSON.stringify(said)} before, ${JSON.stringify(shown)} after`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(said.toRight - shown.toRight)).toBeLessThanOrEqual(0.5)
      c.view.unmount()
    }, 30000)
  }

  it('T9 a frame the mirror writes: read at once, and the same after the draw', async () => {
    const { view } = await hiddenUnderLock(A)
    const lock = { anchorFrac: 0.9, width: 160, tf: '5', top: null, bottom: null }
    act(() => { api.restoreView({ fromRight: 144, toRight: -16, activeRange: null, locked: true, lock, replayLock: null }) })
    expect(frameOf().fromRight, 'at once').toBeCloseTo(144, 6)
    expect(frameOf().toRight).toBeCloseTo(-16, 6)
    await draw()
    expect(frameOf().fromRight, 'after the draw').toBeCloseTo(144, 6)
    expect(frameOf().toRight).toBeCloseTo(-16, 6)
    view.unmount()
  }, 30000)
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
