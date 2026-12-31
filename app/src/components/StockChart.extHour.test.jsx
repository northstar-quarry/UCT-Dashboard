// THE EXTENDED 1h CHART, READ THREE HOURS EARLIER THE SAME DAY AND PRESSED AGAIN (2026-12-30): the picture the member gets in the
// press holds every hour that closed since. The real chart behind the real switch, store and facade; the server is one made-up
// market (data/barStore/testing/quietMarket), and it keeps the second answer until the first picture has been looked at.
import React from 'react'
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { et, steady, answerOf } from '../data/barStore/testing/quietMarket'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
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
const clock = pinWallClock(iso(et(FRI, 5, 5, 30)))
// (a page's age clock runs on with the wall: both are moved, as three hours of an open page move them)
const perfNow = performance.now.bind(performance)
let ahead = 0
performance.now = () => perfNow() + ahead
afterAll(() => { performance.now = perfNow; clock.restore() })
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

// sixty sessions of trades every ten minutes, 04:00 to 19:50, at each name's own price (AAA about 10, QQ about 110)
const DAYS = []
for (let ms = Date.UTC(2026, 10, 20); DAYS.length < 60; ms -= 86_400_000) { const d = new Date(ms); if (d.getUTCDay() % 6) DAYS.unshift(d.toISOString().slice(0, 10)) }
const TRADES = DAYS.flatMap((d) => steady(et(d, 4, 0), et(d, 19, 50), 10))
const MARKET = { AAA: TRADES, QQ: TRADES.map(([t, p]) => [t, p + 100]) }

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function page(read, { swap = false, tf = '60', value = null } = {}) {
  localStorage.clear()
  if (value) localStorage.setItem('uct.press.extHour', value)
  clock.retarget(iso(et(FRI, ...read, 30)))
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  const server = { asked: [], gate: null }
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    const m = /\/api\/bars\/([A-Z]+)\?tf=(\d+)\b/.exec(u)
    if (!m || m[2] !== tf || !MARKET[m[1]]) return json({})
    server.asked.push(m[1])
    if (m[1] === 'QQ' && server.gate) await server.gate
    return json(answerOf(m[1], MARKET[m[1]], tf === '60' && /session=eth/.test(u) ? '60e' : tf, Math.floor(Date.now() / 1000)))
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    useSymbolHandoff: (await import('../hooks/useSymbolHandoff')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    fromChartTime: (await import('./chart/barTime')).fromChartTime,
    useDoubleBuffer: (await import('./chart/useDoubleBuffer')).useDoubleBuffer,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    neighbors: await import('./chart/neighborFrames'),
    noteMemberView: (await import('./chart/paintLog')).noteMemberView,
  }))
  installRecordingCanvas()
  function Pane({ want }) {
    const sym = M.useSymbolHandoff(want, tf, { showExtended: true })
    return <M.StockChart sym={sym} tf={tf} backgroundWarm={false} forceExtendedHours />
  }
  // (the board's pane: up to two charts behind the shown one, each on a ticker the page expects next)
  const member = {}, scope = {}, settings = { look: 1 }, buffer = { v: null, at: [] }
  const meta = { frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 1000 }
  const panes = [0, 1, 2].map(() => ({ focus: () => {}, viewDo: () => {}, getDateMeta: () => meta }))
  function Layer({ i, sym }) {
    const from = React.useRef(null)
    if (from.current === null) from.current = S.charts.length
    React.useEffect(() => { buffer.at[i] = from.current })
    return <M.StockChart sym={sym} tf={tf} backgroundWarm={false} forceExtendedHours />
  }
  function Swapping({ want }) {
    const sym = M.useSymbolHandoff(want, tf, { showExtended: true, member })
    const v = M.useDoubleBuffer({ eligible: true, sym, tf, settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
    React.useLayoutEffect(() => { buffer.v = v })
    return <>{v.syms.map((x, i) => (x == null ? null : (
      <M.vis.BoardVisibilityContext.Provider key={i} value={v.handles[i]}><M.LayerPaintContext.Provider value={v.reporters[i]}><Layer i={i} sym={x} /></M.LayerPaintContext.Provider></M.vis.BoardVisibilityContext.Provider>
    )))}</>
  }
  if (swap) M.noteMemberView(member, 80, { tf })
  /** What is drawn on layer `i` (the shown one): { sym, newest } (unix s of its newest candle), or null. */
  const drawn = (i = buffer.v?.front) => {
    const ch = S.charts[swap ? buffer.at[i] : S.charts.length - 1]
    const rows = ch ? [...S.live.values()].find((x) => x.chart === ch && x.kind === 'candle')?.s.data() ?? [] : []
    const last = rows[rows.length - 1]
    return last ? { sym: last.close > 60 ? 'QQ' : 'AAA', newest: M.fromChartTime(last.time) } : null
  }
  const until = async (pred, what) => {
    const t0 = perfNow()
    while (!pred()) {
      if (perfNow() - t0 > 20_000) throw new Error(`never: ${what} (${JSON.stringify(drawn())})`)
      await wait(20)
    }
  }
  const Board = swap ? Swapping : Pane
  const h = render(<Board want="AAA" />)
  return { drawn, until, server, buffer, expectNext: (sym) => act(() => { M.neighbors.publishScanNeighbors('AAA', [sym], []) }), press: (sym) => act(async () => { h.rerender(<Board want={sym} />) }) }
}

describe('EH2 the extended 1h chart of a name seen three hours earlier', () => {
  it.each([
    ['before the open', [5, 5], [8, 5]],
    ['in regular hours', [10, 5], [13, 5]],
    ['after the close', [16, 5], [19, 5]],
  ])('%s: its first picture holds the hour that closed last', async (_, read, pressed) => {
    const w = await page(read)
    await w.until(() => w.drawn()?.sym === 'AAA', 'AAA is drawn')
    await w.press('QQ')
    await w.until(() => w.drawn()?.sym === 'QQ', 'QQ is drawn')
    expect(w.drawn().newest, 'NON-VACUITY: its newest closed hour then').toBe(et(FRI, read[0] - 1))
    await w.press('AAA')
    await w.until(() => w.drawn()?.sym === 'AAA', 'AAA is drawn again')
    const hours = 3 * 3600 * 1000
    ahead += hours
    clock.retarget(iso(et(FRI, ...pressed, 30)))
    let open
    w.server.gate = new Promise((resolve) => { open = resolve })
    await w.press('QQ')
    await wait(60)
    const first = w.drawn()
    open()
    await w.until(() => w.drawn()?.sym === 'QQ' && w.drawn().newest >= et(FRI, pressed[0] - 1), 'the answer is drawn')
    expect(first.sym === 'QQ' ? first.newest : 'waits', 'the first picture of QQ ends at').toBe('waits')
  }, 120_000)
})

describe('EH3 the same name, on the chart waiting behind the shown one', () => {
  it.each([
    ['60', 'before the open', [5, 5], [8, 5]],
    ['60', 'in regular hours', [10, 5], [13, 5]],
    ['60', 'after the close', [16, 5], [19, 5]],
    ['5', 'in regular hours', [10, 5], [13, 5], 'all'],
    ['5', 'after the close', [16, 5], [19, 5], 'all'],
  ])('%sm %s: not shown before the candles that closed since are in it', async (tf, _, read, pressed, value) => {
    const w = await page(read, { swap: true, tf, value })
    await w.until(() => w.drawn()?.sym === 'AAA', 'AAA is drawn')
    await w.press('QQ')
    await w.until(() => w.drawn()?.sym === 'QQ', 'QQ is drawn')
    await w.press('AAA')
    await w.until(() => w.drawn()?.sym === 'AAA', 'AAA is drawn again')
    const hours = 3 * 3600 * 1000
    ahead += hours
    clock.retarget(iso(et(FRI, ...pressed, 30)))
    let open
    w.server.gate = new Promise((resolve) => { open = resolve })
    await w.expectNext('QQ')
    const behind = () => [0, 1, 2].find((i) => i !== w.buffer.v.front && w.buffer.v.syms[i] === 'QQ' && w.drawn(i)?.sym === 'QQ')
    await w.until(() => behind() != null, 'the chart behind draws QQ')
    const waiting = w.drawn(behind())
    await w.press('QQ')
    await wait(60)
    const first = w.drawn()
    open()
    await w.until(() => w.drawn()?.sym === 'QQ' && w.drawn().newest >= et(FRI, pressed[0] - (tf === '60' ? 1 : 0)), 'the answer is drawn')
    expect(first.sym === 'QQ' ? first.newest : 'waits', `the first picture of QQ ends at (the chart behind held ${waiting.newest})`).toBe('waits')
  }, 120_000)
})
