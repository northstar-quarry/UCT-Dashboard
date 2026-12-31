// (2026-12-30, chart/liveOnCopy) THE REAL CHART ON THE DEVICE'S COPY, NO SERVER ANSWER: WHAT IS WRITTEN TO ITS CANDLES?
//   SL1 (red before) the live stream's candle, at once, with no second drawing of the chart; and the volume with it
//   SL2 (red before) after the close: an extended-hours chart takes the stream's 16:05 candle; a regular-hours chart of the same
//       ticker never does (the paint's own rule, which hours a view draws, stands before the answer as after it)
// The real store; the library is a log. All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { toChartTime } from './chart/barTime'

const log = vi.hoisted(() => ({ ops: [], volume: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const series = () => ({
    setData: (d) => { if (Array.isArray(d) && d.length && d[0]?.open != null) log.ops.push({ op: 'setData', n: d.length, last: d[d.length - 1] }) },
    update: (p) => { if (p && p.open != null) log.ops.push({ op: 'update', p }); else if (p && p.value != null && p.color) log.volume.push(p) },
    applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    getPane: () => ({ paneIndex: () => 0 }), priceFormatter: () => ({ format: (x) => String(x) }),
    dataByIndex: () => null, barsInLogicalRange: () => null,
  })
  const chart = {
    addSeries: series, addCandlestickSeries: series, addHistogramSeries: series,
    addLineSeries: series, addAreaSeries: series, addBarSeries: series,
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
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)   // Tue 2026-09-22 (EDT)
const clock = pinWallClock('2026-09-22T17:17:00Z')
afterAll(() => clock.restore())
afterEach(() => cleanup())
const row = (t) => ({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
const rows = (from, to) => { const out = []; for (let t = from; t <= to; t += 300) out.push(row(t)); return out }
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const written = () => log.ops.filter((o) => o.op === 'update').map((o) => o.p)

describe('the chart on the device\'s copy, before the server has answered', () => {
  let M
  beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn((url) => (String(url).includes('/api/bars')
      ? new Promise(() => {})                                          // no answer, ever
      : Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }))))
    M = await loadWithBarStore(true, async () => ({
      StockChart: (await import('./StockChart')).default,
      index: await import('../data/barStore/index'),
      types: await import('../data/barStore/types'),
      chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    }))
  })

  /** The device's copy of `sym` 5m joins the store (persist.hydrate's dispatch), then its chart is drawn. `ext`: extended hours. */
  async function chartOn(sym, copy, ext = false) {
    log.ops.length = 0; log.volume.length = 0
    const store = M.index.getBarStore()
    const key = M.chartKeyFor({ sym, resolvedTf: '5', showExtended: ext, replayCutoff: null, hasOverride: false })
    vi.spyOn(store.persist, 'deviceThroughOf').mockReturnValue(copy.through)
    store.registry.acquire(key)
    store.registry.dispatch(key, { type: M.types.ACTION.DEVICE_HIT, key, gen: store.registry.getSnapshot(key).gen, payload: { sym, saved_at: copy.through * 1000, ...copy } })
    render(<M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={ext} />)
    for (let i = 0; i < 100 && !log.ops.some((o) => o.op === 'setData'); i++) await wait(50)
    await wait(200)
    const push = async (t, b) => {
      await act(async () => { store.registry.dispatch(key, { type: M.types.ACTION.PUSH_BAR, key, event: { sym, bar: { t: t * 1000, ...b }, rev: Date.now() } }) })
      await wait(80)
    }
    return { store, key, push }
  }

  it('SL1 (red before) the stream\'s candle is written at once, and the chart is not drawn again', async () => {
    const c = await chartOn('DCX', { bars: rows(et(9, 30), et(13, 15)), through: et(13, 17), forming_t: et(13, 15) })
    expect(log.ops.some((o) => o.op === 'setData'), 'NON-VACUITY: the copy is drawn').toBe(true)
    expect(c.store.registry.peek(c.key).restSeen, 'NON-VACUITY: no answer').toBe(false)
    const drawn = log.ops.filter((o) => o.op === 'setData').length
    await c.push(et(13, 15), { o: 10, h: 11.3, l: 9, c: 11.2, v: 180 })
    expect(written().at(-1)).toMatchObject({ time: toChartTime(et(13, 15)), open: 10, high: 11.3, low: 9, close: 11.2 })
    expect(log.volume.at(-1)).toMatchObject({ time: toChartTime(et(13, 15)), value: 180 })
    expect(log.ops.filter((o) => o.op === 'setData').length, 'drawn again').toBe(drawn)
    expect(c.store.registry.peek(c.key).restSeen).toBe(false)
  })

  it('SL2 (red before) after the close: an extended-hours chart takes the stream\'s candle, a regular-hours chart never', async () => {
    clock.retarget('2026-09-22T20:06:00Z')                             // 16:06 ET
    const POST = { o: 10.5, h: 10.8, l: 10.4, c: 10.7, v: 60 }
    const both = { bars: rows(et(9, 30), et(16, 0)), through: et(16, 5), eth: true }
    const ext = await chartOn('DCE', both, true)
    expect(log.ops.some((o) => o.op === 'setData'), 'NON-VACUITY: the copy is drawn').toBe(true)
    await ext.push(et(16, 5), POST)
    expect(ext.store.registry.peek(ext.key).restSeen).toBe(false)
    expect(written().at(-1)).toMatchObject({ time: toChartTime(et(16, 5)), close: 10.7 })
    cleanup()
    const rth = await chartOn('DCR', both)
    expect(log.ops.some((o) => o.op === 'setData'), 'NON-VACUITY: the copy is drawn').toBe(true)
    await rth.push(et(16, 5), POST)
    expect(rth.store.registry.peek(rth.key).developing, 'NON-VACUITY: it reached the store').toMatchObject({ t: et(16, 5), c: 10.7 })
    expect(written().filter((p) => p.time === toChartTime(et(16, 5)))).toHaveLength(0)
    expect(log.ops.filter((o) => o.op === 'setData').every((o) => o.last.time < toChartTime(et(16, 5)))).toBe(true)
  })
})
