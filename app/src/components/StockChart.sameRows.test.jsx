// ⭐⭐ (2026-12-21) SAME ROWS, AS THE CHART DRAWS THEM (data/barStore/adapter.js SAME ROWS; chart/useNeighborFrames
// deriveSession). The real StockChart over the real bar store, on a series double that keeps its points as
// lightweight-charts would (setData replaces; update() replaces or appends the newest point, and with its second argument
// replaces a point the series holds). The chart paints a local copy; then the server's first answer lands.
// Synthetic symbols and prices only. Counted after the answer: the per-bar derivations the chart ran (chartDerived's own
// functions), the writes it made to any series, and its update passes (window.__uctPaints).
//   SC1 the answer holds the same candles: NOTHING is derived again, NO series is written, no pass draws
//   SC2 ...with the pre-market and after-hours rows of the shared key (a regular-hours chart draws none of them): the
//       session filter runs once and hands back the rows drawn; no per-bar array is built, no series written
//   SC3 one closed row's price differs: the candle on screen is the answer's, written in place (no setData of the series)
//   SC4 one closed row's volume differs: the volume series holds the answer's value; the candles are not written
//   SC5 every row differs (a split-adjusted answer): the series is set again and holds the answer
//   OFF the control (SAME ROWS off, what every answer cost): the same candles are derived again in full
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { toChartTime } from './chart/barTime'

const S = vi.hoisted(() => ({ series: [], prices: {}, derived: {} }))
vi.mock('./chart/chartDerived', async (orig) => {
  const m = await orig()
  const counted = (name) => (...a) => { S.derived[name] = (S.derived[name] || 0) + 1; return m[name](...a) }
  return { ...m, sessionBarsOf: counted('sessionBarsOf'), ohlcBaseOf: counted('ohlcBaseOf'), closeDataOf: counted('closeDataOf'),
    volDataOf: counted('volDataOf'), volMaDataOf: counted('volMaDataOf'), computeHVC: counted('computeHVC') }
})
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (type) => {
    const s = {
      kind: type === real.CandlestickSeries ? 'candle' : type === real.HistogramSeries ? 'volume' : 'other',
      points: [], sets: 0, updates: [],
      setData: (d) => { s.sets += 1; s.points = Array.isArray(d) ? d.map((p) => ({ ...p })) : [] },
      update: (p, historical) => {
        const last = s.points[s.points.length - 1]
        s.updates.push({ ...p })
        if (historical) {
          const i = s.points.findIndex((x) => x.time === p.time)
          if (i < 0) throw new Error('historical update of a time the series does not hold')
          s.points[i] = { ...p }
          return
        }
        if (last && p.time < last.time) throw new Error('Cannot update oldest data')
        if (last && last.time === p.time) s.points[s.points.length - 1] = { ...p }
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
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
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
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: S.prices, status: 'idle' }) }))
vi.mock('../hooks/livePriceStore', () => ({
  registerTickers: () => () => {}, subscribe: () => () => {}, getSnapshot: () => S.prices,
  pollNow: () => {}, setUnauthorizedHandler: () => {}, __resetForTest: () => {},
}))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// Tue 2026-09-22 13:17 ET: the 13:15 bucket is forming
const clock = pinWallClock('2026-09-22T17:17:00Z')
afterAll(() => clock.restore())
const et = (h, m, dayBack = 0) => Math.floor(Date.UTC(2026, 8, 22 - dayBack, h + 4, m) / 1000)
const px = (t) => { const i = (t / 300) % 29; const o = 20 + i / 10; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.2, v: 1000 + i * 7 } }
/** the regular-hours 5m rows: yesterday's session and today's to 13:10 */
const regular = () => {
  const out = []
  for (let t = et(9, 30, 1); t < et(16, 0, 1); t += 300) out.push({ t, ...px(t) })
  for (let t = et(9, 30); t <= et(13, 10); t += 300) out.push({ t, ...px(t) })
  return out
}
/** yesterday's after-hours rows and today's pre-market rows */
const extended = () => {
  const out = []
  for (let t = et(16, 0, 1); t < et(18, 0, 1); t += 300) out.push({ t, ...px(t) })
  for (let t = et(8, 0); t < et(9, 30); t += 300) out.push({ t, ...px(t) })
  return out
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const candle = () => S.series.filter((s) => s.kind === 'candle').at(-1)
const volume = () => S.series.filter((s) => s.kind === 'volume').at(-1)
const derivedNow = () => Object.values(S.derived).reduce((a, b) => a + b, 0)
const writesNow = () => S.series.reduce((n, s) => n + s.sets + s.updates.length, 0)
const paintsNow = () => (window.__uctPaints || []).slice()

let M
let answerNow = null
function stubFetch(sym) {
  answerNow = null
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (!u.includes(`/api/bars/${sym}`)) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    if (answerNow) return new Promise(() => {})   // the store's one request: later polls stay pending
    return new Promise((resolve) => {
      answerNow = (bars) => resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({ ticker: sym, tf: '5', bars }) })
    })
  }))
}
/** the chart on `sym`, painted from a local copy of the regular-hours rows; the counters as they stand then.
 *  `regularOnly`: a regular-hours chart (the default follows the member's setting: extended hours drawn). */
async function shown(sym, { regularOnly = false } = {}) {
  cleanup(); S.series.length = 0
  M.index._resetBarStoreForTests?.()
  M.adapter._resetAdapterMemos()
  stubFetch(sym)
  const store = M.index.getBarStore()
  const key = M.types.keyOf({ sym, tf: '5' })
  store.registry.dispatch(key, { type: 'idb-hit', key, gen: store.getSnapshot(key).gen, payload: { bars: regular() } })
  render(<M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={regularOnly ? false : null} />)
  await wait(600)
  expect(candle()?.points.length, 'NON-VACUITY: the local copy is painted').toBe(regular().length)
  expect(store.getSnapshot(key).restSeen, 'NON-VACUITY: no answer yet').toBe(false)
  expect(typeof answerNow, 'NON-VACUITY: the request is out').toBe('function')
  return { store, key, derived: derivedNow(), writes: writesNow(), paints: paintsNow().length, sets: candle().sets, base: store.getBaseSnapshot(key) }
}
async function answered(x, bars) {
  await act(async () => { answerNow(bars) })
  await wait(400)
  const base = x.store.getBaseSnapshot(x.key)
  expect(base.restSeen, 'NON-VACUITY: the answer landed').toBe(true)
  expect(base.bars, 'NON-VACUITY: the store made a new array').not.toBe(x.base.bars)
  return {
    derived: derivedNow() - x.derived, writes: writesNow() - x.writes, sets: candle().sets - x.sets,
    passes: paintsNow().slice(x.paints).map((p) => p.mode), base,
  }
}
const onScreen = () => candle().points.map((p) => ({ time: p.time, open: p.open, high: p.high, low: p.low, close: p.close }))
const asCandles = (rows) => rows.map((r) => ({ time: toChartTime(r.t), open: r.o, high: r.h, low: r.l, close: r.c }))

beforeAll(async () => {
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    index: await import('../data/barStore/index'),
    types: await import('../data/barStore/types'),
    adapter: await import('../data/barStore/adapter'),
  }))
}, 60_000)   // (the chart's whole module graph: over the 10 s hook default on a busy runner)
afterAll(() => cleanup())
beforeEach(() => { M.adapter.__setSameRowsForTests(true) })

describe('the server\u2019s first answer over the local copy the chart drew', () => {
  it('non-vacuity: the chart reads the bar store in this graph', () => { expect(M.__barStore).toBe(true) })

  it('SC1 the same candles: nothing derived again, no series written, no pass that draws', async () => {
    const x = await shown('SRA')
    const a = await answered(x, regular())
    expect(a.base.bars.every((r) => r.src === 'rest'), 'NON-VACUITY: every row was re-sourced').toBe(true)
    expect(a, 'derivations / series writes / passes after the answer').toMatchObject({ derived: 0, writes: 0 })
    expect(a.passes.filter((m) => m !== 'noop')).toEqual([])
    expect(onScreen()).toEqual(asCandles(regular()))
  })

  it('SC2 ...with the pre-market and after-hours rows a regular-hours chart does not draw: no per-bar array built, no series written', async () => {
    const x = await shown('SRB', { regularOnly: true })
    const d0 = { ...S.derived }
    const all = [...regular(), ...extended()].sort((p, q) => p.t - q.t)
    const a = await answered(x, all)
    expect(a.base.bars.length, 'NON-VACUITY: the key holds the extended rows').toBe(all.length)
    const built = ['ohlcBaseOf', 'closeDataOf', 'volDataOf', 'volMaDataOf', 'computeHVC'].reduce((n, k) => n + (S.derived[k] || 0) - (d0[k] || 0), 0)
    expect({ built, writes: a.writes }).toEqual({ built: 0, writes: 0 })
    expect((S.derived.sessionBarsOf || 0) - (d0.sessionBarsOf || 0), 'the session filter ran (the rows changed) and handed back the rows drawn').toBeGreaterThan(0)
    expect(a.passes.filter((m) => m !== 'noop')).toEqual([])
    expect(onScreen()).toEqual(asCandles(regular()))
  })

  it('SC2 control: an extended-hours chart draws those rows', async () => {
    const x = await shown('SRG')
    const all = [...regular(), ...extended()].sort((p, q) => p.t - q.t)
    const a = await answered(x, all)
    expect(a.writes).toBeGreaterThan(0)
    expect(onScreen()).toEqual(asCandles(all))
  })

  it('SC3 one closed row\u2019s price differs: that candle is the answer\u2019s, written in place', async () => {
    const x = await shown('SRC')
    const rows = regular()
    const k = rows.length - 3
    rows[k] = { ...rows[k], c: rows[k].c + 0.3, h: rows[k].h + 0.3 }
    const a = await answered(x, rows)
    expect(a.sets, 'the candle series is not set again').toBe(0)
    expect(candle().updates.map((p) => p.time)).toContain(toChartTime(rows[k].t))
    expect(onScreen()).toEqual(asCandles(rows))
  })

  it('SC4 one closed row\u2019s volume differs: the volume series holds it, the candles are not written', async () => {
    const x = await shown('SRD')
    const rows = regular()
    const k = rows.length - 3
    rows[k] = { ...rows[k], v: rows[k].v + 555 }
    const u0 = candle().updates.length
    const a = await answered(x, rows)
    expect({ sets: a.sets, candleUpdates: candle().updates.length - u0 }).toEqual({ sets: 0, candleUpdates: 0 })
    expect(volume().points.find((p) => p.time === toChartTime(rows[k].t))?.value).toBe(rows[k].v)
    expect(onScreen()).toEqual(asCandles(rows))
  })

  it('SC5 every row differs (a split-adjusted answer): the series is set again and holds the answer', async () => {
    const x = await shown('SRE')
    const rows = regular().map((r) => ({ ...r, o: r.o / 2, h: r.h / 2, l: r.l / 2, c: r.c / 2, v: r.v * 2 }))
    const a = await answered(x, rows)
    expect(a.sets).toBeGreaterThan(0)
    expect(onScreen()).toEqual(asCandles(rows))
  })

  it('OFF (the control): the same candles are derived again in full', async () => {
    M.adapter.__setSameRowsForTests(false)
    const x = await shown('SRF')
    const a = await answered(x, regular())
    expect(a.derived, 'the per-bar arrays were built again').toBeGreaterThan(2)
    expect(a.writes, 'the pass compared every bar and wrote nothing: the cost was the work, never a write').toBe(0)
    expect(onScreen()).toEqual(asCandles(regular()))
  })
})
