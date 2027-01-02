// THE ORANGE PRE/POST TAG OF AN INTRADAY EXTENDED CHART STANDS AT ITS OWN TICKER'S PRICE (2027-01-01, seen on the live grid with the
// market closed: after a press the tag was gone from the picture, because its line still stood at the previous ticker's price).
// The line follows the live candle; with no live candle (the market closed, a name that has not traded) nobody moved it.
// It stands at the newest candle drawn of its own ticker, live or closed; at the quote's extended price only where that candle is a regular-hours one.
// The real chart, library, store and facade; the server is one made-up market (data/barStore/testing/quietMarket).
import React from 'react'
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { et, steady, answerOf } from '../data/barStore/testing/quietMarket'
import { isRthBar } from './chart/barTime'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
const Q = vi.hoisted(() => ({ of: {}, told: null, reads: 0, between: false }))   // the live quotes; who is told of a new one, the charts' reads of them
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useQuietRealtimePrices', () => ({
  default: (names, opts) => {
    Q.told = opts?.onTickRef; Q.reads++
    return { prices: Object.fromEntries(names.filter((n) => Q.of[n]).map((n) => [n, Q.of[n]])), isStreaming: false, staleSymbols: new Set() }
  },
}))
vi.mock('../lib/liveQuote', async (orig) => { const real = await orig(); return { ...real, readLiveQuote: (n) => (Q.between ? Q.of[n] ?? null : real.readLiveQuote(n)) } })
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const FRI = '2026-11-20'
const iso = (sec) => new Date(sec * 1000).toISOString()
const clock = pinWallClock(iso(et(FRI, 20, 30, 30)))
afterAll(() => clock.restore())
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

// sixty sessions of trades every ten minutes, 04:00 to 19:50, at each name's own price (AAA about 10, QQ about 110, ...)
const DAYS = []
for (let ms = Date.UTC(2026, 10, 20); DAYS.length < 60; ms -= 86_400_000) { const d = new Date(ms); if (d.getUTCDay() % 6) DAYS.unshift(d.toISOString().slice(0, 10)) }
const TRADES = DAYS.flatMap((d) => steady(et(d, 4, 0), et(d, 19, 50), 10))
const ABOVE = { AAA: 0, QQ: 100, MM: 25, ZZ: 50, KK: 75, RR: 125 }
const MARKET = Object.fromEntries(Object.entries(ABOVE).map(([n, d]) => [n, TRADES.filter(([t]) => n !== 'RR' || isRthBar(t)).map(([t, p]) => [t, p + d])]))   // (RR trades in regular hours only)
const nameAt = (px) => Object.keys(ABOVE).find((n) => Math.abs(px - 10 - ABOVE[n]) < 5)
const own = (n) => (ABOVE[n] * 100 + 1021) / 100   // its quote's extended price (never the close of its newest candle)
const live = (n) => (ABOVE[n] * 100 + 1053) / 100   // its live candle's close, where it has one
const EXT = '#f5a623'
const quote = (px, more = {}) => ({ price: px - 1, ext_session: 'post', ext_price: px, ...more })
const CLOSED = [20, 30]
const TRADING = [17, 5]   // post-market: the hour that began at 17:00 is forming

/** `swap`: the chart that gets the ticker is a hidden one, as on the board and in a grid's cell. `live`: the names with a live candle, and its close.
 *  `late`: a name whose ticker is on the chart before its candles are (ms). `quiet`: the names without a quote yet. */
async function page(at, { swap = false, live: trading = {}, late = {}, day = FRI, quiet = [] } = {}) {
  localStorage.clear()
  clock.retarget(iso(et(day, ...at, 30)))
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  Q.of = Object.fromEntries(Object.keys(ABOVE).filter((n) => !quiet.includes(n)).map((n) => [n, quote(own(n))]))
  Q.between = false
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=60\b/.exec(u)
    if (!m || !MARKET[m[1]]) return json({})
    if (late[m[1]]) await new Promise((res) => setTimeout(res, late[m[1]]))
    const now = Math.floor(Date.now() / 1000), c = trading[m[1]], t = et(day, at[0])
    return json(answerOf(m[1], MARKET[m[1]], /session=eth/.test(u) ? '60e' : '60', now, c ? { over: { developing: { t, o: c, h: c, l: c, c, v: 100, rev: now * 1000 } } } : {}))
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    index: await import('../data/barStore/index'), types: await import('../data/barStore/types'),
    useSymbolHandoff: (await import('../hooks/useSymbolHandoff')).default,
    useDoubleBuffer: (await import('./chart/useDoubleBuffer')).useDoubleBuffer,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    neighbors: await import('./chart/neighborFrames'),
    noteMemberView: (await import('./chart/paintLog')).noteMemberView,
  }))
  installRecordingCanvas()
  const Chart = ({ sym, n }) => <M.StockChart sym={sym} tf="60" backgroundWarm={false} forceExtendedHours sessionView="extended" noticeScope={`n${n}`} />
  function Pane({ want, n }) { return <Chart sym={M.useSymbolHandoff(want, '60', { showExtended: true })} n={n} /> }
  const member = {}, scope = {}, settings = { look: 1 }, buffer = { v: null, at: [] }
  const meta = { frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 1000 }
  const panes = [0, 1, 2].map(() => ({ focus: () => {}, viewDo: () => {}, getDateMeta: () => meta }))
  function Layer({ i, sym }) {
    const from = React.useRef(null)
    if (from.current === null) from.current = S.charts.length
    React.useEffect(() => { buffer.at[i] = from.current })
    return <Chart sym={sym} n={0} />
  }
  function Swapping({ want }) {
    const sym = M.useSymbolHandoff(want, '60', { showExtended: true, member })
    const v = M.useDoubleBuffer({ eligible: true, sym, tf: '60', settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
    React.useLayoutEffect(() => { buffer.v = v })
    return <>{v.syms.map((x, i) => (x == null ? null : (
      <M.vis.BoardVisibilityContext.Provider key={i} value={v.handles[i]}><M.LayerPaintContext.Provider value={v.reporters[i]}><Layer i={i} sym={x} /></M.LayerPaintContext.Provider></M.vis.BoardVisibilityContext.Provider>
    )))}</>
  }
  if (swap) M.noteMemberView(member, 80, { tf: '60' })
  /** A chart (the one on screen): the ticker its candles are of, and the price its orange line stands at. */
  const seen = (i = buffer.v?.front) => {
    const ch = S.charts[swap ? buffer.at[i] : S.charts.length - 1]
    const candles = ch && [...S.live.values()].find((x) => x.chart === ch && x.kind === 'candle')?.s
    const last = candles?.data().at(-1)
    if (!last) return null
    return { sym: nameAt(last.close), tag: candles.priceLines().filter((l) => l.options().color === EXT).map((l) => l.options().price), last: last.close }
  }
  const tagOf = (x = seen()) => x && { sym: x.sym, tag: x.tag }
  /** what the tag must stand at: a number, or the close of the newest candle drawn */
  const want1 = (sym, tag) => ({ sym, tag: [tag === undefined ? seen()?.last : tag] })
  const Bare = ({ want, n }) => <Chart sym={want} n={n} />   // (no wait for the candles)
  const Board = swap ? Swapping : Object.keys(late).length ? Bare : Pane
  let want = 'AAA', n = 0
  const h = render(<Board want={want} n={n} />)
  const shows = async (sym, tag) => {
    await vi.waitFor(async () => { await wait(20); expect(seen()?.sym).toBe(sym) }, { timeout: 20_000, interval: 20 })
    await vi.waitFor(async () => { await wait(20); expect(tagOf()).toEqual(want1(sym, tag)) }, { timeout: 2000, interval: 20 })
    await wait(300)
    expect(tagOf(), 'and it stays there').toEqual(want1(sym, tag))
    expect(seen().last, 'NON-VACUITY: the quote says another price').not.toBe(Q.of[sym].ext_price)
  }
  /** The page expects `sym` next: a chart behind the shown one draws it. */
  const behind = async (sym) => {
    await act(async () => { M.neighbors.publishScanNeighbors(want, [sym], []) })
    const at = () => [0, 1, 2].find((i) => i !== buffer.v.front && buffer.v.syms[i] === sym && seen(i)?.sym === sym)
    await vi.waitFor(async () => { await wait(20); expect(at(), `${sym} behind the shown chart`).not.toBe(undefined) }, { timeout: 20_000, interval: 20 })
    await wait(100)
    return { ...seen(at()), chart: buffer.at[at()] }
  }
  /** The slot of the live candle ends (the stream's final), and the clock stands at `then`: no live candle until the next trade. */
  const slotEnds = async (sym, then) => {
    const r = M.index.getBarStore().registry, keys = r.keys().filter((k) => k.includes(sym) && r.peek(k)?.developing)
    expect(keys.length, 'NON-VACUITY: a live candle').toBeGreaterThan(0)
    clock.retarget(iso(et(FRI, ...then)))
    await act(async () => { for (const key of keys) { const c = live(sym); r.dispatch(key, { type: M.types.ACTION.PUSH_FINAL, key, event: { sym, bar: { t: et(FRI, at[0]) * 1000, o: c, h: c, l: c, c, v: 120 }, rev: Date.now() } }) } })
    await wait(200)
    for (const key of keys) expect(r.peek(key).developing, 'NON-VACUITY: closed').toBe(null)
  }
  /** A trade: the live candle moves, and nothing else on the chart does. */
  const trade = async (sym, c) => {
    const r = M.index.getBarStore().registry, keys = r.keys().filter((k) => k.includes(sym) && r.peek(k)?.developing)
    expect(keys.length, 'NON-VACUITY: a live candle').toBeGreaterThan(0)
    await act(async () => { for (const key of keys) r.dispatch(key, { type: M.types.ACTION.PUSH_BAR, key, event: { sym, bar: { t: et(FRI, at[0]) * 1000, o: live(sym), h: Math.max(c, live(sym)), l: Math.min(c, live(sym)), c, v: 140 }, rev: Date.now() + 1000 } }) })
  }
  /** Every orange line in the library, whatever candles are there. */
  const lines = () => [...S.live.values()].filter((x) => x.kind === 'candle').flatMap((x) => x.s.priceLines()).filter((l) => l.options().color === EXT).map((l) => l.options().price)
  /** A quote that comes between two renders: the chart is told, and nothing renders. */
  const tells = async (sym, q) => {
    Q.of = { ...Q.of, [sym]: q }; Q.between = true
    const reads = Q.reads
    await act(async () => { Q.told.current() })
    expect(Q.reads, 'NON-VACUITY: no render').toBe(reads)
  }
  /** The prices on the axis of the chart on screen: the orange ones, and the candles' own. */
  const axis = () => {
    const s = [...S.live.values()].find((x) => x.chart === S.charts.at(-1) && x.kind === 'candle').s
    return { orange: s.priceLines().filter((l) => l.options().color === EXT).length, own: s.options().lastValueVisible }
  }
  const press = (sym) => act(async () => { want = sym; h.rerender(<Board want={want} n={n} />) })
  /** ...and what the chart holds at the end of the press's own task, before any frame */
  const pressAtOnce = (sym) => { want = sym; act(() => { h.rerender(<Board want={want} n={n} />) }); return tagOf() }
  return { seen, tagOf, lines, tells, axis, trade, shows, behind, slotEnds, press, pressAtOnce, again: () => act(async () => { h.rerender(<Board want={want} n={++n} />) }) }
}

const ALL = Object.fromEntries(['AAA', 'QQ', 'MM', 'ZZ', 'KK'].map((n) => [n, live(n)]))
describe('PT the orange tag after a ticker change, 1h with extended hours', () => {
  it('PT1 the market closed: each ticker at the close of its own newest candle', async () => {
    const w = await page(CLOSED)
    await w.shows('AAA')
    for (const sym of ['QQ', 'AAA', 'QQ']) { await w.press(sym); await w.shows(sym) }
  }, 120_000)

  it.each([['the market closed', CLOSED, {}], ['post-market, every ticker trading', TRADING, ALL]])('PT1b the same on the charts behind the shown one, before and after they are shown: %s', async (_, at, trading) => {
    const w = await page(at, { swap: true, live: trading })
    await w.shows('AAA', trading.AAA)
    const used = []
    for (const sym of ['QQ', 'MM', 'ZZ', 'KK', 'AAA', 'QQ']) {
      const { chart, last, ...b } = await w.behind(sym)
      used.push(chart)
      expect(b, 'behind').toEqual({ sym, tag: [trading[sym] ?? last] })
      expect(w.pressAtOnce(sym), 'at once').toEqual({ sym, tag: [trading[sym] ?? last] })
      await w.shows(sym, trading[sym])
    }
    expect(used.length - new Set(used).size, 'NON-VACUITY: charts that had shown another ticker were used again').toBeGreaterThan(1)
  }, 120_000)

  it('PT2 in post-market the tag stands at the live candle of its own ticker, from the press\'s own task on', async () => {
    const w = await page(TRADING, { live: ALL })
    await w.shows('AAA', live('AAA'))
    await w.press('QQ'); await w.shows('QQ', live('QQ'))
    for (const sym of ['AAA', 'QQ', 'AAA']) { expect(w.pressAtOnce(sym)).toEqual({ sym, tag: [live(sym)] }); await w.shows(sym, live(sym)) }
  }, 120_000)

  it('PT3 a name that has no live candle yet, after one that has', async () => {
    const w = await page(TRADING, { live: { AAA: live('AAA') } })
    await w.shows('AAA', live('AAA'))
    await w.press('QQ')
    await w.shows('QQ')
    await w.press('AAA')
    await w.shows('AAA', live('AAA'))
  }, 120_000)

  it('PT4 a name whose newest candle is a regular-hours one: the quote\'s extended price, and a new one moves the tag', async () => {
    const w = await page(CLOSED)
    await w.shows('AAA')
    await w.press('RR')
    await w.shows('RR', own('RR'))
    Q.of = { ...Q.of, RR: quote(own('RR') + 0.25) }
    await w.again()
    await w.shows('RR', own('RR') + 0.25)
  }, 120_000)

  it('PT5 with a live candle a new extended price does not take the tag off it, not even until the next frame', async () => {
    const w = await page(TRADING, { live: ALL })
    await w.shows('AAA', live('AAA'))
    Q.of = { ...Q.of, AAA: quote(10.33) }
    await w.again()
    expect(w.tagOf()).toEqual({ sym: 'AAA', tag: [live('AAA')] })
    await w.shows('AAA', live('AAA'))
  }, 120_000)

  it.each([['the next slot has no trade yet, and the quote is a moment behind', TRADING, [18, 0, 20], quote(10.48)],
    ['into the night, with an overnight quote', [19, 5], [20, 0, 40], quote(10.9, { overnight: true })]])('PT6 the slot of the live candle ends, the tag stays at that candle: %s', async (_, at, then, q) => {
    const w = await page(at, { live: ALL })
    await w.shows('AAA', live('AAA'))
    await w.slotEnds('AAA', then)
    Q.of = { ...Q.of, AAA: q }
    await w.again()
    await w.shows('AAA', live('AAA'))
  }, 120_000)

  it('PT7 the ticker changes before its candles are there: the live candle still on the chart is not its own', async () => {
    const w = await page(TRADING, { live: { AAA: live('AAA') }, late: { RR: 500 } })
    await w.shows('AAA', live('AAA'))
    await w.press('RR')
    expect(w.seen()?.sym, 'NON-VACUITY: its candles are not there yet').not.toBe('RR')
    expect(w.lines(), 'while it waits').toEqual([own('RR')])
    await w.shows('RR', own('RR'))
  }, 120_000)

  it('PT8 in pre-market, no candle yet today: the quote\'s price, not the close of last evening\'s candle', async () => {
    const w = await page([7, 5], { day: '2026-11-23' })
    await w.shows('AAA', own('AAA'))
    await w.press('QQ')
    await w.shows('QQ', own('QQ'))
  }, 120_000)

  it('PT9 the candle moves and nothing else on the chart does: the tag goes along', async () => {
    const w = await page(TRADING, { live: ALL })
    await w.shows('AAA', live('AAA'))
    await w.trade('AAA', 10.61)
    await w.shows('AAA', 10.61)
  }, 120_000)

  it('PT10 a quote that comes or goes between two renders: the orange price or the candles\' own, never both and never none', async () => {
    const w = await page(CLOSED, { quiet: ['QQ'] })
    await w.shows('AAA')
    expect(w.axis()).toEqual({ orange: 1, own: false })
    await w.press('QQ')
    await vi.waitFor(async () => { await wait(20); expect(w.seen()?.sym).toBe('QQ') }, { timeout: 20_000, interval: 20 })
    await wait(300)
    expect(w.axis(), 'no quote yet').toEqual({ orange: 0, own: true })
    await w.tells('QQ', quote(own('QQ')))
    expect(w.axis(), 'its quote came').toEqual({ orange: 1, own: false })
    await w.tells('QQ', { price: own('QQ') - 1, ext_session: null, ext_price: null })
    expect(w.axis(), 'the extended price went').toEqual({ orange: 0, own: true })
  }, 120_000)
})
