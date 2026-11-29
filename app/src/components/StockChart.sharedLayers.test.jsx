// ⭐⭐ (2026-11-29, the chart's boot garbage, lane A) TWO CHARTS ON THE SAME BARS DERIVE THEM ONCE.
// A board keeps a hidden layer beside the chart in front (the double buffer's shadow) and prepares the rows around it
// (neighbor frames); all three ask the per-bar arrays (candles, closes, volume, its average) and the chart times of the
// SAME bars array. Those answers are filed under the recipe's signature, and the signature named the chart's
// `adjustTime` BY IDENTITY: a `useCallback` per chart instance, so every layer filed its own copy of the same numbers.
// Measured here as the chart-time arrays built: a second chart on the same bars built its own (red on acde90bb70).
// `adjustTime` is now ONE module function (`chartAdjustTime`, the same pure barTime.toChartTime), so the second chart
// finds the first one's arrays.
import { describe, it, expect, vi, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ log: [], n: 0, rec: false }))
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


async function mountTwo() {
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
    nf: await import('./chart/neighborFrames'),
    binder: await import('./chart/engine/binder'),
  }))
  M.nf.__setNeighborFramesForTests(true)
  M.nf.__resetNeighborFramesStatsForTests()
  M.binder.__resetSharedColumnsForTests()
  const first = render(<M.StockChart sym="AAA" tf="D" backgroundWarm={false} settingsOverride={SETTINGS} onSettingsPersist={noop} />)
  await wait(900)
  const afterFirst = JSON.parse(JSON.stringify(M.nf.neighborFramesStats()))
  const colsFirst = { ...M.binder.sharedColumnStats() }
  // the second layer: the same symbol, timeframe and settings (what a shadow set to this row, or a preparer, asks)
  const second = render(<M.StockChart sym="AAA" tf="D" backgroundWarm={false} settingsOverride={SETTINGS} onSettingsPersist={noop} />)
  await wait(900)
  const afterSecond = JSON.parse(JSON.stringify(M.nf.neighborFramesStats()))
  const colsSecond = { ...M.binder.sharedColumnStats() }
  const candles = S.log.length
  first.unmount(); second.unmount()
  cleanup()
  M.nf.__setNeighborFramesForTests(null)
  return { afterFirst, afterSecond, candles, colsFirst, colsSecond }
}

describe('a second chart on the same bars finds the first chart’s derived arrays', () => {
  it('builds no chart-time array of its own, and its per-bar arrays are hits', async () => {
    const r = await mountTwo()
    // non-vacuous: the first chart built the chart times and filed its arrays
    expect(r.afterFirst.timesBuilt).toBeGreaterThanOrEqual(1)
    // the second chart built no chart times: it read the first one's
    expect(r.afterSecond.timesBuilt - r.afterFirst.timesBuilt).toBe(0)
    expect(r.afterSecond.timesHit - r.afterFirst.timesHit).toBeGreaterThan(0)
    // and its candles / closes / volume / average were the first one's arrays (deriveFrom hits)
    expect(r.afterSecond.derivedHit - r.afterFirst.derivedHit).toBeGreaterThanOrEqual(4)
    // ⭐ (2026-11-29) and its indicators (three natives, an average of close, an average OF the RSI): the first chart
    // computed them, the second computed NONE of them (binder.takeShared)
    expect(r.colsFirst.computes).toBeGreaterThanOrEqual(5)
    expect(r.colsSecond.computes - r.colsFirst.computes).toBe(0)
    expect(r.colsSecond.hits - r.colsFirst.hits).toBeGreaterThanOrEqual(5)
  }, 30_000)
})
