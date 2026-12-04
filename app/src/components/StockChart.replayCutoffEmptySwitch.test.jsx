import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'

// ── Replay cutoff before the new symbol's first bar: nothing of the old symbol stays (2026-12-03) ──
// Reproduced on production: /charts, Replay Mode ON at 2008-12-15, a daily chart showing BMY
// (bars back to 2003) with EMA 9 / EMA 20 / SMA 50 / SMA 200, switched to HCC whose served
// bars start 2017. Every HCC bar is after the cutoff, so the chart has no bars: the candles
// went, but BMY's four moving averages stayed drawn on HCC's chart.
// Invariant, on the REAL component: when the bars left after the cutoff are empty, every
// series on the chart (candles, volume, every overlay) is empty.
// All prices are synthetic.

const T = vi.hoisted(() => ({ series: [] }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const makeSeries = (ctor, options) => {
    const s = {
      __ctor: ctor, __options: { ...(options || {}) }, __data: [], __removed: false,
      setData: (d) => { s.__data = [...(d || [])] },
      update: (p) => {
        if (!p) return
        const last = s.__data[s.__data.length - 1]
        if (last && last.time === p.time) s.__data = [...s.__data.slice(0, -1), p]
        else s.__data = [...s.__data, p]
      },
      applyOptions: (o) => { Object.assign(s.__options, o || {}) },
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => s.__options,
      moveToPane: () => {}, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      dataByIndex: () => null, data: () => s.__data, barsInLogicalRange: () => null,
      priceFormatter: () => ({ format: (p) => String(p) }),
    }
    T.series.push(s)
    return s
  }
  const timeScale = new Proxy({
    getVisibleLogicalRange: () => null, getVisibleRange: () => null,
    options: () => ({ barSpacing: 6, rightOffset: 0 }), width: () => 600, height: () => 40, barSpacing: () => 6,
    timeToIndex: () => null, timeToCoordinate: () => 0, coordinateToTime: () => null, logicalToCoordinate: () => 0, coordinateToLogical: () => 0,
    scrollPosition: () => 0,
  }, { get: (t, p) => (p in t ? t[p] : (typeof p === 'symbol' || p === 'then') ? undefined : () => undefined) })
  const chart = {
    addSeries: (ctor, options) => makeSeries(ctor, options),
    addCustomSeries: (_i, options) => makeSeries('custom', options),
    removeSeries: (s) => { s.__removed = true; const i = T.series.indexOf(s); if (i >= 0) T.series.splice(i, 1) },
    applyOptions: () => {},
    priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    paneSize: () => ({ width: 600, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {}, subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [0, 1, 2, 3].map(() => ({
      getHeight: () => 300, setHeight: () => {}, getHTMLElement: () => document.createElement('div'),
      priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    })),
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
vi.mock('../utils/barsIDB', async (orig) => {
  const real = await orig()
  return { ...real, idbGet: async () => null, idbPut: async () => {}, idbGetHistory: async () => null, idbPutHistory: async () => null }
})
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// Sat 2026-11-14 10:00 ET: market closed.
const clock = pinWallClock('2026-11-14T15:00:00Z')
afterAll(() => clock.restore())

const { default: StockChart } = await import('./StockChart')
const { memClear } = await import('../utils/barsMemCache')

/** Weekday daily bars from `from` to Fri 2026-11-13, oldest first (synthetic zig-zag). */
function daily(from, base) {
  const out = []
  const d = new Date(`${from}T00:00:00Z`)
  const end = Date.UTC(2026, 10, 13)
  let k = 0
  while (d.getTime() <= end) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) {
      const c = base + (k % 11) * 0.3 - (k % 5) * 0.2
      out.push({ t: d.toISOString().slice(0, 10), o: c - 0.1, h: c + 0.5, l: c - 0.5, c, v: 1000 + (k % 7) })
      k++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
const BARS = { OLDCO: daily('2003-01-02', 40), NEWCO: daily('2017-04-13', 90) }
function serve() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (!u.includes('/api/bars/')) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    const ticker = decodeURIComponent(u.match(/\/api\/bars\/([^?]+)/)[1]).toUpperCase()
    const tf = (u.match(/[?&]tf=([^&]+)/) || [])[1]
    if (tf !== 'D' || !BARS[ticker]) return new Promise(() => {})
    const body = { ticker, tf: 'D', bars: BARS[ticker] }
    return new Promise((res) => setTimeout(() => res({ ok: true, status: 200, json: async () => body }), 20))
  }))
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
async function until(cond, ms = 5000) {
  for (let t = 0; t < ms && !cond(); t += 25) await wait(25)
  return cond()
}
const OVERLAYS = [
  { enabled: true, type: 'EMA', period: 9, color: '#111111' },
  { enabled: true, type: 'EMA', period: 20, color: '#222222' },
  { enabled: true, type: 'SMA', period: 50, color: '#333333' },
  { enabled: true, type: 'SMA', period: 200, color: '#444444' },
]
const CUTOFF = '2008-12-15'
const candle = () => T.series.find((s) => s.__data.some((p) => p.open !== undefined))
const ovSeries = () => T.series.filter((s) => OVERLAYS.some((o) => s.__options.color === o.color))
/** Every live series holding any point, with what it is (for a readable failure). */
const nonEmpty = () => T.series.filter((s) => !s.__removed && s.__data.some((p) => p.open !== undefined || p.value !== undefined))
  .map((s) => ({ ctor: String(s.__ctor?.type ?? s.__ctor?.name ?? s.__ctor), color: s.__options.color ?? null, n: s.__data.length }))

beforeEach(() => {
  cleanup(); memClear()
  T.series.length = 0
  try { localStorage.removeItem('barspack.version') } catch { /* */ }
})

describe('replay cutoff before the new symbol\'s first bar', { timeout: 30000 }, () => {
  it('switching to a symbol with no bars on or before the cutoff leaves every series empty (no outgoing MAs)', async () => {
    serve()
    const P = { tf: 'D', overlays: OVERLAYS, replayCutoff: CUTOFF, backgroundWarm: false }
    const view = render(<StockChart sym="OLDCO" {...P} />)
    // The outgoing chart: candles up to the cutoff day, the four legacy averages (the `overlays` prop) and the
    // chart's default moving averages, which are ENGINE instances (the lines production kept drawing).
    expect(await until(() => candle() && ovSeries().filter((s) => s.__data.length > 0).length === 4)).toBe(true)
    expect(candle().__data.filter((p) => p.open !== undefined).at(-1).time).toBe('2008-12-15')
    const engineLines = () => nonEmpty().filter((s) => s.ctor === 'Line' && !OVERLAYS.some((o) => o.color === s.color))
    expect(await until(() => engineLines().length >= 4)).toBe(true)

    view.rerender(<StockChart sym="NEWCO" {...P} />)
    await wait(600)
    // NEWCO's every bar is after the cutoff: the honest "nothing on this day" chart.
    expect(nonEmpty()).toEqual([])

    // ...and back: the emptied series are set again (nothing still believes it holds OLDCO's picture).
    view.rerender(<StockChart sym="OLDCO" {...P} />)
    expect(await until(() => candle() && ovSeries().filter((s) => s.__data.length > 0).length === 4 && engineLines().length >= 4)).toBe(true)
  })
})
