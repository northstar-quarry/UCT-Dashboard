// ⚡ (2026-12-13, the click switch's render: the close line was 2.0 ms of StockChartBody's 17-27 at 4x CPU) A CANDLE CHART
// DERIVES NO CLOSE SERIES (chart/closeDataGate.js), AND DRAWS EXACTLY WHAT IT DREW. The REAL StockChart mounts one row and
// switches to the next, once deriving the close series as before (the gate forced) and once not; every series' every
// `setData` / `update`, in order, with its data, must be the same. A line chart, which DOES draw it, is the control: its
// main series is handed the closes either way.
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

const BARS = { AAA: rowsFor(1), BBB: rowsFor(2) }
const noop = () => {}
const CANDLES = { chartType: 'candles', indicatorInstances: [] }
const LINE = { chartType: 'line', indicatorInstances: [] }

/** Mount AAA, switch to BBB: every series call recorded, and the points the derivations built. */
async function mountAndSwitch({ forced, nf, settings }) {
  S.log.length = 0
  S.n = 0
  S.rec = true
  vi.stubGlobal('fetch', vi.fn((url) => {
    const m = /\/api\/bars\/([A-Z]+)/.exec(String(url))
    const body = m && BARS[m[1]] ? { ticker: m[1], tf: 'D', bars: BARS[m[1]], newest_bar_is_forming: false } : {}
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    gate: await import('./chart/closeDataGate'),
    nf: await import('./chart/neighborFrames'),
    derived: await import('./chart/chartDerived'),
  }))
  M.gate.__forceCloseDataForTests(forced)
  M.nf.__setNeighborFramesForTests(nf)
  M.derived.__resetDerivedRowStatsForTests()
  const view = render(<M.StockChart sym="AAA" tf="D" backgroundWarm={false} settingsOverride={settings} onSettingsPersist={noop} />)
  await wait(800)
  view.rerender(<M.StockChart sym="BBB" tf="D" backgroundWarm={false} settingsOverride={settings} onSettingsPersist={noop} />)
  await wait(800)
  S.rec = false
  const built = M.derived.derivedRowStats().built
  cleanup()
  M.gate.__forceCloseDataForTests(false)
  M.nf.__setNeighborFramesForTests(null)
  vi.unstubAllGlobals()
  return { log: S.log.slice(), built }
}

const sameCalls = (a, b) => {
  expect(a.log.length, 'the same number of series calls').toBe(b.log.length)
  for (let i = 0; i < b.log.length; i++) expect(a.log[i], `call ${i} (${b.log[i][0]} ${b.log[i][1]})`).toEqual(b.log[i])
}
const rowsOfCall = (c) => JSON.parse(c[2])

describe('a candle chart derives no close series and draws exactly what it drew', () => {
  for (const nf of [false, true]) {
    it(`C1 candles, neighbor frames ${nf ? 'on' : 'off'}: every series handed the same data; the close series never built`, async () => {
      const before = await mountAndSwitch({ forced: true, nf, settings: CANDLES })
      const after = await mountAndSwitch({ forced: false, nf, settings: CANDLES })
      const candles = before.log.filter(([s, m]) => s.startsWith('candle') && m === 'setData')
      expect(candles.length, 'NON-VACUITY: the candles were drawn').toBeGreaterThan(0)
      expect(candles.some((c) => rowsOfCall(c).some((p) => p && 'open' in p)), 'NON-VACUITY: drawn as OHLC rows').toBe(true)
      sameCalls(after, before)
      // the close series was a point per bar of each row (AAA, then BBB): those points are no longer built
      expect(before.built - after.built, `built ${before.built} before, ${after.built} after`).toBeGreaterThanOrEqual(BARS.BBB.length)
    }, 60_000)
  }
  it('C2 CONTROL: a line chart draws its closes, with or without the gate forced', async () => {
    const before = await mountAndSwitch({ forced: true, nf: true, settings: LINE })
    const after = await mountAndSwitch({ forced: false, nf: true, settings: LINE })
    sameCalls(after, before)
    // the main series (a line) was handed the closes: its newest point is BBB's newest close
    const lastClose = BARS.BBB[BARS.BBB.length - 1].c
    const mains = after.log.filter((c) => c[0].startsWith('line') && c[1] === 'setData' && rowsOfCall(c).some((p) => p && p.value === lastClose))
    expect(mains.length, 'NON-VACUITY: the line was handed the close series').toBeGreaterThan(0)
    expect(after.built - before.built, 'the line chart builds the same points either way').toBe(0)
  }, 60_000)
})
