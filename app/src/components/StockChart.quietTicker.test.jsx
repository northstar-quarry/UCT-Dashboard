// A STOCK THAT HAS NOT TRADED TODAY GETS NO CANDLE DATED TODAY (2026-12-29).
//
// In the middle of a session the page can hold a price row that states an EARLIER one (chart/liveBarClassify
// `rowOfEarlierSession`): the server's last-session row (`market_closed`: none of the tickers that read had to fetch has a
// day yet), or a row kept from yesterday by a page that slept. Its day_open / day_high / day_low are yesterday's, and the
// chart drew yesterday's candle a second time, dated today. Stated on the drawn candles, for both bar sources:
//   Q1 daily, the last-session row (its close dated yesterday, or not dated): no candle of today at the first paint, none
//      after more polls, and yesterday's candle is as the server gave it
//   Q2 it trades a minute later: today's candle comes from the real row, once
//   Q3 the row a sleeping page kept from yesterday: the same as Q1
//   Q4 the first day of a new week and of a new month: no candle of the new period; the real row draws it
//   Q5 the second source (the today pack): it lacks the stock, no candle; it holds it, the pack's candle
//   Q6 pre-market, a half day after its close, a holiday, after the close: no second candle, today's stays the server's
import React from 'react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { render, cleanup, waitFor, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore, BARSTORE_MODES } from '../testing/barStoreModes'

const spy = vi.hoisted(() => ({ setVisibleLogicalRange: null, last: null }))
const seriesLog = vi.hoisted(() => ({ calls: [] }))
const world = vi.hoisted(() => ({ sym: 'Q0', idbEntry: null, packBar: null, packUsable: false, prices: {}, subs: new Set(), netBars: null }))

vi.mock('./chart/ChartVLineOverlay', () => ({ default: () => null }))
vi.mock('lightweight-charts', () => {
  let _sid = 0
  const mkSeries = () => {
    const id = ++_sid
    return {
      setData: (d) => { seriesLog.calls.push({ id, op: 'setData', data: d }) },
      update: (d) => { seriesLog.calls.push({ id, op: 'update', data: d }) },
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {},
      attachPrimitive: () => {}, detachPrimitive: () => {},
      priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      dataByIndex: () => null, getPane: () => ({ getHeight: () => 300, paneIndex: () => 0 }),
      barsInLogicalRange: () => null, data: () => [], seriesType: () => 'Candlestick',
    }
  }
  const timeScale = {
    applyOptions: () => {}, fitContent: () => {},
    setVisibleLogicalRange: (r) => { spy.setVisibleLogicalRange?.(r); spy.last = r },
    getVisibleLogicalRange: () => spy.last,
    setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
    unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
    resetTimeScale: () => {}, options: () => ({}), width: () => 900,
    subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0,
    timeToIndex: () => 0, height: () => 40, scrollPosition: () => 0,
  }
  const chart = {
    addSeries: () => mkSeries(), addCandlestickSeries: () => mkSeries(), addHistogramSeries: () => mkSeries(),
    addLineSeries: () => mkSeries(), addAreaSeries: () => mkSeries(), addBarSeries: () => mkSeries(),
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => timeScale,
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {},
    subscribeClick: () => {}, unsubscribeClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return {
    createChart: () => chart,
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {},
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
    BaselineSeries: {}, LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
  }
})
// The page's price rows, live: a poll that brings a new row re-renders the hook's readers and tells the store's listeners.
vi.mock('../hooks/useRealtimePrices', async () => {
  const { useSyncExternalStore } = await import('react')
  const sub = (cb) => { world.subs.add(cb); return () => world.subs.delete(cb) }
  return { default: () => ({ prices: useSyncExternalStore(sub, () => world.prices), status: 'idle' }) }
})
vi.mock('../hooks/livePriceStore', () => ({
  getSnapshot: () => world.prices,
  subscribe: (cb) => { world.subs.add(cb); return () => world.subs.delete(cb) },
  registerTickers: () => () => {},
}))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../lib/todayPackClient', () => ({
  getTodayBar: () => world.packBar,
  todayPackUsable: () => world.packUsable,
  touchTodayPack: () => Promise.resolve(null),
  ensureTodayPack: () => Promise.resolve(null),
  todayPackAgeMs: () => (world.packUsable ? 1000 : Infinity),
}))
vi.mock('../utils/barsIDB', async (importOriginal) => ({
  ...(await importOriginal()),
  idbGet: async () => world.idbEntry,
  idbPut: async () => {},
}))

const RTH = '2026-09-22T18:00:00Z'            // Tue 2026-09-22, 14:00 ET
const clock = pinWallClock(RTH)
const at = (iso) => Date.parse(iso) / 1000

/** The dates of `n` periods ending at `last` (D: weekdays, W: the Friday of each week, M: the first of each month). */
function dates(tf, last, n = 90) {
  const out = []
  const d = new Date(`${last}T12:00:00Z`)
  while (out.length < n) {
    const dow = d.getUTCDay()
    if (tf !== 'D' || (dow !== 0 && dow !== 6)) out.unshift(d.toISOString().slice(0, 10))
    if (tf === 'M') d.setUTCMonth(d.getUTCMonth() - 1)
    else d.setUTCDate(d.getUTCDate() - (tf === 'W' ? 7 : 1))
  }
  return out
}
/** A quiet stock: the same close day after day, so a price row can never be told from the last candle by its price. */
const BAR = { o: 10.05, h: 10.2, l: 9.9, c: 10, v: 4000 }
const body = (tf, last) => dates(tf, last).map((t) => ({ t, ...BAR }))
/** /api/live-prices' last-session row (api/routers/live_prices.py `_last_session_row`): the last session's own day. */
const lastSessionRow = (closeAt) => ({
  price: 10, change_pct: 0, change: 0, volume: 4000, day_open: 10.05, day_high: 10.2, day_low: 9.9, prev_close: 10, day_close: 10,
  ext_price: null, ext_session: null, observed_at: null, session_close_at: closeAt, market_closed: true,
})
/** A row of a stock with a day of its own, read at `iso`. */
const dayRow = (iso, over = {}) => ({
  price: 10.4, change_pct: 4, change: 0.4, volume: 700, day_open: 10.3, day_high: 10.5, day_low: 10.25, prev_close: 10, day_close: 10.4,
  ext_price: null, ext_session: null, market_session: 'regular', observed_at: at(iso), fetched_at_ms: at(iso) * 1000, ...over,
})
const REAL = { open: 10.3, high: 10.5, low: 10.25, close: 10.4 }

const caught = { error: null }
class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { dead: false } }
  static getDerivedStateFromError() { return { dead: true } }
  componentDidCatch(e) { caught.error = e }
  render() { return this.state.dead ? null : this.props.children }
}
const PROPS = {
  keepPresentOnSymbolChange: true, carryDragPlacement: true, liveUpdates: true,
  rightPadBars: 6, dailyDefaultBars: 126, viewLockKey: 'uct.quiet.viewLock', backgroundWarm: true,
}
/** What the candle series shows: setData and update replayed with lightweight-charts' own placement. */
function drawn() {
  let id = null
  for (const c of seriesLog.calls) if (c.op === 'setData' && Array.isArray(c.data) && c.data.some((x) => x?.open !== undefined)) id = c.id
  if (id == null) return null
  let arr = null
  for (const c of seriesLog.calls) {
    if (c.id !== id) continue
    if (c.op === 'setData') { arr = Array.isArray(c.data) ? c.data.slice() : null; continue }
    if (!arr || !c.data) continue
    const i = arr.findIndex((x) => x?.time === c.data.time)
    if (i >= 0) arr[i] = c.data
    else if (!arr.length || c.data.time > arr[arr.length - 1].time) arr.push(c.data)
  }
  return arr
}
/** The real candles (never the empty slot kept for today) dated `iso` or later. */
const candlesFrom = (iso, list = drawn()) => (list || []).filter((p) => p?.time >= iso && p.open !== undefined)
const ohlc = ({ open, high, low, close }) => ({ open, high, low, close })
const wait = async (ms) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
}
/** One answer of the 2 s price poll. */
const poll = async (row) => {
  await act(async () => { world.prices = row ? { [world.sym]: row } : {}; for (const cb of [...world.subs]) cb() })
  await wait(80)
}

describe.each(BARSTORE_MODES)('a stock that has not traded today (BARSTORE=%s)', (mode) => {
  let StockChart
  let n = 0
  beforeAll(async () => {
    const mod = await loadWithBarStore(mode, async () => ({ default: (await import('./StockChart')).default }))
    expect(mod.__barStore).toBe(mode)
    StockChart = mod.default
  })
  beforeEach(() => {
    cleanup()
    spy.setVisibleLogicalRange = vi.fn(); spy.last = null; seriesLog.calls = []; caught.error = null
    Object.assign(world, { idbEntry: null, packBar: null, packUsable: false, prices: {}, netBars: null })
    try { localStorage.clear() } catch { /* jsdom has it */ }
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      if (u.includes('/api/bars-history/')) return { ok: true, status: 200, json: async () => ({ ticker: world.sym, sealed: true, bars: [] }) }
      if (u.includes('/api/bars/')) {
        await new Promise((r) => setTimeout(r, 120))
        return { ok: true, status: 200, json: async () => ({ ticker: world.sym, bars: world.netBars || [] }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  /** The member presses the stock at `now`: the copy the browser saved and the server's answer both end at `last`. */
  async function press({ tf = 'D', now = RTH, last, row, pack }) {
    clock.retarget(now)
    world.sym = `QT${mode ? 'S' : 'L'}${++n}`
    const own = body(tf, last)
    world.idbEntry = { bars: own, lastT: last, savedAt: Date.now() }
    world.netBars = own
    if (pack !== undefined) { world.packUsable = true; world.packBar = pack }
    world.prices = row ? { [world.sym]: row } : {}
    const before = dates(tf, last, 60).map((t) => ({ t, o: 50, h: 51, l: 49, c: 50, v: 1e6 }))
    const show = (sym, props) => <Boundary><StockChart sym={sym} tf={tf} {...PROPS} {...props} /></Boundary>
    const ui = render(show('AA', { barsOverride: before }))
    await waitFor(() => expect(spy.setVisibleLogicalRange).toHaveBeenCalled(), { timeout: 5000 })
    await wait(40)
    seriesLog.calls = []
    ui.rerender(show(world.sym))
    let first = null
    for (const until = Date.now() + 5000; !first && Date.now() < until;) { await wait(20); const d = drawn(); if (d?.length) first = d }
    expect(first, 'NON-VACUITY: the stock was drawn').toBeTruthy()
    await wait(700)
    /** Away to the other stock and back. */
    const again = async () => {
      ui.rerender(show('AA', { barsOverride: before }))
      await wait(120)
      seriesLog.calls = []
      ui.rerender(show(world.sym))
      await wait(700)
    }
    return { first, again }
  }
  afterEach(() => { expect(caught.error, caught.error?.message).toBeNull() })

  const YDAY_CLOSE = at('2026-09-21T20:00:00Z')
  it.each([['its close dated yesterday', YDAY_CLOSE], ['no date on its close', null]])(
    'Q1 daily, the last-session row (%s): no candle of today, then or later', async (_name, closeAt) => {
      const { first } = await press({ last: '2026-09-21', row: lastSessionRow(closeAt) })
      expect(candlesFrom('2026-09-22', first)).toEqual([])
      expect(candlesFrom('2026-09-22')).toEqual([])
      for (let i = 0; i < 3; i++) await poll(lastSessionRow(closeAt))
      expect(candlesFrom('2026-09-22')).toEqual([])
      expect(candlesFrom('2026-09-21').map(ohlc)).toEqual([{ open: 10.05, high: 10.2, low: 9.9, close: 10 }])
    }, 30000)

  it('Q2 it trades a minute later: today comes from the real row, once', async () => {
    const { again } = await press({ last: '2026-09-21', row: lastSessionRow(YDAY_CLOSE) })
    expect(candlesFrom('2026-09-22')).toEqual([])
    clock.retarget('2026-09-22T18:01:00Z')
    await poll(dayRow('2026-09-22T18:01:00Z'))
    for (const c of candlesFrom('2026-09-22')) expect(ohlc(c)).toEqual(REAL)
    await again()
    expect(candlesFrom('2026-09-22').map((c) => [c.time, ohlc(c)])).toEqual([['2026-09-22', REAL]])
    expect(candlesFrom('2026-09-21')).toHaveLength(2)
  }, 30000)

  it('Q2b its first trade comes by the stream while the polled row is still yesterday\'s: nothing of yesterday\'s range', async () => {
    const { again } = await press({ last: '2026-09-21', row: lastSessionRow(YDAY_CLOSE) })
    clock.retarget('2026-09-22T18:01:00Z')
    await poll({ ...lastSessionRow(YDAY_CLOSE), price: 10.3, updated_at: at('2026-09-22T18:01:00Z') })
    expect(candlesFrom('2026-09-22').filter((c) => c.low < 10.25)).toEqual([])
    await poll({ ...dayRow('2026-09-22T18:01:10Z'), updated_at: at('2026-09-22T18:01:10Z') })
    for (const c of candlesFrom('2026-09-22')) expect(ohlc(c)).toEqual(REAL)
    await again()
    expect(candlesFrom('2026-09-22').map((c) => [c.time, ohlc(c)])).toEqual([['2026-09-22', REAL]])
  }, 30000)

  it('Q3 a row kept from yesterday by a page that slept: no candle of today', async () => {
    const kept = dayRow('2026-09-21T19:59:00Z', { price: 10, day_open: 10.05, day_high: 10.2, day_low: 9.9 })
    const { first } = await press({ last: '2026-09-21', row: kept })
    expect(candlesFrom('2026-09-22', first)).toEqual([])
    await poll({ ...kept })
    expect(candlesFrom('2026-09-22')).toEqual([])
  }, 30000)

  it.each([
    ['W', '2026-09-21T18:00:00Z', '2026-09-18', '2026-09-25', at('2026-09-18T20:00:00Z')],     // Monday: a new week
    ['M', '2026-10-01T18:00:00Z', '2026-09-01', '2026-10-01', at('2026-09-30T20:00:00Z')],     // a new month
  ])('Q4 %s, the first day of a new period: none of the new period; the real row draws it', async (tf, now, last, period, closeAt) => {
    const { first, again } = await press({ tf, now, last, row: lastSessionRow(closeAt) })
    expect(candlesFrom(period, first)).toEqual([])
    await poll(lastSessionRow(closeAt))
    expect(candlesFrom(period)).toEqual([])
    await poll(dayRow(now))
    await again()
    expect(candlesFrom(period).map((c) => [c.time, ohlc(c)])).toEqual([[period, REAL]])
  }, 30000)

  it('Q5 the today pack: a stock it lacks gets no candle, one it holds gets the pack\'s', async () => {
    const without = await press({ last: '2026-09-21', row: lastSessionRow(YDAY_CLOSE), pack: null })
    expect(candlesFrom('2026-09-22', without.first)).toEqual([])
    cleanup(); seriesLog.calls = []; spy.setVisibleLogicalRange.mockClear()
    const held = await press({ last: '2026-09-21', row: lastSessionRow(YDAY_CLOSE), pack: { o: 10.3, h: 10.5, l: 10.25, c: 10.4, v: 700 } })
    expect(candlesFrom('2026-09-22', held.first).map(ohlc)).toEqual([REAL])
  }, 30000)

  it.each([
    ['pre-market', '2026-09-22T12:00:00Z', '2026-09-21', '2026-09-21T20:00:00Z'],
    ['a half day after its close', '2026-11-27T19:00:00Z', '2026-11-25', '2026-11-25T21:00:00Z'],
    ['a holiday', '2026-11-26T16:00:00Z', '2026-11-25', '2026-11-25T21:00:00Z'],
    ['after the close, its own day in the row', '2026-09-23T01:30:00Z', '2026-09-22', '2026-09-22T20:00:00Z'],
  ])('Q6 %s: the newest candle stays the server\'s, once', async (_name, now, last, closeAt) => {
    const { first } = await press({ now, last, row: lastSessionRow(at(closeAt)) })
    await poll(lastSessionRow(at(closeAt)))
    for (const list of [first, drawn()]) {
      expect(candlesFrom(last, list).map((c) => [c.time, ohlc(c)])).toEqual([[last, { open: 10.05, high: 10.2, low: 9.9, close: 10 }]])
    }
  }, 30000)
})
afterAll(() => clock.restore())
