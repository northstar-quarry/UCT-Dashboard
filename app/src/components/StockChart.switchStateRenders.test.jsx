// ⭐ HOW MANY TIMES DOES ONE SYMBOL SWITCH RE-RENDER THE CHART? (2026-11-20)
//
// A member arrows down a watchlist with linked charts (D + 60m). Each switch should cost the chart the renders that
// change what it shows, and no more: every StockChart render runs the whole component (hundreds of hooks, the
// derivation chain, the render plan), so a state that flips during a switch and changes nothing on screen is a full
// render for nothing. A production state probe counted 6-9 renders per switch before both charts painted.
//
// Counted here: StockChart's own renders (render-phase restarts included), from the moment the symbol changes until
// the chart is still, on the bar store (BARSTORE, on in production), the library mocked as the other bar-store mount
// tests mock it (its time scale keeps the view the chart sets). Rows have different lengths, as real symbols do.
//
// MEASURED, master 4fde2d0314: 8 renders per daily switch, 9 per 60m switch (and one more onto a longer row). What
// each was, attributed by a probe that logged every state change between the commits:
//   * the switch itself, and the bars of the new symbol landing in the store (the two a switch needs), and two more
//     this change does not touch (the new key's store subscription read after the commit, and this harness's
//     immediate answers to the chart's per-symbol reads);
//   * `fetchDepth` 12,500 -> 600 at the switch (a render-phase restart) and 600 -> 12,500 900 ms later: a D chart
//     already asks for its full depth (`_deepFirstPaint`), so on the bar store the bump changed no request;
//   * `_heldLoaded` 1,200 -> 0 -> 1,200: the held span read "no rows" between the switch and its bars;
//   * `_answered` (useBarSnapshotBars): the new key's first answer, read only by a TIMEFRAME switch's hold;
//   * `_intradayDeepArmed` (60m): false at the switch, true 250 ms later, for the deep backfill's timer;
//   * `lastBarOff` true -> false onto a longer row: the old view's right edge read against the new last bar
//     before the chart framed it.
// After this change all five cost nothing: 3 renders per switch on D and 4 on 60m (on master after #2278's
// shell split; 4 and 4 before it). The bounds below are the measured counts (each mutation of the change adds
// one or two).
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { Profiler } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ series: [], subs: new Set(), snap: { prices: {} }, ranges: new Set(), renders: 0, range: null, toolbar: null }))
// StockChart calls `useNeighborFrames` exactly once per render (render-phase restarts included): its count IS the
// chart's render count, whatever else re-renders inside the tree
vi.mock('./chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { S.renders += 1; return real.useNeighborFrames(o) } }
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
// the REAL drawing toolbar, with the props the chart hands it kept for the tests to read (its armed tool, its setter)
vi.mock('./chart/ChartToolbar', async (orig) => {
  const real = await orig()
  const { createElement, forwardRef } = await import('react')
  return { ...real, default: forwardRef((p, ref) => { S.toolbar = p; return createElement(real.default, { ...p, ref }) }) }
})
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: (_t, cb) => { S.subs.add(cb); return () => S.subs.delete(cb) },
  getSnapshot: () => S.snap,
  getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (type) => {
    const s = {
      kind: type === real.CandlestickSeries ? 'candle' : type === real.HistogramSeries ? 'volume' : 'other',
      points: [],
      setData: (d) => { s.points = Array.isArray(d) ? d.map((p) => ({ ...p })) : [] },
      update: (p) => {
        const last = s.points[s.points.length - 1]
        if (last && String(last.time) === String(p.time)) s.points[s.points.length - 1] = { ...p }
        else s.points.push({ ...p })
      },
      data: () => s.points,
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      getPane: () => ({ paneIndex: () => 0 }), priceFormatter: () => ({ format: (x) => String(x) }),
      dataByIndex: () => null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    S.series.push(s)
    return s
  }
  const chart = {
    addSeries: (type) => make(type),
    addCandlestickSeries: () => make(real.CandlestickSeries), addHistogramSeries: () => make(real.HistogramSeries),
    addLineSeries: () => make(null), addAreaSeries: () => make(null), addBarSeries: () => make(null),
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      // the view, as the library keeps it: a logical range the chart sets, read back as set, announced to listeners
      applyOptions: () => {}, fitContent: () => {},
      setVisibleLogicalRange: (r) => { S.range = r ? { from: r.from, to: r.to } : null; for (const h of [...S.ranges]) h(S.range) },
      getVisibleLogicalRange: () => S.range,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: (h) => S.ranges.add(h),
      unsubscribeVisibleLogicalRangeChange: (h) => S.ranges.delete(h), timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, logicalToCoordinate: () => 0,
      subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    paneSize: () => ({ width: 600, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: S.snap.prices, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// Tue 2026-11-10 11:00 ET, mid-session
const clock = pinWallClock('2026-11-10T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const candle = () => S.series.filter((s) => s.kind === 'candle').at(-1)

const dailyRows = (n, k) => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 9))
  while (out.length < n) {
    const iso = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) out.unshift({ t: iso, o: 99 * k, h: 101 * k, l: 98 * k, c: 100 * k, v: 1_000_000 })
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
// 60m: RTH hourly rows (09:30 .. 15:30 ET), Nov 2026 is EST (UTC-5)
const hourlyRows = (days, k) => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 9))
  let left = days
  while (left > 0) {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const open = Math.floor(d.getTime() / 1000) + 14 * 3600 + 1800
      const day = []
      for (let h = 0; h < 7; h++) day.push({ t: open + h * 3600, o: 99 * k, h: 101 * k, l: 98 * k, c: 100 * k, v: 50_000 })
      out.unshift(...day)
      left -= 1
    }
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
const SYMS = { AAA: 1, BBB: 1.5, CCC: 2, DDD: 2.5, EEE: 3 }
// rows of different lengths, as real symbols have (different listing dates)
const LEN = { AAA: 1, BBB: 0.6, CCC: 1.3, DDD: 0.8, EEE: 1 }
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const m = /\/api\/bars\/([A-Z]+)/.exec(u)
    if (!m || !SYMS[m[1]]) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    const tf = /[?&]tf=([^&]+)/.exec(u)?.[1] || 'D'
    const rows = tf === 'D' ? dailyRows(Math.round(1200 * LEN[m[1]]), SYMS[m[1]]) : hourlyRows(Math.round(150 * LEN[m[1]]), SYMS[m[1]])
    const body = { ticker: m[1], tf, bars: rows, newest_bar_is_forming: false }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
}

/**
 * Mount one chart on `tf`, let it settle, then switch it through three symbols and count, per switch, the
 * StockChart renders (render-phase restarts included) and the commits of its tree until it is still.
 */
async function scanSwitches(M, tf) {
  let commits = 0
  const onRender = () => { commits += 1 }
  const view = (sym) => (
    <Profiler id="chart" onRender={onRender}>
      <M.StockChart sym={sym} tf={tf} backgroundWarm alwaysShowLegend />
    </Profiler>
  )
  S.series.length = 0
  const r = render(view('AAA'))
  await wait(2500)
  expect(candle()?.points.length, 'AAA painted').toBeGreaterThan(100)
  const out = []
  for (const sym of ['BBB', 'CCC', 'DDD']) {
    commits = 0
    S.renders = 0
    r.rerender(view(sym))
    await wait(2500)
    // the newest painted candle (a daily chart ends on today's empty slot until a quote lands)
    const painted = (candle()?.points || []).filter((pt) => Number.isFinite(pt.close)).at(-1)?.close
    out.push({ sym, renders: S.renders, commits, painted })
  }
  r.unmount()
  // eslint-disable-next-line no-console
  console.log(`[switch renders] ${tf} ${JSON.stringify(out)}`)
  return out
}

/**
 * ⭐ (2026-12-22, one pass per press) THE PRESS ITSELF, with the new symbol's rows already in the store (a watchlist
 * neighbour, a symbol seen before): what a member's cold switch is once its data is on hand. The switch is ONE
 * synchronous update, as a press is, and `press` counts the body's renders inside it: the commit, its layout and
 * passive effects, and every further synchronous pass those start (React runs them all before the browser paints).
 * `drawnInPress` = the last close the candle series holds when the press returns.
 */
async function scanHeldSwitches(M, tf) {
  const view = (sym) => <M.StockChart sym={sym} tf={tf} backgroundWarm alwaysShowLegend />
  const lastClose = () => (candle()?.points || []).filter((pt) => Number.isFinite(pt.close)).at(-1)?.close
  S.series.length = 0
  const r = render(view('AAA'))
  await wait(2500)
  expect(candle()?.points.length, 'AAA painted').toBeGreaterThan(100)
  // the key this chart reads on `tf` (its session): the one of the two the mounted chart holds
  const keyOf = (sym, ext) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  const ext = M.store.isActive(keyOf('AAA', true))
  expect(M.store.isActive(keyOf('AAA', ext)), 'the mounted chart holds the key the test prepares the next one under').toBe(true)
  const out = []
  let prevHeld = M.store.getSnapshot(keyOf('AAA', ext))?.bars?.length ?? 0
  for (const sym of ['BBB', 'CCC', 'DDD']) {
    const key = keyOf(sym, ext)
    M.store.registry.acquire(key)
    await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
    await wait(400)
    const held = M.store.getSnapshot(key)?.bars?.length ?? 0
    S.renders = 0
    act(() => { r.rerender(view(sym)) })
    const press = S.renders
    const drawnInPress = lastClose()
    await wait(2500)
    out.push({ sym, held, longer: held > prevHeld, press, renders: S.renders, drawnInPress, painted: lastClose() })
    prevHeld = held
  }
  r.unmount()
  console.log(`[held switch renders] ${tf} ${JSON.stringify(out)}`)
  return out
}

describe('one symbol switch, one chart, on the bar store', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      store: (await import('../data/barStore/index')).getBarStore(),
      chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    }))
  }, 60_000)
  afterAll(() => cleanup())

  it('non-vacuity: the switch is ON in this graph', () => { expect(M.__barStore).toBe(true) })

  it('daily: the chart renders for the switch and for the new bars, and is then still', async () => {
    const out = await scanSwitches(M, 'D')
    for (const s of out) {
      expect(s.painted, `${s.sym} painted`).toBe(100 * SYMS[s.sym])
      expect(s.renders, `${s.sym}: StockChart renders per switch`).toBeLessThanOrEqual(DAILY_MAX_RENDERS)
    }
  }, 60_000)

  it('the latest bar scrolled out of view still shows "Scroll to present day", and scrolling back hides it', async () => {
    S.series.length = 0
    const r = render(<M.StockChart sym="AAA" tf="D" backgroundWarm alwaysShowLegend />)
    await wait(2500)
    const n = candle().points.length
    const scrollTo = (from, to) => act(() => { S.range = { from, to }; for (const h of [...S.ranges]) h(S.range) })
    const shown = () => !!document.querySelector('[aria-label="Scroll to present day"]')
    expect(shown(), 'shown while the latest bar is in view').toBe(false)
    await scrollTo(10, 150)
    await wait(60)
    expect(shown(), 'the latest bar is off screen').toBe(true)
    await scrollTo(n - 150, n + 4)
    await wait(60)
    expect(shown(), 'back at the present').toBe(false)
    r.unmount()
  }, 30_000)

  it('60m: the same', async () => {
    const out = await scanSwitches(M, '60')
    for (const s of out) {
      expect(s.painted, `${s.sym} painted`).toBe(100 * SYMS[s.sym])
      expect(s.renders, `${s.sym}: StockChart renders per switch`).toBeLessThanOrEqual(INTRADAY_MAX_RENDERS)
    }
  }, 60_000)
})

// ⭐ (2026-12-22, one pass per press) MEASURED with the render-cause probe on production's build (app/scripts/render-cause-probe.mjs,
// 3x CPU, two-chart boards): a cold switch ran the chart body THREE times per chart before its paint. One was the press.
// The second was `_setHeldSessions`, an effect that read the rows the render had just bound and wrote their session rung
// as state (10 of 12 chart renders). The third was React re-running the body for writes of the value already held:
// seventeen `setX(null)` / `prev => prev` writes per chart per switch in the passive phase (per-symbol resets), which
// React cannot drop early once anything else is pending. Now the rung is read in the render that binds the rows
// (`chart/heldSpanPlan.js` heldLatchNext), the per-symbol state is keyed (`chart/useKeyedState.js`) and the clears go
// through a setter that does not call React for the value written.
describe('a switch onto rows the store holds: the body renders ONCE in the press', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      store: (await import('../data/barStore/index')).getBarStore(),
      chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    }))
  }, 60_000)
  afterAll(() => cleanup())

  for (const tf of ['D', '60']) {
    it(`${tf}: one render of the body draws the new symbol, and the chart is then still`, async () => {
      const out = await scanHeldSwitches(M, tf)
      for (const s of out) {
        expect(s.held, `${s.sym}: non-vacuity, the store held its rows before the press`).toBeGreaterThan(100)
        expect(s.drawnInPress, `${s.sym}: drawn by the press itself`).toBe(100 * SYMS[s.sym])
        // (onto a LONGER row too: before the fixes that press rendered twice on D and three times on 60m. The second was
        // `setPaneLegendKeys(prev => prev)` from the draw pass, an equal write React could not drop early.)
        expect(s.press, `${tf} ${s.sym}: StockChart body renders inside the press`).toBe(HELD_PRESS_RENDERS)
        expect(s.renders, `${tf} ${s.sym}: body renders until the chart is still`).toBeLessThanOrEqual(HELD_MAX_RENDERS[tf])
        expect(s.painted, `${s.sym} still drawn`).toBe(100 * SYMS[s.sym])
      }
    }, 90_000)
  }
})

describe('per-symbol state is cleared BY the switch, not after it', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      store: (await import('../data/barStore/index')).getBarStore(),
      chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    }))
  }, 60_000)
  afterAll(() => cleanup())

  it('an armed drawing tool: gone in the render that changes the symbol, one body render, and it does not come back', async () => {
    const view = (sym) => <M.StockChart sym={sym} tf="D" backgroundWarm alwaysShowLegend />
    S.series.length = 0
    S.toolbar = null
    const r = render(view('AAA'))
    await wait(2500)
    expect(typeof S.toolbar?.setActiveTool, 'the toolbar is mounted with the chart\'s setter').toBe('function')
    act(() => { S.toolbar.setActiveTool('trendline') })
    expect(S.toolbar.activeTool).toBe('trendline')
    const key = M.chartKeyFor({ sym: 'BBB', resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
    M.store.registry.acquire(key)
    await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
    await wait(400)
    expect(S.toolbar.activeTool, 'still armed until the switch').toBe('trendline')
    S.renders = 0
    act(() => { r.rerender(view('BBB')) })
    expect(S.toolbar.activeTool, 'cleared by the switch').toBe(null)
    expect(S.renders, 'and the switch still renders the body once').toBe(HELD_PRESS_RENDERS)
    await wait(600)
    act(() => { r.rerender(view('AAA')) })
    expect(S.toolbar.activeTool, 'back on the first symbol: not armed').toBe(null)
    // a tool armed on this symbol stays armed while the chart renders for other reasons
    act(() => { S.toolbar.setActiveTool('ray') })
    await wait(600)
    expect(S.toolbar.activeTool).toBe('ray')
    r.unmount()
  }, 60_000)
})

// ⚡ (2026-12-22, cold-switch unit 2) WORK A PRESS STARTS THAT DRAWS NOTHING WAITS FOR THE FRAME (utils/afterPaintQueue): the
// old key's subscription teardown (useBarSnapshot) and a daily chart's deeper-history ask (useBarSnapshotBars). The press
// still draws the new symbol whole, and what runs after the frame changes nothing on screen. Kill switch:
// localStorage `uct.afterPaintEffects.off` = '1' (both run in the press, as before).
describe('a press: what draws nothing runs after the frame', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      store: (await import('../data/barStore/index')).getBarStore(),
      chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
      queue: await import('../utils/afterPaintQueue'),
    }))
  }, 60_000)
  afterAll(() => cleanup())
  afterEach(() => { localStorage.removeItem('uct.afterPaintEffects.off'); vi.restoreAllMocks() })

  /** Mount AAA on `tf`, hold BBB's rows, press onto BBB; what the press did, then what the frame after it did. */
  async function press(tf) {
    const view = (sym) => <M.StockChart sym={sym} tf={tf} backgroundWarm alwaysShowLegend />
    const lastClose = () => (candle()?.points || []).filter((pt) => Number.isFinite(pt.close)).at(-1)?.close
    S.series.length = 0
    const r = render(view('AAA'))
    await wait(2500)
    const keyOf = (sym, ext) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
    const ext = M.store.isActive(keyOf('AAA', true))
    const A = keyOf('AAA', ext)
    const B = keyOf('BBB', ext)
    expect(M.store.isActive(A), 'non-vacuity: the mounted chart holds its key').toBe(true)
    M.store.registry.acquire(B)
    await act(async () => { await M.store.ensure(B, { priority: 'urgent' }) })
    await wait(400)
    const ensure = vi.spyOn(M.store, 'ensure')
    const deeper = () => ensure.mock.calls.filter(([k, o]) => k === B && (o?.depth ?? 0) > 0).length
    act(() => { r.rerender(view('BBB')) })
    const inPress = { aActive: M.store.isActive(A), bActive: M.store.isActive(B), deeper: deeper(), drawn: lastClose(), rows: candle()?.points.length, pending: M.queue.afterPaintPending() }
    await wait(400)
    const after = { aActive: M.store.isActive(A), deeper: deeper(), drawn: lastClose(), rows: candle()?.points.length }
    r.unmount()
    return { inPress, after }
  }

  it('D: the old key ends and the deeper ask leaves after the frame; the press drew BBB whole and nothing after it changed', async () => {
    const { inPress, after } = await press('D')
    expect(inPress.drawn, 'drawn by the press').toBe(100 * SYMS.BBB)
    expect(inPress.bActive, 'the new key subscribed in the press (its request leaves at once)').toBe(true)
    expect(inPress.aActive, 'the old key still subscribed when the press ends').toBe(true)
    expect(inPress.deeper, 'no deeper ask in the press').toBe(0)
    expect(inPress.pending, 'work waiting for the frame').toBeGreaterThan(0)
    expect(after.aActive, 'the old key ended after the frame').toBe(false)
    expect(after.deeper, 'the deeper ask left after the frame, once').toBe(1)
    expect([after.drawn, after.rows], 'the frame after the press drew the same chart').toEqual([inPress.drawn, inPress.rows])
  }, 60_000)

  it('60m: the old key ends after the frame', async () => {
    const { inPress, after } = await press('60')
    expect(inPress.drawn).toBe(100 * SYMS.BBB)
    expect(inPress.bActive).toBe(true)
    expect(inPress.aActive).toBe(true)
    expect(after.aActive).toBe(false)
    expect([after.drawn, after.rows]).toEqual([inPress.drawn, inPress.rows])
  }, 60_000)

  it('KILL SWITCH uct.afterPaintEffects.off = 1: both in the press, as before', async () => {
    localStorage.setItem('uct.afterPaintEffects.off', '1')
    const { inPress } = await press('D')
    expect(inPress.drawn).toBe(100 * SYMS.BBB)
    expect(inPress.aActive, 'the old key ended in the press').toBe(false)
    expect(inPress.deeper, 'the deeper ask left in the press').toBe(1)
    expect(inPress.pending).toBe(0)
  }, 60_000)
})

/** A switch onto held rows: the body renders once in the press (the rows have different lengths and, on 60m, different
 *  session rungs: 90, 195 and 120 sessions are rungs 128, 256, 128). */
const HELD_PRESS_RENDERS = 1
/** ...and at most this many until it is still (the press included). */
const HELD_MAX_RENDERS = { D: 3, 60: 4 }
/** The most StockChart renders one switch may cost (measured; see the header). */
const DAILY_MAX_RENDERS = 3
const INTRADAY_MAX_RENDERS = 4
