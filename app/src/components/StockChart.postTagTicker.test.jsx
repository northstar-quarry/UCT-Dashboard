// THE ORANGE PRE/POST TAG OF AN INTRADAY EXTENDED CHART STANDS AT ITS OWN TICKER'S PRICE (2027-01-01, seen on the live grid with the
// market closed: after a press the tag was gone from the picture, because its line still stood at the previous ticker's price).
// The line follows the live candle; with no live candle (the market closed, a name that has not traded) nobody moved it.
// The real chart, library, store and facade; the server is one made-up market (data/barStore/testing/quietMarket).
import React from 'react'
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { et, steady, answerOf } from '../data/barStore/testing/quietMarket'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
const Q = vi.hoisted(() => ({ of: {} }))   // the live quotes
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useQuietRealtimePrices', () => ({
  default: (names) => ({ prices: Object.fromEntries(names.filter((n) => Q.of[n]).map((n) => [n, Q.of[n]])), isStreaming: false, staleSymbols: new Set() }),
}))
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
const ABOVE = { AAA: 0, QQ: 100, MM: 25, ZZ: 50, KK: 75 }
const MARKET = Object.fromEntries(Object.entries(ABOVE).map(([n, d]) => [n, TRADES.map(([t, p]) => [t, p + d])]))
const nameAt = (px) => Object.keys(ABOVE).find((n) => Math.abs(px - 10 - ABOVE[n]) < 5)
const own = (n) => (ABOVE[n] * 100 + 1021) / 100   // its last extended price
const EXT = '#f5a623'
const quote = (px) => ({ price: px - 1, ext_session: 'post', ext_price: px })
const CLOSED = [20, 30]
const TRADING = [17, 5]   // post-market: the hour that began at 17:00 is forming

/** `swap`: the chart that gets the ticker is a hidden one, as on the board and in a grid's cell. `live`: the names with a live candle, and its close.
 *  `late`: a name whose ticker is on the chart before its candles are (ms). */
async function page(at, { swap = false, live = {}, late = {} } = {}) {
  localStorage.clear()
  clock.retarget(iso(et(FRI, ...at, 30)))
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  Q.of = Object.fromEntries(Object.keys(ABOVE).map((n) => [n, quote(own(n))]))
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=60\b/.exec(u)
    if (!m || !MARKET[m[1]]) return json({})
    if (late[m[1]]) await new Promise((res) => setTimeout(res, late[m[1]]))
    const now = Math.floor(Date.now() / 1000), c = live[m[1]], t = et(FRI, at[0])
    return json(answerOf(m[1], MARKET[m[1]], /session=eth/.test(u) ? '60e' : '60', now, c ? { over: { developing: { t, o: c, h: c, l: c, c, v: 100, rev: now * 1000 } } } : {}))
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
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
    return { sym: nameAt(last.close), tag: candles.priceLines().filter((l) => l.options().color === EXT).map((l) => l.options().price) }
  }
  const Bare = ({ want, n }) => <Chart sym={want} n={n} />   // (no wait for the candles)
  const Board = swap ? Swapping : Object.keys(late).length ? Bare : Pane
  let want = 'AAA', n = 0
  const h = render(<Board want={want} n={n} />)
  const shows = async (sym, tag) => {
    await vi.waitFor(async () => { await wait(20); expect(seen()?.sym).toBe(sym) }, { timeout: 20_000, interval: 20 })
    await vi.waitFor(async () => { await wait(20); expect(seen()).toEqual({ sym, tag: [tag] }) }, { timeout: 2000, interval: 20 })
    await wait(300)
    expect(seen(), 'and it stays there').toEqual({ sym, tag: [tag] })
  }
  /** The page expects `sym` next: a chart behind the shown one draws it. */
  const behind = async (sym) => {
    await act(async () => { M.neighbors.publishScanNeighbors(want, [sym], []) })
    const at = () => [0, 1, 2].find((i) => i !== buffer.v.front && buffer.v.syms[i] === sym && seen(i)?.sym === sym)
    await vi.waitFor(async () => { await wait(20); expect(at(), `${sym} behind the shown chart`).not.toBe(undefined) }, { timeout: 20_000, interval: 20 })
    await wait(100)
    return { ...seen(at()), chart: buffer.at[at()] }
  }
  return { seen, shows, behind, press: (sym) => act(async () => { want = sym; h.rerender(<Board want={want} n={n} />) }), again: () => act(async () => { h.rerender(<Board want={want} n={++n} />) }) }
}

describe('PT the orange tag after a ticker change, 1h with extended hours', () => {
  it('PT1 the market closed: each ticker at its own last extended price', async () => {
    const w = await page(CLOSED)
    await w.shows('AAA', 10.21)
    for (const sym of ['QQ', 'AAA', 'QQ']) { await w.press(sym); await w.shows(sym, own(sym)) }
  }, 120_000)

  it('PT1b the same on the charts behind the shown one, before and after they are shown', async () => {
    const w = await page(CLOSED, { swap: true })
    await w.shows('AAA', 10.21)
    const used = []
    for (const sym of ['QQ', 'MM', 'ZZ', 'KK', 'AAA', 'QQ']) {
      const { chart, ...b } = await w.behind(sym)
      used.push(chart)
      expect(b, 'behind').toEqual({ sym, tag: [own(sym)] })
      await w.press(sym)
      await w.shows(sym, own(sym))
    }
    expect(used.length - new Set(used).size, 'NON-VACUITY: charts that had shown another ticker were used again').toBeGreaterThan(1)
  }, 120_000)

  it('PT2 in post-market the tag stands at the live candle of its own ticker', async () => {
    const w = await page(TRADING, { live: { AAA: 10.5, QQ: 110.5 } })
    await w.shows('AAA', 10.5)
    for (const [sym, tag] of [['QQ', 110.5], ['AAA', 10.5]]) { await w.press(sym); await w.shows(sym, tag) }
  }, 120_000)

  it('PT3 a name that has no live candle yet, after one that has', async () => {
    const w = await page(TRADING, { live: { AAA: 10.5 } })
    await w.shows('AAA', 10.5)
    await w.press('QQ')
    await w.shows('QQ', own('QQ'))
    await w.press('AAA')
    await w.shows('AAA', 10.5)
  }, 120_000)

  it('PT4 no live candle, the same ticker: a new extended price moves the tag', async () => {
    const w = await page(CLOSED)
    await w.shows('AAA', 10.21)
    Q.of = { ...Q.of, AAA: quote(10.33) }
    await w.again()
    await w.shows('AAA', 10.33)
  }, 120_000)

  it('PT5 with a live candle a new extended price does not take the tag off it, not even until the next frame', async () => {
    const w = await page(TRADING, { live: { AAA: 10.5 } })
    await w.shows('AAA', 10.5)
    Q.of = { ...Q.of, AAA: quote(10.33) }
    await w.again()
    expect(w.seen()).toEqual({ sym: 'AAA', tag: [10.5] })
    await w.shows('AAA', 10.5)
  }, 120_000)

  it('PT6 the ticker changes before its candles are there: the live candle still on the chart is not its own', async () => {
    const w = await page(TRADING, { live: { AAA: 10.5 }, late: { QQ: 500 } })
    await w.shows('AAA', 10.5)
    await w.press('QQ')
    expect(w.seen()?.sym, 'NON-VACUITY: its candles are not there yet').not.toBe('QQ')
    await w.shows('QQ', own('QQ'))
  }, 120_000)
})
