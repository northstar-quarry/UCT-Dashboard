// THE DAILY CHART OF A TICKER THAT HAS NOT TRADED TODAY, DRAWN FROM THE DEVICE'S COPY (2026-12-29; data/barStore/quietDaily.js, the
// switch `uct.press.quietDaily`). The real chart on the bar store, a fake device, a server that takes 1.5 s. Tue 2026-09-22, 14:00 ET;
// the device's copy ends Mon 09-21 and carries its word that the server holds no row of 09-22.
//   C1 on, the today pack loaded without the ticker: drawn before the server answers, with no candle of today; the same answer then
//      changes nothing on screen
//   C2 off (CONTROL): nothing is drawn before the answer
//   C3 on, the word was false: the answer's candle of today is added, once, and every earlier candle stands
//   C4 on, the proof grows old while the answer is still out: the chart keeps what it shows, never a blank
//   C5 on, a marked price row alone (`market_closed`) is no second witness: nothing before the answer
//   C7 on, a copy that ends four sessions earlier, named whole through the previous one by the build: drawn, and the answer moves
//      nothing (its candles, its empty slots, its frame); not named: nothing before the answer
//   C6 on, it trades before the answer: today's candle comes from the price row, on the chart already shown
import React from 'react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import { render, cleanup, waitFor, act } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const spy = vi.hoisted(() => ({ setVisibleLogicalRange: null, last: null }))
const seriesLog = vi.hoisted(() => ({ calls: [] }))
const world = vi.hoisted(() => ({ sym: 'Q0', idbEntry: null, packDate: '', prices: {}, subs: new Set(), netBars: null, copy: null, reads: 0 }))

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
  getTodayBar: () => null,
  todayPackUsable: () => !!world.packDate,
  todayPackDate: () => world.packDate,
  touchTodayPack: () => Promise.resolve(null),
  ensureTodayPack: () => Promise.resolve(null),
  todayPackAgeMs: () => (world.packDate ? 1000 : Infinity),
}))
vi.mock('../utils/barsIDB', async (importOriginal) => ({ ...(await importOriginal()), idbGet: async () => null, idbPut: async () => {} }))
// the device: the daily copy of the ticker, in hand (its recently-read cache)
vi.mock('../data/deviceStore/source', async (importOriginal) => {
  const hit = (sym, tf) => (world.copy && sym === world.sym && tf === 'D' ? world.copy : null)
  return { ...(await importOriginal()), deviceSource: () => ({ peek: (s, tf) => { world.reads++; return hit(s, tf) }, read: async (s, tf) => hit(s, tf), packsHere: () => true }) }
})

const NOW = '2026-09-22T18:00:00Z'
const TODAY = '2026-09-22'
const SERVER_MS = 1500
const clock = pinWallClock(NOW)
const at = (iso) => Date.parse(iso) / 1000
/** `n` weekdays ending at `last`. */
function dates(last, n = 700) {
  const out = []
  const d = new Date(`${last}T12:00:00Z`)
  while (out.length < n) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1) }
  return out
}
const BAR = { o: 10.05, h: 10.2, l: 9.9, c: 10, v: 4000 }
const REAL = { o: 10.3, h: 10.5, l: 10.25, c: 10.4, v: 700 }
/** The device's copy, complete through a minute ago (deviceStore/source `_hit`'s shape). */
const deviceCopy = (last = '2026-09-21', dayOk = null) => {
  const rows = dates(last).map((t) => ({ t: at(`${t}T00:00:00Z`), ...BAR }))
  const through = at(NOW) - 60
  return { rows, n: rows.length, through, savedAt: through * 1000, formingT: null, lastT: rows.at(-1).t, wholeFrom: rows[0].t, noDayRow: TODAY, dayOk, of: {} }
}
const markedRow = () => ({
  price: 10, change_pct: 0, change: 0, volume: 4000, day_open: 10.05, day_high: 10.2, day_low: 9.9, prev_close: 10, day_close: 10,
  ext_price: null, ext_session: null, observed_at: null, session_close_at: at('2026-09-21T20:00:00Z'), market_closed: true, fetched_at_ms: at(NOW) * 1000,
})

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

describe('the daily chart of a quiet ticker, from the device', () => {
  let StockChart, setMode
  let n = 0
  beforeAll(async () => {
    const mod = await loadWithBarStore(true, async () => ({ default: (await import('./StockChart')).default, sw: await import('./chart/pressSwitch') }))
    expect(mod.__barStore).toBe(true)
    StockChart = mod.default
    setMode = mod.sw.__setPressQuietDailyForTests
  })
  beforeEach(() => {
    cleanup()
    clock.retarget(NOW)
    spy.setVisibleLogicalRange = vi.fn(); spy.last = null; seriesLog.calls = []; caught.error = null
    Object.assign(world, { packDate: TODAY, prices: {}, netBars: null, copy: null, reads: 0 })
    try { localStorage.clear() } catch { /* jsdom has it */ }
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      if (u.includes('/api/bars-history/')) return { ok: true, status: 200, json: async () => ({ ticker: world.sym, sealed: true, bars: [] }) }
      if (u.includes('/api/bars/')) {
        await new Promise((r) => setTimeout(r, SERVER_MS))
        return { ok: true, status: 200, json: async () => ({ ticker: world.sym, bars: world.netBars || [] }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setMode(null); expect(caught.error, caught.error?.message).toBeNull() })

  /** The member presses the ticker; `atMs` is when it was first drawn, or null within `within` ms. */
  async function press({ mode, answer, within = 700, copy = deviceCopy() }) {
    setMode(mode)
    world.sym = `QD${++n}`
    world.copy = copy
    world.netBars = answer
    const before = dates('2026-09-21', 60).map((t) => ({ t, o: 50, h: 51, l: 49, c: 50, v: 1e6 }))
    const show = (sym, props) => <Boundary><StockChart sym={sym} tf="D" {...PROPS} {...props} /></Boundary>
    const ui = render(show('AA', { barsOverride: before }))
    await waitFor(() => expect(spy.setVisibleLogicalRange).toHaveBeenCalled(), { timeout: 5000 })
    await wait(40)
    seriesLog.calls = []
    const t0 = performance.now()
    ui.rerender(show(world.sym))
    let first = null
    while (!first && performance.now() - t0 < within) { await wait(20); const d = drawn(); if (d?.length) first = d }
    expect(world.reads, 'NON-VACUITY: the device was asked').toBeGreaterThan(0)
    return first
  }
  const SAME = () => dates('2026-09-21').map((t) => ({ t, ...BAR }))
  const answered = async () => { await wait(SERVER_MS + 500) }

  it('C1 drawn before the server answers, with no candle of today; the answer changes nothing', async () => {
    const first = await press({ mode: 'two', answer: SAME() })
    expect(first, 'not drawn from the device').toBeTruthy()
    expect(candlesFrom(TODAY, first)).toEqual([])
    expect(candlesFrom('2026-09-21', first).map(ohlc)).toEqual([{ open: 10.05, high: 10.2, low: 9.9, close: 10 }])
    const shown = candlesFrom('0', first).length
    await answered()
    expect(candlesFrom(TODAY)).toEqual([])
    expect(candlesFrom('0').length).toBeGreaterThanOrEqual(shown)
    expect(candlesFrom('2026-09-18').map((c) => [c.time, ohlc(c)])).toEqual(candlesFrom('2026-09-18', first).map((c) => [c.time, ohlc(c)]))
  }, 30000)

  it('C2 CONTROL off: nothing before the answer', async () => {
    expect(await press({ mode: 'off', answer: SAME() })).toBe(null)
    await answered()
    expect(candlesFrom('2026-09-21')).toHaveLength(1)
  }, 30000)

  it('C3 the word was false: today comes with the answer, once', async () => {
    const first = await press({ mode: 'two', answer: [...SAME(), { t: TODAY, ...REAL }] })
    expect(candlesFrom('2026-09-21', first)).toHaveLength(1)
    await answered()
    expect(candlesFrom('2026-09-21').map((c) => [c.time, ohlc(c)])).toEqual([
      ['2026-09-21', { open: 10.05, high: 10.2, low: 9.9, close: 10 }], [TODAY, { open: 10.3, high: 10.5, low: 10.25, close: 10.4 }]])
  }, 30000)

  it('C4 the proof grows old while the answer is out: the chart keeps what it shows', async () => {
    const first = await press({ mode: 'two', answer: SAME() })
    expect(first).toBeTruthy()
    const id = seriesLog.calls.find((c) => c.op === 'setData' && Array.isArray(c.data) && c.data.some((x) => x?.open !== undefined)).id
    const from = seriesLog.calls.length
    clock.retarget('2026-09-22T18:04:00Z')
    world.packDate = ''
    await act(async () => { world.prices = { [world.sym]: markedRow() }; for (const cb of [...world.subs]) cb() })
    await wait(300)
    expect(candlesFrom('2026-09-21').length, 'the chart was blanked').toBe(1)
    const cleared = seriesLog.calls.slice(from).filter((c) => c.id === id && c.op === 'setData' && Array.isArray(c.data) && !c.data.some((x) => x?.open !== undefined))
    expect(cleared, 'the candles were taken away').toEqual([])
  }, 30000)

  it('C5 a marked price row alone is no second witness', async () => {
    world.packDate = ''
    world.prices = {}
    setMode('two')
    const p = press({ mode: 'two', answer: SAME() })
    world.prices = { [world.sym]: markedRow() }
    expect(await p).toBe(null)
    await answered()
    expect(candlesFrom('2026-09-21')).toHaveLength(1)
  }, 30000)

  it('C7 a copy that ends days earlier: shown when the build named it whole, and the answer moves nothing', async () => {
    const old = () => dates('2026-09-15').map((t) => ({ t, ...BAR }))
    expect(await press({ mode: 'two', answer: old(), copy: deviceCopy('2026-09-15') }), 'CONTROL: not named').toBe(null)
    await answered()
    const byAnswer = drawn()
    expect(candlesFrom('2026-09-15', byAnswer)).toHaveLength(1)
    const first = await press({ mode: 'two', answer: old(), copy: deviceCopy('2026-09-15', '2026-09-21') })
    expect(first, 'not drawn from the device').toBeTruthy()
    await wait(100)
    const [shown, frame] = [drawn(), spy.last]
    expect(candlesFrom('2026-09-15', shown).map((c) => c.time)).toEqual(['2026-09-15'])
    await answered()
    const tail = (l) => l.filter((x) => x.time >= '2026-08-01').map((c) => [c.time, c.open === undefined ? null : ohlc(c)])
    expect(tail(drawn()), 'the answer changed the picture').toEqual(tail(shown))
    expect(tail(shown), 'another picture than the server path draws').toEqual(tail(byAnswer))
    expect(spy.last.to - spy.last.from).toBeCloseTo(frame.to - frame.from, 5)
  }, 30000)

  it('C6 it trades before the answer: today comes from the price row', async () => {
    await press({ mode: 'two', answer: [...SAME(), { t: TODAY, ...REAL }] })
    const row = { ...markedRow(), market_closed: undefined, session_close_at: null, price: 10.4, day_open: 10.3, day_high: 10.5, day_low: 10.25, day_close: 10.4, volume: 700 }
    await act(async () => { world.prices = { [world.sym]: row }; for (const cb of [...world.subs]) cb() })
    await wait(200)
    for (const c of candlesFrom(TODAY)) expect(ohlc(c)).toEqual({ open: 10.3, high: 10.5, low: 10.25, close: 10.4 })
    await answered()
    expect(candlesFrom(TODAY).map(ohlc)).toEqual([{ open: 10.3, high: 10.5, low: 10.25, close: 10.4 }])
  }, 30000)
})
afterAll(() => clock.restore())
