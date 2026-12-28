// (2026-12-28) The real chart component of a live coin reads its bars the moment the server says the price changed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { __resetCoinPush } from '../lib/coinPush'

const draws = vi.hoisted(() => ({ list: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const series = {
    setData: (d) => {
      if (Array.isArray(d) && (d.length === 0 || d[0]?.open != null)) draws.list.push({ n: d.length })
    },
    update: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    getPane: () => ({ paneIndex: () => 0 }), priceFormatter: () => ({ format: (p) => String(p) }),
    dataByIndex: () => null, barsInLogicalRange: () => null,
  }
  const chart = {
    addSeries: () => series, addCandlestickSeries: () => series, addHistogramSeries: () => series,
    addLineSeries: () => series, addAreaSeries: () => series, addBarSeries: () => series,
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
const idbh = vi.hoisted(() => ({ delay: 0, store: new Map() }))
vi.mock('../utils/barsIDB', async (orig) => {
  const real = await orig()
  return { ...real,
    idbGet: async (sym, tf) => {
      await new Promise(r => setTimeout(r, idbh.delay))
      return idbh.store.get(`${sym}_${tf}`) ?? null
    },
    idbPut: async () => {},
    idbGetHistory: async () => null, idbPutHistory: async () => null,
  }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))


const { default: StockChart } = await import('./StockChart')

const open = []
class FakeES {
  constructor(url) { this.url = url; this.on = {}; open.push(this) }
  addEventListener(n, f) { this.on[n] = f }
  close() { this.closed = true }
}
const day = 86400
const bars = () => {
  const d0 = Math.floor(Date.now() / 1000 / day) * day
  return Array.from({ length: 300 }, (_, i) => ({ t: new Date((d0 - (299 - i) * day) * 1000).toISOString().slice(0, 10), o: 100, h: 101, l: 99, c: 100.5, v: 10 }))
}
const asks = () => fetch.mock.calls.filter(([u]) => /\/api\/bars\/(BTCUSD|AAPL)\b/.test(String(u))).length
beforeEach(() => {
  open.length = 0
  vi.stubGlobal('EventSource', FakeES)
  vi.stubGlobal('fetch', vi.fn(async (u) => {
    const body = /\/api\/bars\//.test(String(u)) ? { bars: bars(), source: 'x', newest_bar_is_forming: true, ...(/BTCUSD/.test(u) ? { live_poll_ms: 2000 } : {}) } : {}
    return { ok: true, status: 200, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
afterEach(() => { cleanup(); __resetCoinPush(); vi.unstubAllGlobals() })
const pause = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

describe('a live coin on the real chart', () => {
  it('is read on the message, not on its clock', async () => {
    render(<StockChart sym="BTCUSD" tf="D" roundTheClock />)
    await vi.waitFor(() => expect(asks()).toBeGreaterThan(0), { timeout: 4000 })
    await vi.waitFor(() => expect(open.some((e) => /coins\?pairs=BTCUSD/.test(e.url))).toBe(true), { timeout: 4000 })
    const es = open.find((e) => /coins/.test(e.url))
    act(() => es.on.hello({ data: '{"live":true}' }))
    await pause(3200)
    const n = asks()
    act(() => es.onmessage({ data: '["BTCUSD"]' }))
    await pause(150)
    expect(asks()).toBe(n + 1)
  }, 15_000)
  it('CONTROL: a stock opens no coin stream', async () => {
    render(<StockChart sym="AAPL" tf="D" />)
    await vi.waitFor(() => expect(asks()).toBeGreaterThan(0), { timeout: 4000 })
    await pause(500)
    expect(open.filter((e) => /coins/.test(e.url))).toEqual([])
  })
})
