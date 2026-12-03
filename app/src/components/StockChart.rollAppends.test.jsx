// ⭐ A BUCKET ROLL APPENDS, IT DOES NOT REBUILD THE CHART (2026-11-30, the random-flip run 46456411564).
//
// On 11 of 240 flips the 1m chart's series were set again (a full `setData`) 0.3-3.6 s after the flip, each adding
// exactly ONE row at the first trade of a new minute, with no network answer near it; sometimes the view moved
// (MOV -4 bars, AIG -1). The cause: the store seals the minute that ended (its base grows by one newest row), the chart's
// render plan read every length change as 'full', so every series was re-set and the pass's backfill re-anchor ("the
// bar COUNT changed": it assumes older history joined at the front) moved a scrolled-back view by the appended bar.
//
// The REAL StockChart on the REAL library (the production build as the build patches it, src/testing/chartLibraryBuilds),
// under BARSTORE, a 1m chart with its default board (candles, volume, the default averages). The live feed's push bars
// roll the developing minute. Per roll:
//   A1  no series is set again (`setData` never), the candles are written with `update()`;
//   A2  a view scrolled back in history does not move (the visible logical range is unchanged);
//   A3  a view at the newest bar follows it by exactly one bar (from and to each +1, the width unchanged);
//   A4  the closed minute on screen is the store's sealed row (values correct at the roll).
// Synthetic prices only.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { toChartTime } from './chart/barTime'

const S = vi.hoisted(() => ({ calls: [], chart: null, series: [] }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('lightweight-charts', async () => {
  const builds = await import('../testing/chartLibraryBuilds')
  builds.stubCanvasForChartLibrary()
  const lib = (await builds.loadChartLibraryBuilds()).patched
  const kindOf = (def) => (def === lib.CandlestickSeries ? 'candle' : def === lib.HistogramSeries ? 'histogram'
    : def === lib.LineSeries ? 'line' : 'other')
  const recorded = (s, kind) => {
    const id = S.series.length
    S.series.push({ s, kind })
    const setData = s.setData.bind(s)
    const update = s.update.bind(s)
    s.setData = (d) => { S.calls.push({ m: 'setData', id, kind, n: Array.isArray(d) ? d.length : 0 }); return setData(d) }
    s.update = (p, hist) => { S.calls.push({ m: 'update', id, kind, time: p?.time, hist: !!hist }); try { return update(p, hist) } catch (e) { S.calls.push({ m: 'threw', id, kind, e: String(e.message).slice(0, 120) }); throw e } }
    return s
  }
  const createChart = (el, options) => {
    const chart = lib.createChart(el, { ...(options || {}), autoSize: false, width: 900, height: 500 })
    const addSeries = chart.addSeries.bind(chart)
    chart.addSeries = (def, o, pane) => recorded(addSeries(def, o, pane), kindOf(def))
    S.chart = chart
    return chart
  }
  return { ...lib, createChart }
})
// every updateChart pass: its bars plan (non-vacuity: the roll IS planned as an append)
vi.mock('./chart/renderPlan', async (orig) => {
  const real = await orig()
  return { ...real, barsRenderPlan: (prev, next) => {
    const p = real.barsRenderPlan(prev, next)
    S.calls.push({ m: 'plan', mode: p.mode, prevN: prev ? prev.length : null, nextN: next ? next.length : null })
    return p
  } }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// Tue 2026-09-22 13:17 ET: the 13:17 minute is forming
const clock = pinWallClock('2026-09-22T17:17:05Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const rows = () => {
  const out = []
  for (let t = et(9, 30), i = 0; t <= et(13, 16); t += 60, i++) {
    const c = 50 + Math.sin(i / 9) * 2
    out.push({ t, o: c - 0.1, h: c + 0.3, l: c - 0.3, c, v: 1000 + (i % 7) * 100 })
  }
  return out
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const candle = () => S.series.filter((x) => x.kind === 'candle').at(-1)?.s

function stubFetch(sym) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (!u.includes('/api/bars/')) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    if (fetch.mock.calls.filter((c) => String(c[0]).includes(`/api/bars/${sym}`)).length > 1) return new Promise(() => {})
    const body = { ticker: sym, tf: '1', bars: rows() }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
}

async function loadGraph() {
  return loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    index: await import('../data/barStore/index'),
    types: await import('../data/barStore/types'),
  }))
}

describe('a bucket roll appends (A1-A4)', () => {
  let M
  beforeAll(async () => { stubFetch('RLX'); M = await loadGraph() }, 30_000)
  afterAll(() => cleanup())

  async function mount() {
    cleanup(); S.calls.length = 0; S.series.length = 0
    M.index._resetBarStoreForTests?.()
    stubFetch('RLX')
    const view = render(<M.StockChart sym="RLX" tf="1" backgroundWarm={false} />)
    await wait(800)
    expect(candle()?.data().length, 'the series was painted').toBeGreaterThan(100)
    const store = M.index.getBarStore()
    const key = M.types.keyOf({ sym: 'RLX', tf: '1' })
    let rev = Date.now()
    const push = async (bucket, c, v) => {
      await act(async () => {
        store.registry.dispatch(key, { type: 'push-bar', key, event: { sym: 'RLX', bar: { t: bucket * 1000, o: 50, h: Math.max(50, c), l: Math.min(50, c), c, v }, rev: ++rev } })
      })
      await wait(60)
    }
    // the forming 13:17 minute, a few ticks (its own paint, before any roll)
    await push(et(13, 17), 50.2, 100)
    await push(et(13, 17), 50.4, 180)
    // any other render of the chart (a quote, a legend, a parent): the bars it renders carry the forming bar as moved
    const rerender = async (n) => { view.rerender(<M.StockChart sym="RLX" tf="1" backgroundWarm={false} data-nonce={n} />); await wait(60) }
    return { store, key, push, rerender }
  }
  const range = () => S.chart.timeScale().getVisibleLogicalRange()

  async function roll(push, minute) {
    const from = S.calls.length
    await push(et(13, minute), 50.6, 40)    // the first trade of a new minute
    await push(et(13, minute), 50.7, 90)
    await wait(300)                          // every pass the roll causes, settled
    return S.calls.slice(from)
  }

  it('A1/A2/A4: scrolled back in history, a roll re-sets nothing and the view does not move', async () => {
    const { store, key, push } = await mount()
    // the member's view: well back in the session, newest bar off screen
    await act(async () => { S.chart.timeScale().setVisibleLogicalRange({ from: 60, to: 120 }) })
    await wait(100)
    const before = range()
    expect(before.to, 'non-vacuity: the newest bar is off screen').toBeLessThan(candle().data().length - 5)
    for (const minute of [18, 19, 20]) {
      const calls = await roll(push, minute)
      expect(calls.some((c) => c.m === 'plan' && c.mode === 'append'), `13:${minute}: non-vacuity: the roll reached the chart as a pass`).toBe(true)
      const sets = calls.filter((c) => c.m === 'setData')
      expect(sets, `13:${minute}: no series is set again (${JSON.stringify(sets)})`).toEqual([])
      expect(calls.some((c) => c.m === 'update' && c.kind === 'candle'), 'the candles are written with update()').toBe(true)
      const r = range()
      expect(r.from, `13:${minute}: the view stays put`).toBeCloseTo(before.from, 6)
      expect(r.to).toBeCloseTo(before.to, 6)
      // A4: the minute that just closed, on screen, is the store's sealed row
      const snap = store.getSnapshot(key)
      const closed = snap.bars.find((b) => b.t === et(13, minute - 1))
      expect(closed, 'the sealed row').toBeTruthy()
      const onScreen = candle().data().find((p) => p.time === toChartTime(closed.t))
      expect(onScreen).toMatchObject({ open: closed.o, high: closed.h, low: closed.l, close: closed.c })
      expect(candle().data().at(-1).time, 'the forming minute is the newest point').toBe(toChartTime(et(13, minute)))
    }
  }, 30_000)

  it('A3: at the newest bar, a roll follows it by exactly one bar', async () => {
    const { push } = await mount()
    await wait(100)
    let before = range()
    const n = candle().data().length
    expect(before.to, 'non-vacuity: the newest bar is in view').toBeGreaterThan(n - 1)
    for (const minute of [18, 19]) {
      const calls = await roll(push, minute)
      expect(calls.filter((c) => c.m === 'setData'), `13:${minute}: no series is set again`).toEqual([])
      expect(calls.filter((c) => c.m === 'threw'), `13:${minute}: no write was refused by the library`).toEqual([])
      const r = range()
      expect(r.from - before.from, `13:${minute}: shifted by one bar`).toBeCloseTo(1, 6)
      expect(r.to - before.to).toBeCloseTo(1, 6)
      before = r
    }
  }, 30_000)

  // (2026-11-30, the noon profiles: ~80% of a live chart's allocation inside the library, the signature of whole-series
  // setData on live ticks) A5: the newest closed row restated (the feed's FINAL of the minute, values moved) is the
  // 'incremental' plan; its write must reach the library as update(). It used to throw (the base candles are frozen
  // objects and the library writes a key onto what update() is handed) and every such pass fell through to a full
  // setData of the candles and the volume.
  it('A5: forming-bar ticks (with renders between) and a restated newest closed row re-set nothing', async () => {
    const { store, key, push, rerender } = await mount()
    await roll(push, 18)
    const from = S.calls.length
    for (let i = 0; i < 10; i++) {   // ticks of the forming minute, each followed by an unrelated render of the chart
      await push(et(13, 18), 50.7 + i / 100, 100 + i)
      await rerender(i)
    }
    expect(S.calls.slice(from).filter((c) => c.m === 'setData'), 'ticks and renders: no series is set again').toEqual([])
    expect(S.calls.slice(from).some((c) => c.m === 'update' && c.kind === 'candle'), 'non-vacuity: the ticks were painted').toBe(true)
    await act(async () => {
      store.registry.dispatch(key, { type: 'push-final', key, event: { sym: 'RLX', bar: { t: et(13, 17) * 1000, o: 50, h: 50.9, l: 49.8, c: 50.55, v: 777 }, rev: Date.now() + 1e6 } })
    })
    await wait(300)
    // ...and the forming minute's own final (same time, values moved): the newest painted row changed alone
    await act(async () => {
      store.registry.dispatch(key, { type: 'push-final', key, event: { sym: 'RLX', bar: { t: et(13, 18) * 1000, o: 50, h: 51.2, l: 49.9, c: 51.1, v: 888 }, rev: Date.now() + 2e6 } })
    })
    await wait(300)
    const calls = S.calls.slice(from)
    expect(calls.some((c) => c.m === 'plan' && (c.mode === 'incremental' || c.mode === 'append') && c.prevN === c.nextN), 'non-vacuity: the forming minute final reached the chart as an in-place pass').toBe(true)
    expect(calls.some((c) => c.m === 'plan' && c.mode === 'append' && c.prevN === c.nextN), 'non-vacuity: the restated row reached the chart as a pass').toBe(true)
    expect(calls.filter((c) => c.m === 'setData'), 'no series is set again').toEqual([])
    expect(calls.filter((c) => c.m === 'threw'), 'no write was refused by the library').toEqual([])
    const row = store.getSnapshot(key).bars.find((b) => b.t === et(13, 17))
    expect(candle().data().find((p) => p.time === toChartTime(et(13, 17)))).toMatchObject({ high: row.h, low: row.l, close: row.c })

    // A6: every line the live writes kept (the averages, written point by point) holds what a FULL recompute draws: a
    // fresh chart on the same store, set in full, compared value by value at every time both hold (the library's rows)
    const lineRows = () => S.series.filter((x) => x.kind === 'line').map((x) => new Map(x.s.data().filter((p) => Number.isFinite(p.value)).map((p) => [p.time, p.value])))
    const live = lineRows()
    expect(live.filter((m) => m.size > 100).length, 'non-vacuity: the default averages are drawn').toBeGreaterThan(1)
    cleanup(); S.series.length = 0
    render(<M.StockChart sym="RLX" tf="1" backgroundWarm={false} />)
    await wait(800)
    const fresh = lineRows()
    expect(fresh.length).toBe(live.length)
    let compared = 0
    fresh.forEach((m, i) => {
      for (const [t, v] of m) {
        if (!live[i].has(t)) continue
        expect(live[i].get(t), `line ${i} at ${t}`).toBeCloseTo(v, 9)
        compared++
      }
    })
    expect(compared, 'non-vacuity: values were compared').toBeGreaterThan(400)
  }, 30_000)

  // (2026-11-30, close wave run 46506762396: a zoomed-out SPY 1m tick cost 85-94 ms p50 against 16 ms at the default zoom)
  // A7: a forming-bar tick is a CONSTANT set of library writes, whatever the view: the same update() calls per tick with the
  // whole history on screen as at the default zoom, and never a setData.
  it('A7: the library writes per tick are the same at a full-history view as at the default zoom', async () => {
    const { store, key, push } = await mount()
    // (the forming bucket as the store holds it: an earlier test of this file may have rolled the shared store on)
    const formingT = store.getSnapshot(key).developing.t
    const perTick = async (label) => {
      const out = []
      for (let i = 0; i < 6; i++) {
        const from = S.calls.length
        await push(formingT, 50.5 + i / 100, 1000 + i)
        const calls = S.calls.slice(from).filter((c) => c.m === 'update' || c.m === 'setData')
        expect(calls.filter((c) => c.m === 'setData'), `${label} tick ${i}: no setData`).toEqual([])
        out.push(calls.map((c) => `${c.m}:${c.kind}`).sort().join(','))
      }
      return out
    }
    const dflt = await perTick('default zoom')
    const n = candle().data().length
    await act(async () => { S.chart.timeScale().setVisibleLogicalRange({ from: -5, to: n + 5 }) })
    await wait(100)
    const range = S.chart.timeScale().getVisibleLogicalRange()
    expect(range.to - range.from, 'non-vacuity: the whole history is on screen').toBeGreaterThan(n)
    const full = await perTick('full history')
    expect(dflt[0].split(',').filter((x) => x.startsWith('update:candle')).length, 'non-vacuity: the candle is written per tick').toBe(1)
    // ⚡ (2026-12-02, noop-pass) a write of the value the library already holds is no longer handed (chart/windowedChart.js
    // rec.upd, chart/optionsCovered.js pointCovered), so a tick's set is "what changed": the rail is now that a full-history
    // view never costs MORE writes than the default zoom, tick for tick, and the candle is written on every tick at both.
    // (Measured: at full history the volume item handed each tick is the SAME value, so it is not written; master wrote that
    // identical value every tick. That the volume handed there does not follow the tick is master's behaviour, unchanged.)
    expect(dflt.every((x) => x === dflt[0]), `one write set per tick at the default zoom (${[...new Set(dflt)].join(' | ')})`).toBe(true)
    const bag = (set) => set.split(',').reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map())
    full.forEach((set, i) => {
      const d = bag(dflt[i])
      for (const [k, c] of bag(set)) expect(c, `full history tick ${i}: ${k} written no more than at the default zoom (${set} | ${dflt[i]})`).toBeLessThanOrEqual(d.get(k) || 0)
      expect(set.split(',').filter((x) => x === 'update:candle').length, `full history tick ${i}: the candle is written`).toBe(1)
    })
  }, 30_000)
})
