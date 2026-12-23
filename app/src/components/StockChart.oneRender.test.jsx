// app/src/components/StockChart.oneRender.test.jsx
//
// ⚡⚡ (2026-12-23, R1 one render per chart per switch) THE RENDER COUNTING HARNESS through the REAL StockChart (the bar
// store on, lightweight-charts stubbed: the StockChart.switchRenders harness, its counter `useLegacyDailyTickE` runs once
// per render of StockChart's body). After a switch the shown chart is re-rendered by every new snapshot identity of its
// key. One that DRAWS NOTHING new (useBarSnapshot drawnEqual: the store's bookkeeping, a restating answer) now renders
// nothing; one that changes a drawn bar still renders, and its candle reaches the series.
//   OR1 the switch itself: ONE StockChart render before paint (unchanged), and the renders after it are counted
//   OR2 a server answer restating the shown rows (a new snapshot, the same drawing): 0 StockChart renders, no setData
//   OR3 its must-NOT twin: a correction of the newest closed bar renders, and the candle series is handed the new close
// Mutation proof: the hook's skip removed (useBarSnapshot cb + get) -> OR2 red (the "before" counts printed by it).
// Synthetic symbols and prices only.
import React from 'react'
import { describe, it, expect, vi, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ log: [], n: 0, rec: false, scRenders: 0 }))
// ⭐ THE RENDER COUNTER: StockChart calls this hook once per render of its body, and nothing else calls it
// (grep `useLegacyDailyTickE`). A `ReadoutIsland`'s render does not.
vi.mock('./chart/legacyLiveWriters', async (orig) => {
  const m = await orig()
  return { ...m, useLegacyDailyTickE: (...a) => { S.scRenders++; return m.useLegacyDailyTickE(...a) } }
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (type) => {
    const id = ++S.n
    const kind = type === real.CandlestickSeries ? 'candle' : type === real.HistogramSeries ? 'histogram' : type === real.LineSeries ? 'line' : 'other'
    const s = {
      setData: (d) => { if (S.rec) S.log.push([`${kind}#${id}`, 'setData', JSON.stringify(d)]) },
      update: (p) => { if (S.rec) S.log.push([`${kind}#${id}`, 'update', JSON.stringify(p)]) },
      data: () => [],
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: () => null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    return s
  }
  const chart = {
    addSeries: (type) => make(type),
    addCandlestickSeries: () => make(real.CandlestickSeries), addHistogramSeries: () => make(real.HistogramSeries),
    addLineSeries: () => make(real.LineSeries), addAreaSeries: () => make(null), addBarSeries: () => make(null),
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
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [], setHeight: () => {}, setStretchFactor: () => {}, getStretchFactor: () => 1, paneIndex: () => 0 }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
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

// a Saturday: the newest daily bar is settled and nothing forms
const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const rowsFor = (k) => {
  const out = []
  const d = new Date(Date.UTC(2021, 0, 4))
  let i = 0
  while (d.toISOString().slice(0, 10) <= '2026-11-13') {
    const iso = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const c = 40 * k + Math.sin(i / 11) * 6 * k + i * 0.01
      out.push({ t: iso, o: c - 0.5, h: c + 1.5, l: c - 1.7, c, v: 1e6 + ((i * 7919 * k) % 500000) })
      i++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const BARS = { AAA: rowsFor(1), BBB: rowsFor(2) }

// the chart's own blob: three natives, an average of close, an average OF the RSI
const SETTINGS = {
  indicatorInstances: [
    { instanceId: 'nf-rsi', defId: 'rsi', inputs: {}, hidden: false },
    { instanceId: 'nf-macd', defId: 'macd', inputs: {}, hidden: false },
    { instanceId: 'nf-bb', defId: 'bb', inputs: {}, hidden: false },
    { instanceId: 'nf-ma', defId: 'movingAverage', inputs: { source: 'close', period: 50 }, hidden: false },
    { instanceId: 'nf-ma-rsi', defId: 'movingAverage', inputs: { source: '@nf-rsi::rsi', period: 9 }, hidden: false },
  ],
}
const noop = () => {}


// BBB's band (68-105) and AAA's (34-59) are disjoint: a candle payload in BBB's band is BBB's
const isBBBCandles = (entry) => {
  if (!entry || !String(entry[0]).startsWith('candle#') || entry[1] !== 'setData') return false
  const d = JSON.parse(entry[2])
  return Array.isArray(d) && d.some((p) => p && typeof p.close === 'number' && p.close > 65)
}
const closeOf = (sym) => BARS[sym][BARS[sym].length - 1].c.toFixed(2)
/** The chart's DOM with what a render cannot be asked to reproduce (React's generated ids) normalised. */
const domOf = (c) => c.innerHTML.replace(/:r[0-9a-z]+:|«r[0-9a-z]+»/g, ':id:')


async function setUp() {
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  S.log.length = 0
  S.n = 0
  S.rec = false
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const m = /\/api\/bars\/([A-Z]+)/.exec(u)
    if (!m || !BARS[m[1]]) return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
    const body = { ticker: m[1], tf: 'D', bars: BARS[m[1]], newest_bar_is_forming: false }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    stats: (await import('../data/barStore/useBarSnapshot')).olderRowsStats,
  }))
  const key = M.chartKeyFor({ sym: 'BBB', resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false })
  const el = (sym) => <M.StockChart sym={sym} tf="D" backgroundWarm={false} settingsOverride={SETTINGS} onSettingsPersist={noop} alwaysShowLegend />
  const view = render(el('AAA'))
  await wait(800)
  M.store.registry.acquire(key)
  await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
  await wait(300)
  S.rec = true
  const sc0 = S.scRenders
  view.rerender(el('BBB'))
  await Promise.resolve()
  const syncRenders = S.scRenders - sc0
  await wait(1500)
  const settleRenders = S.scRenders - sc0
  return { M, key, view, syncRenders, settleRenders, done: () => { S.rec = false; cleanup(); M.store.registry.release(key) } }
}
const candleSets = () => S.log.filter((e) => String(e[0]).startsWith('candle#') && (e[1] === 'setData' || e[1] === 'update'))
const answer = (M, key, bars, extra = {}) => {
  const s = M.store.registry.getBaseSnapshot(key)
  M.store.registry.dispatch(key, { type: 'rest-full', key, gen: s.gen, payload: { ticker: 'BBB', tf: 'D', bars, newest_bar_is_forming: false, ...extra } })
}

describe('one render per chart per switch (OR1-OR3)', () => {
  it('OR1 + OR2: the switch renders once before paint; a restating answer renders nothing', async () => {
    const h = await setUp()
    try {
      // eslint-disable-next-line no-console
      console.log(`[OR1] StockChart renders: before paint ${h.syncRenders}, switch to settled (1.5 s) ${h.settleRenders}`)
      expect(h.syncRenders, 'the switch: one render before paint').toBe(1)
      const before = h.M.store.registry.getBaseSnapshot(h.key)
      expect(before?.restSeen, 'NON-VACUITY: the server answered BBB').toBe(true)
      const k0 = h.M.stats().skipped
      const sc = S.scRenders
      const logged = candleSets().length
      // (a new server revision of the same rows: `seriesRev` is the store's bookkeeping, every drawn field the same)
      await act(async () => { answer(h.M, h.key, BARS.BBB.map((b) => ({ ...b })), { series_rev: 777 }) })
      await wait(300)
      const after = h.M.store.registry.getBaseSnapshot(h.key)
      expect(after, 'NON-VACUITY: the store holds a new snapshot').not.toBe(before)
      const renders = S.scRenders - sc
      // eslint-disable-next-line no-console
      console.log(`[OR2] a restating answer: StockChart renders ${renders}, skipped ${h.M.stats().skipped - k0}, candle writes ${candleSets().length - logged}`)
      expect(renders, 'a change that draws nothing renders nothing').toBe(0)
      expect(candleSets().length - logged, 'and writes no candle').toBe(0)
    } finally { h.done() }
  }, 30000)

  it('OR3 a correction of the newest closed bar renders, and the series is handed the new close', async () => {
    const h = await setUp()
    try {
      const sc = S.scRenders
      const logged = candleSets().length
      const corrected = BARS.BBB.map((b, i, a) => (i === a.length - 1 ? { ...b, c: 99.125, h: Math.max(b.h, 99.125) } : { ...b }))
      await act(async () => { answer(h.M, h.key, corrected) })
      await wait(300)
      const renders = S.scRenders - sc
      const writes = candleSets().slice(logged)
      // eslint-disable-next-line no-console
      console.log(`[OR3] a correction: StockChart renders ${renders}, candle writes ${writes.length}`)
      expect(renders, 'a drawn change renders').toBeGreaterThanOrEqual(1)
      expect(writes.some((e) => e[2].includes('99.125')), 'the candle series got the corrected close').toBe(true)
    } finally { h.done() }
  }, 30000)
})
