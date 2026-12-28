// ⛔⛔ (2026-12-28, the chart-speed sprint, press design A) A FRESHENED SWAP SHOWS THE AVERAGES THE CANDLES' ROWS GIVE, IN
// THE PRESS'S OWN TASK. The press's freshener (useDoubleBuffer `run`) runs a hidden layer's waiting re-render as one
// synchronous pass and the swap shows that layer in the same task. The indicator binder hands a series it already
// drew its new data in a LATER task on any pass over SERIES_DATA_DEFER_MIN_ROWS rows that is not incremental
// (engine/binder.js, "switch smoothness"). Measured here before the fix: a 60-minute layer that drew 2,872 rows, the
// store then holding 14 newer bars (the pass's plan 'full'): after the pass and after the swap the candles held the
// newest bar and every average ended 14 bars earlier, until one task later. The React switch of the same press sets
// the averages with the candles. StockChart now opts out of the queue inside a synchronous pass (`deferSeriesData`).
//
// The REAL StockChart, the real bar store, the real library build members run (testing/stockChartLibraryTrace.js):
//   L1 14 newer bars on a 2,872-row layer (plan 'full', over the queue's row floor): inside the freshener's pass, and
//      at the swap, every average ends on the candles' newest bar and holds what it holds at rest; nothing is handed
//      to an average afterwards
//   L2 a deep history arriving (1,300 rows drawn, 12,000 in the store, no newer bar): the same
//   L3 CONTROL, the fix is narrow: on an ORDINARY pass of a hidden layer (its own lane, not synchronous; the split of
//      a hidden pass switched off, so only the binder's queue can hold them back) the averages are still handed after
//      the candles' task
//   L4 CONTROL: and on a VISIBLE chart's pass the binder's queue is still used (the averages one task behind the
//      candles on a deep landing: the behaviour the queue was built for, unchanged)
//   L5 the React switch of L1's press (the reference): the averages are complete in the candles' own task
// All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { SERIES_DATA_DEFER_MIN_ROWS } from './chart/engine/binder'
import { MAX_APPEND_ROWS } from './chart/renderPlan'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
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

// a Saturday: Friday's bars are settled and nothing forms
const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
/** one task from now (a posted message, as the binder's own drain is scheduled) */
const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r() }; c.port2.postMessage(0) })

const NY_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' })
/** 09:30 in New York on a UTC calendar day, in unix seconds */
function openOf(dayMs) {
  const d = new Date(dayMs)
  for (const h of [13, 14]) {
    const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, 30)
    if (Number(NY_HOUR.format(ms)) === 9) return ms / 1000
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 14, 30) / 1000
}
/** `n` regular-hours 60-minute bars (seven a session), oldest first, ending Friday 2026-11-13's last bucket */
function rows60(n, k) {
  const ts = []
  for (let ms = Date.UTC(2026, 10, 13); ts.length < n; ms -= 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (wd === 0 || wd === 6) continue
    const open = openOf(ms)
    for (let b = 6; b >= 0 && ts.length < n; b--) ts.push(open + b * 3600)
  }
  ts.reverse()
  return ts.map((t, i) => {
    const c = 40 * k + Math.sin(i / 37) * 6 * k + i * 0.0005
    return { t, o: c - 0.2, h: c + 0.6, l: c - 0.7, c, v: 100000 + ((i * 7919 * k) % 50000) }
  })
}

const tkey = (t) => (t && typeof t === 'object' ? `${t.year}-${t.month}-${t.day}` : String(t))
const candleSeries = () => [...S.live.values()].find((e) => e.kind === 'candle')?.s
/** What the library holds now: the candles' rows and newest time, and for each average its rows and how many candle
 *  times lie after its newest valued point (`short`: 0 = it ends on the candles' newest bar). */
function snap() {
  const cd = candleSeries()?.data?.() || []
  const ctimes = cd.filter((p) => p.open !== undefined).map((p) => tkey(p.time))
  const lines = [...S.live.values()].filter((e) => e.kind === 'line').map((e) => {
    const d = e.s.data().filter((p) => p.value !== undefined)
    const at = d.length ? ctimes.lastIndexOf(tkey(d.at(-1).time)) : -1
    return { id: S.ids.get(e.s), rows: d.length, short: !d.length ? null : at < 0 ? 'off the candles' : ctimes.length - 1 - at }
  }).filter((l) => l.rows > 0)
  return { candles: ctimes.length, newest: ctimes.at(-1) ?? null, lines }
}
const shorts = (s) => s.lines.map((l) => l.short)
const lineIds = () => new Set([...S.live.values()].filter((e) => e.kind === 'line').map((e) => S.ids.get(e.s)))
/** the calls that handed an average data from index `from` of the record on */
const lineWrites = (from) => { const ids = lineIds(); return S.calls.slice(from).filter((c) => (c.m === 'setData' || c.m === 'update') && ids.has(c.id)).length }

let M
beforeAll(async () => {
  try { localStorage.clear() } catch { /* jsdom has it */ }
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    ...(await import('./chart/boardVisibility')),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
  }))
}, 120_000)   // (the cold import of StockChart)

const chartOf = (sym, vis = null, reports = null) => (vis
  ? <M.LayerPaintContext.Provider value={(r) => reports.push(r)}><M.BoardVisibilityContext.Provider value={vis}><M.StockChart sym={sym} tf="60" backgroundWarm={false} forceExtendedHours={false} /></M.BoardVisibilityContext.Provider></M.LayerPaintContext.Provider>
  : <M.StockChart sym={sym} tf="60" backgroundWarm={false} forceExtendedHours={false} />)
const table = {}
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=60/.exec(String(url))
    if (m && table[m[1]]) return Promise.resolve(json({ ticker: m[1], tf: '60', bars: table[m[1]], newest_bar_is_forming: false }))
    return Promise.resolve(json({}))
  }))
}
/** Until the candles end on `lastClose`, then until nothing more reaches the library for six slices of 100 ms. */
async function settle(lastClose, what) {
  const t0 = performance.now()
  for (;;) {
    const d = candleSeries()?.data?.() || []
    if (d.length && d[d.length - 1].close === lastClose) break
    if (performance.now() - t0 > 40_000) throw new Error(`${what} was never drawn (candles ${d.length})`)
    await wait(25)
  }
  let n = S.calls.length
  for (let quiet = 0; quiet < 6;) { await wait(100); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}
function reset() {
  cleanup()
  S.calls = []; S.n = 0; S.ids = new Map(); S.live = new Map(); S.chart = null
  for (const k of Object.keys(table)) delete table[k]
  serve()
}
const keyOf60 = (sym) => M.chartKeyFor({ sym, resolvedTf: '60', showExtended: false, replayCutoff: null, hasOverride: false })
function land(sym, rows) {
  table[sym] = rows
  const key = keyOf60(sym)
  const reg = M.store.registry
  reg.dispatch(key, { type: 'rest-full', key, gen: reg.getSnapshot(key).gen, payload: { ticker: sym, tf: '60', bars: rows, newest_bar_is_forming: false } })
}
/** A hidden CURRENT layer (the double buffer's) whose chart drew `first` and reported, at rest. */
async function hiddenLayer(sym, first) {
  reset()
  table[sym] = first
  const reports = []
  const vis = M.createBoardVisibility({ layer: true, current: true })
  vis.state = 'hidden'
  render(chartOf(sym, vis, reports))
  await settle(first.at(-1).c, `the hidden layer on ${sym}`)
  expect(reports.some((r) => r.sym === sym), 'NON-VACUITY: the hidden layer reported its row').toBe(true)
  const rest = snap()
  expect(rest.lines.length, 'NON-VACUITY: the chart draws averages').toBeGreaterThanOrEqual(2)
  expect(shorts(rest), 'NON-VACUITY: at rest every average ends on the newest candle').toEqual(rest.lines.map(() => 0))
  return { sym, vis, reports, rest }
}
/** THE PRESS: `all` lands in the store while the layer is hidden (its re-render WAITS); the freshener runs it as one
 *  synchronous pass (useDoubleBuffer `run`) and the swap shows the layer (`apply`), all in one task. */
function freshenedSwap(x, all) {
  const out = {}
  const p0 = (window.__uctPaints || []).length
  act(() => {
    land(x.sym, all)
    out.pending = M.hasPendingCurrent(x.vis)
    out.calls0 = S.calls.length
    let ran = 0
    M.runSyncPass(() => flushSync(() => { ran = M.flushCurrentNow(x.vis) }))
    out.ran = ran
    out.afterPass = snap()
    out.paints = (window.__uctPaints || []).slice(p0).map((p) => `${p.mode}:${p.bars}`)
    x.vis.showsCurrent = true
    try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false }
    out.atSwap = snap()
    out.calls1 = S.calls.length
  })
  return out
}
/** Watch for the task in which the candles are handed `lastClose`, and read the library at the end of that synchronous
 *  stack (a microtask queued when a candle write is recorded: it runs when the task's own work is done, the chart's
 *  whole pass included): what a frame produced right after that task would show. */
function watchCandles(lastClose) {
  const seen = { at: null }
  const push = S.calls.push.bind(S.calls)
  S.calls.push = (...a) => {
    const r = push(...a)
    for (const c of a) {
      if (seen.at !== null || !c || (c.m !== 'setData' && c.m !== 'update') || S.live.get(c.id)?.kind !== 'candle') continue
      seen.at = 'armed'
      queueMicrotask(() => {
        const d = candleSeries()?.data?.() || []
        seen.at = d.length && d[d.length - 1].close === lastClose ? snap() : null   // (another candle write: keep watching)
      })
    }
    return r
  }
  return seen
}

describe('a freshened swap shows the averages of the rows its candles hold', () => {
  it('L1 14 newer bars on a 2,872-row layer: every average ends on the newest candle inside the pass and at the swap', async () => {
    const all = rows60(3000, 1)
    const x = await hiddenLayer('FRA', all.slice(0, -14))
    const p = freshenedSwap(x, all)
    expect([p.pending, p.ran], 'NON-VACUITY: a re-render waited on the hidden layer and the pass ran it').toEqual([true, 1])
    expect(p.paints.length, `NON-VACUITY: one pass (${p.paints})`).toBe(1)
    const [mode, rows] = p.paints[0].split(':')
    expect(mode, 'NON-VACUITY: 14 newer bars are no append: the pass is a full one').toBe('full')
    expect(MAX_APPEND_ROWS).toBeLessThan(14)
    expect(Number(rows), 'NON-VACUITY: the pass is over the row floor of the queue').toBeGreaterThanOrEqual(SERIES_DATA_DEFER_MIN_ROWS)
    expect(p.afterPass.newest, 'NON-VACUITY: the pass drew the newest bar').not.toBe(x.rest.newest)
    expect(p.afterPass.candles - x.rest.candles).toBe(14)
    // ⭐ inside the freshener's pass, and at the swap
    expect(shorts(p.afterPass), 'after the synchronous pass an average ends before the newest candle: the swap would show a second picture one task later').toEqual(p.afterPass.lines.map(() => 0))
    expect(shorts(p.atSwap), 'at the swap an average ends before the newest candle').toEqual(p.atSwap.lines.map(() => 0))
    // ...and they hold what they hold at rest: nothing is handed to an average after the press
    await tick(); await tick(); await tick()
    await wait(400)
    const rest = snap()
    expect(p.atSwap, 'the picture changed after the press').toEqual(rest)
    expect(lineWrites(p.calls1), 'an average was handed data after the press').toBe(0)
  }, 120_000)

  it('L2 a deep history arriving (1,300 rows drawn, 12,000 in the store): the averages are set in the pass too', async () => {
    const all = rows60(12000, 2)
    const x = await hiddenLayer('FRB', all.slice(-1300))
    const p = freshenedSwap(x, all)
    expect([p.pending, p.ran]).toEqual([true, 1])
    expect(p.paints.map((s) => s.split(':')[0]), 'NON-VACUITY: one full pass').toEqual(['full'])
    expect(Number(p.paints[0].split(':')[1])).toBeGreaterThan(10000)
    expect(p.afterPass.newest, 'NON-VACUITY: no newer bar came').toBe(x.rest.newest)
    expect(shorts(p.atSwap)).toEqual(p.atSwap.lines.map(() => 0))
    await tick(); await tick(); await tick()
    await wait(400)
    const rest = snap()
    // (before the fix the averages still held the first page's rows here: 1,257 / 1,246 / 1,216 / 1,066 against the 780 of the window)
    expect(p.afterPass, 'after the pass the averages are not the ones the deep rows give').toEqual(rest)
    expect(p.atSwap).toEqual(rest)
    expect(lineWrites(p.calls1), 'an average was handed data after the press').toBe(0)
  }, 120_000)

  it('L3 CONTROL: an ordinary pass of a hidden layer (not synchronous) still hands the averages after the candles task', async () => {
    const all = rows60(3000, 3)
    const x = await hiddenLayer('FRC', all.slice(0, -14))
    // the split of a hidden pass off (StockChart splitHiddenPassOn: it hands every series but candles and volume in later
    // tasks by itself): what holds the averages back here is the binder's queue alone
    localStorage.setItem('uct.splitHidden.off', '1')
    try {
      const seen = watchCandles(all.at(-1).c)
      act(() => { land(x.sym, all) })
      expect(M.hasPendingCurrent(x.vis), 'NON-VACUITY: the re-render waits on the hidden layer').toBe(true)
      await settle(all.at(-1).c, 'the hidden layer own pass')
      expect(seen.at && seen.at !== 'armed', 'NON-VACUITY: the candles were handed the newest bar by the layer own pass').toBe(true)
      expect(shorts(seen.at), 'the averages were handed in the candles task on an ordinary hidden pass: the fix is not narrow').toEqual(seen.at.lines.map(() => 14))
      expect(shorts(snap()), 'the averages never caught up').toEqual(snap().lines.map(() => 0))
    } finally { localStorage.removeItem('uct.splitHidden.off') }
  }, 120_000)

  it('L4 CONTROL: a visible chart pass still uses the queue (the averages one task behind the candles on a deep landing)', async () => {
    reset()
    const all = rows60(3000, 4)
    table.FRD = all.slice(0, -14)
    render(chartOf('FRD'))
    await settle(table.FRD.at(-1).c, 'the visible chart')
    expect(shorts(snap())).toEqual(snap().lines.map(() => 0))
    const seen = watchCandles(all.at(-1).c)
    act(() => { land('FRD', all) })
    await settle(all.at(-1).c, 'the visible chart pass')
    expect(seen.at && seen.at !== 'armed', 'NON-VACUITY: the candles were handed the newest bar').toBe(true)
    expect(shorts(seen.at), 'the binder no longer queues a series data on a visible deep pass').toEqual(seen.at.lines.map(() => 14))
    expect(shorts(snap())).toEqual(snap().lines.map(() => 0))
  }, 120_000)

  it('L5 the React switch of the same press (the reference): the averages are complete in the candles own task', async () => {
    reset()
    const all = rows60(3000, 1)
    table.OTQ = rows60(3000, 5)
    table.RSQ = all
    const view = render(chartOf('OTQ'))
    await settle(table.OTQ.at(-1).c, 'the front chart')
    const seen = watchCandles(all.at(-1).c)
    view.rerender(chartOf('RSQ'))
    await settle(all.at(-1).c, 'the switched chart')
    expect(seen.at && seen.at !== 'armed', 'NON-VACUITY: the candles were handed the row').toBe(true)
    expect(shorts(seen.at)).toEqual(seen.at.lines.map(() => 0))
    expect(seen.at, 'the React switch changed its picture after the candles task').toEqual(snap())
  }, 120_000)
})
