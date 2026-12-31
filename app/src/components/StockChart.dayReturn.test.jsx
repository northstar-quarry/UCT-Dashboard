// TODAY'S CANDLE WHEN A MEMBER COMES BACK TO A TICKER, on the real chart (2026-12-30, pressSwitch `dayReturn`): the page read its daily, weekly
// or monthly chart in the session, and it is pressed again later. The real chart behind the real switch, store and facade, plain and
// with charts waiting behind the shown one; the server is one made-up market (data/barStore/testing/dailyMarket), and it keeps the second answer until the
// first picture has been looked at.
//   DC1 after the close, on Saturday and on Monday before the open: the old candle is never the first picture; the day's own is. An index's day is
//       corrected half an hour after the close, and some evenings again in the third hour: one read before that is such an old candle too (a stock's: 5 minutes).
//       In the session an index's answer from before the open is one as well: it has no candle of today, and the page no price of an index to draw it with;
//       and so is one more than five minutes old: the server has a newer candle then
//   DC2 the same for a timeframe pressed on the shown name, also for a week or month built from the daily held, and for a key another chart keeps alive
//   DC3 in the session nothing waits, and the open candle holds the newer price the page already has, never an older one
//   DC4 off: the old candle first, as before, and no price of the page on it
//   DC5 a chart that shows the name keeps its candles while the close passes; no answer never means no chart
import React from 'react'
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { et } from '../data/barStore/testing/quietMarket'
import { LAST_DAY as FRI, dailyAnswer, candleAt, priceRowAt } from '../data/barStore/testing/dailyMarket'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], prices: {}, subs: new Set() }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', async () => {
  const { useSyncExternalStore } = await import('react')
  const sub = (cb) => { S.subs.add(cb); return () => S.subs.delete(cb) }
  return { default: () => ({ prices: useSyncExternalStore(sub, () => S.prices), status: 'idle' }) }
})
vi.mock('../hooks/livePriceStore', () => ({ getSnapshot: () => S.prices, subscribe: (cb) => { S.subs.add(cb); return () => S.subs.delete(cb) }, registerTickers: () => () => {}, leftOutAt: () => null }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const SAT = '2026-11-21', MON = '2026-11-23'
const iso = (sec) => new Date(sec * 1000).toISOString()
const clock = pinWallClock(iso(et(FRI, 9, 40)))
// (a page's age clock runs on with the wall: both are moved, as the hours of an open page move them)
const perfNow = performance.now.bind(performance)
let ahead = 0
performance.now = () => perfNow() + ahead
afterAll(() => { performance.now = perfNow; clock.restore() })
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function page(read, { swap = false, tf = 'D', off = false, beside = null, direct = false } = {}) {
  localStorage.clear()
  if (off) localStorage.setItem('uct.press.dayReturn', '0')
  clock.retarget(iso(et(...read, 30)))
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], prices: {} })
  const server = { asked: [], gate: null }
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url)
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    if (u.includes('/api/bars-history/')) return json({ ticker: /bars-history\/([A-Z]+)/.exec(u)?.[1], sealed: true, bars: [] })
    const m = /\/api\/bars\/([A-Z]+)\?tf=([DWM])\b/.exec(u)
    if (!m) return json({})
    server.asked.push(`${m[1]} ${m[2]}`)
    if (m[1] !== 'AAA' && server.gate) await server.gate
    return json(dailyAnswer(m[1], m[2], Math.floor(Date.now() / 1000)))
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
  let handed = null
  function Pane({ want, tf: at }) {
    const given = M.useSymbolHandoff(want, at, { showExtended: false }), sym = direct ? want : given   // (`direct`: no switch in front of the chart)
    React.useLayoutEffect(() => { handed = sym })
    // (`beside`: a second chart of the same name that stays on its timeframe; it is drawn first, so the pressed one is the last made)
    return <>{beside && <M.StockChart sym={sym} tf={beside} backgroundWarm={false} />}<M.StockChart sym={sym} tf={at} backgroundWarm={false} /></>
  }
  // (the board's pane: up to two charts behind the shown one, each on a ticker the page expects next)
  const member = {}, scope = {}, settings = { look: 1 }, buffer = { v: null, at: [] }
  const meta = { frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000, rows: 1000 }
  const panes = [0, 1, 2].map(() => ({ focus: () => {}, viewDo: () => {}, getDateMeta: () => meta }))
  function Layer({ i, sym }) {
    const from = React.useRef(null)
    if (from.current === null) from.current = S.charts.length
    React.useEffect(() => { buffer.at[i] = from.current })
    return <M.StockChart sym={sym} tf={tf} backgroundWarm={false} />
  }
  function Swapping({ want }) {
    const sym = M.useSymbolHandoff(want, tf, { showExtended: false, member })
    const v = M.useDoubleBuffer({ eligible: true, sym, tf, settings, cutoff: null, scope, member, parentVis: null, panes: () => panes, layerEls: () => [] })
    React.useLayoutEffect(() => { buffer.v = v })
    return <>{v.syms.map((x, i) => (x == null ? null : (
      <M.vis.BoardVisibilityContext.Provider key={i} value={v.handles[i]}><M.LayerPaintContext.Provider value={v.reporters[i]}><Layer i={i} sym={x} /></M.LayerPaintContext.Provider></M.vis.BoardVisibilityContext.Provider>
    )))}</>
  }
  if (swap) M.noteMemberView(member, 80, { tf })
  /** What layer `i` (the shown one) draws: { sym, n, b } (how many candles, and the newest one), or null. */
  const drawn = (i = buffer.v?.front) => {
    const ch = S.charts[swap ? buffer.at[i] : S.charts.length - 1]
    const rows = (ch ? [...S.live.values()].find((x) => x.chart === ch && x.kind === 'candle')?.s.data() ?? [] : []).filter((x) => x.open !== undefined)
    const x = rows[rows.length - 1]
    return x ? { sym: x.close > 60 ? 'QQ' : 'AAA', n: rows.length, b: { o: x.open, h: x.high, l: x.low, c: x.close } } : null
  }
  const until = async (pred, what) => {
    const t0 = perfNow()
    while (!pred()) {
      if (perfNow() - t0 > 20_000) throw new Error(`never: ${what} (${JSON.stringify(drawn())})`)
      await wait(20)
    }
  }
  const Board = swap ? Swapping : Pane
  const h = render(<Board want="AAA" tf={tf} />)
  const w = {
    drawn, until, server,
    handed: () => handed,   // (the name the switch has given the chart)
    expectNext: (sym) => act(() => { M.neighbors.publishScanNeighbors('AAA', [sym], []) }),
    behind: (sym) => [0, 1, 2].find((i) => i !== buffer.v.front && buffer.v.syms[i] === sym && drawn(i)?.sym === 'QQ'),
    press: (sym, to = tf) => act(async () => { h.rerender(<Board want={sym} tf={to} />) }),
    /** The hours pass on an open page; from here the server keeps what it is asked until `w.open()`. */
    later(at) {
      ahead += (et(...at, 30) - et(...read, 30)) * 1000
      clock.retarget(iso(et(...at, 30)))
      server.gate = new Promise((resolve) => { w.open = resolve })
    },
    price: (sym, at) => act(async () => { S.prices = { [sym]: priceRowAt(sym, et(...at, 30)) }; for (const cb of [...S.subs]) cb() }),
  }
  // AAA, then the name, then AAA again
  const first = async (sym) => {
    await until(() => drawn()?.sym === 'AAA', 'AAA is drawn')
    await w.press(sym)
    await until(() => drawn()?.sym === 'QQ', `${sym} is drawn`)
    const seen = drawn()
    await wait(200)
    return seen
  }
  return Object.assign(w, { first, async back(sym) { const seen = await first(sym); await w.press('AAA'); await until(() => drawn()?.sym === 'AAA', 'AAA is drawn again'); return seen } })
}
const near = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, +v.toFixed(6)]))
const day = (sym, tf, at) => near(candleAt(sym, tf, et(...at, 30)))
const LATER = [['after the close', [FRI, 17, 5]], ['on Saturday', [SAT, 10, 0]], ['on Monday before the open', [MON, 8, 0]], ['on Monday in its session', [MON, 11, 0]]]
const READ = [FRI, 15, 40]

describe('DC1 a name read at 15:40 and pressed later is first drawn with the day\'s own candle', () => {
  const cases = []
  for (const tf of ['D', 'W', 'M']) for (const [when, at] of tf === 'D' ? LATER : LATER.slice(0, 1)) for (const sym of ['QQ', 'SPX']) for (const swap of [false, true]) cases.push([tf, sym, when, swap ? 'a chart behind the shown one' : 'one chart', at, swap])
  for (const tf of ['D', 'W']) for (const swap of [false, true]) cases.push([tf, 'SPX', 'after the close, read at 16:20', swap ? 'a chart behind the shown one' : 'one chart', [FRI, 17, 5], swap, [FRI, 16, 20]])
  for (const [tf, swap] of [['D', false], ['D', true], ['W', false]]) cases.push([tf, 'SPX', 'on Saturday, read on Friday at 17:00', swap ? 'a chart behind the shown one' : 'one chart', [SAT, 10, 0], swap, [FRI, 17, 0]])
  for (const [tf, swap] of [['D', false], ['D', true], ['W', false], ['M', false]]) cases.push([tf, 'SPX', 'on Monday in its session, read before its open', swap ? 'a chart behind the shown one' : 'one chart', [MON, 11, 0], swap, [MON, 8, 0]])
  for (const [tf, swap] of [['D', false], ['D', true], ['W', false], ['M', false]]) cases.push([tf, 'SPX', 'on Monday at 14:00, read at 9:50', swap ? 'a chart behind the shown one' : 'one chart', [MON, 14, 0], swap, [MON, 9, 50]])
  it.each(cases)('%s %s %s, %s', async (tf, sym, when, _, at, swap, read = READ) => {
    const w = await page(read, { swap, tf })
    const seen = await w.back(sym)
    expect(near(seen.b), 'NON-VACUITY: it was drawn with the candle of its read').toEqual(day(sym, tf, read))
    w.later(at)
    if (sym === 'QQ') await w.price(sym, at)   // (its row carries an after-hours price: never in the candle)
    if (swap) {
      await w.expectNext(sym)
      for (let i = 0; i < 40 && w.behind(sym) == null; i++) await wait(20)
    }
    await w.press(sym)
    await wait(60)
    const first = w.drawn()
    w.open()
    await w.until(() => w.drawn()?.sym === 'QQ', 'the name is drawn')
    const shown = w.drawn()
    expect(first.sym === 'QQ' ? near(first.b) : 'waits', 'before the answer').toBe('waits')
    expect(near(shown.b), 'the first picture').toEqual(day(sym, tf, at))
    expect(day(sym, tf, at), 'NON-VACUITY: another candle than the read one').not.toEqual(day(sym, tf, read))
  }, 120_000)
  it.each([
    ['in those 45 minutes', READ, [FRI, 16, 20]],
    ['in its session, when its answer is more than five minutes old', [MON, 9, 50], [MON, 14, 0]],
  ])('an index the page expects next is asked ahead %s: the press draws the candle of that minute at once', async (_, read, at) => {
    const w = await page(read, { swap: true })
    await w.back('SPX')
    w.later(at)
    w.open()
    await w.expectNext('SPX')
    const then = JSON.stringify(day('SPX', 'D', at)), says = (i) => { const x = w.drawn(i); return x && JSON.stringify(near(x.b)) }
    await w.until(() => w.behind('SPX') != null && says(w.behind('SPX')) === then, 'the chart behind draws it')
    await wait(300)
    w.server.gate = new Promise(() => {})   // (from here the server says nothing more)
    await w.press('SPX')
    await wait(60)
    expect([w.drawn().sym, says()]).toEqual(['QQ', then])
  }, 120_000)
  it('an index read at 13:57 waits for nothing at 14:00; what the chart asks by itself as it is shown, as every chart does, corrects its candle', async () => {
    const w = await page([MON, 13, 57])
    await w.back('SPX')
    w.later([MON, 14, 0])
    await w.press('SPX')
    await wait(60)
    expect(near(w.drawn().b), 'before any answer').toEqual(day('SPX', 'D', [MON, 13, 57]))
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('SPX', 'D', [MON, 14, 0])), 'the answer is drawn over it')
  }, 120_000)
  it('a stock read at 16:20 waits for nothing at 17:05', async () => {
    const w = await page([FRI, 16, 20])
    await w.back('QQ')
    w.later([FRI, 17, 5])
    await w.press('QQ')
    await wait(60)
    expect(near(w.drawn().b), 'before any answer').toEqual(day('QQ', 'D', [FRI, 17, 5]))
  }, 120_000)
})

describe('DC2 a timeframe pressed on the shown name', () => {
  it.each([['D', 'QQ'], ['W', 'QQ'], ['M', 'QQ'], ['D', 'SPX'], ['W', 'SPX']])('%s of %s, read at 15:40: the timeframe on screen stays until the day\'s own candle is there', async (tf, sym) => {
    const other = tf === 'M' ? 'W' : 'M'
    const w = await page(READ, { tf })
    const seen = await w.first(sym)
    expect(near(seen.b), 'NON-VACUITY').toEqual(day(sym, tf, READ))
    await w.press(sym, other)
    await w.until(() => w.drawn()?.n !== seen.n, 'the other timeframe is drawn')
    const on = w.drawn()
    w.later([FRI, 17, 5])
    await w.press(sym, tf)
    await wait(60)
    expect(w.drawn().n, 'before the answer the other timeframe is on screen').toBe(on.n)
    w.open()
    await w.until(() => w.drawn()?.n === seen.n, 'the timeframe is drawn')
    expect(near(w.drawn().b), 'its first picture').toEqual(day(sym, tf, [FRI, 17, 5]))
  }, 120_000)
})

describe('DC2b a week the page never read, while it holds the daily read at 15:40', () => {
  it('is not built from that daily: the timeframe on screen stays until the week\'s own answer', async () => {
    const w = await page(READ)
    await w.first('QQ')
    await w.press('QQ', 'M')
    await wait(400)
    const on = w.drawn()
    w.later([FRI, 17, 5])
    await w.press('QQ', 'W')
    await wait(60)
    expect(w.drawn().n, 'before the answer').toBe(on.n)
    w.open()
    await w.until(() => w.drawn()?.n > on.n, 'the week is drawn')
    expect(near(w.drawn().b), 'its first picture').toEqual(day('QQ', 'W', [FRI, 17, 5]))
  }, 120_000)
  it('a daily another chart keeps alive is asked at the press, not at that chart\'s next poll', async () => {
    const w = await page(READ, { beside: 'D' })
    await w.first('QQ')
    await w.press('QQ', 'W')
    await wait(400)
    w.later([FRI, 17, 5])
    w.server.asked.length = 0
    await w.press('QQ', 'D')
    await wait(60)
    expect(w.server.asked).toEqual(['QQ D'])
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', [FRI, 17, 5])), 'the day is drawn')
  }, 120_000)
})

describe('DC3 in the session nothing waits', () => {
  const read = [FRI, 10, 32], at = [FRI, 11, 6]
  const cases = ['D', 'W', 'M'].flatMap((tf) => [[tf, 'one chart', false], [tf, 'a chart behind the shown one', true]])
  it.each(cases)('%s read at 10:32 and pressed at 11:06 is drawn at once with the price the page holds (%s)', async (tf, _, swap) => {
    const w = await page(read, { tf, swap })
    await w.back('QQ')
    w.later(at)
    await w.price('QQ', at)
    if (swap) { await w.expectNext('QQ'); await w.until(() => w.behind('QQ') != null, 'the chart behind draws it') }
    await w.press('QQ')
    await wait(20)
    const first = w.drawn()
    expect(first.sym, 'no wait').toBe('QQ')
    expect(near(first.b)).toEqual(day('QQ', tf, at))
    w.open()
    await wait(200)
    expect(near(w.drawn().b), 'the answer changes nothing').toEqual(day('QQ', tf, at))
  }, 120_000)
  it.each(['D', 'W', 'M'])('%s drawn behind the shown chart at 10:33 and pressed at 11:06: the price is on it as it is shown', async (tf) => {
    const w = await page(read, { tf, swap: true })
    await w.back('QQ')
    await w.expectNext('QQ')
    await w.until(() => w.behind('QQ') != null, 'the chart behind draws it')
    await wait(200)
    const i = w.behind('QQ')
    w.later(at)
    // (a late render of the chart behind can take a price too: then the next minute's is the one it does not hold)
    let now = at
    const lacks = () => JSON.stringify(near(w.drawn(i).b)) !== JSON.stringify(day('QQ', tf, now))
    for (let n = 0; n < 8; n++) { now = [FRI, 11, 6 + n]; clock.retarget(iso(et(...now, 30))); await w.price('QQ', now); if (lacks()) break }
    expect(lacks(), 'NON-VACUITY: behind, it does not hold the newest price').toBe(true)
    await w.press('QQ')
    const first = w.drawn()
    expect([first.sym, near(first.b)]).toEqual(['QQ', day('QQ', tf, now)])
  }, 120_000)
  it.each([
    ['the page holds no price', null],
    ['the page\'s price is older than the answer', [FRI, 10, 20]],
  ])('%s: the candle stays as it was read until the answer', async (_, row) => {
    const w = await page(read)
    await w.back('QQ')
    w.later(at)
    if (row) await w.price('QQ', row)
    await w.press('QQ')
    await wait(20)
    expect(near(w.drawn().b)).toEqual(day('QQ', 'D', read))
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', at)), 'the answer is drawn')
  }, 120_000)
})

describe('DC4 off', () => {
  it.each([[false, 'one chart'], [true, 'a chart behind the shown one']])('the old candle first, as before (%s: %s)', async (swap) => {
    const w = await page(READ, { swap, off: true })
    await w.back('QQ')
    w.later([FRI, 17, 5])
    if (swap) { await w.expectNext('QQ'); await w.until(() => w.behind('QQ') != null, 'the chart behind draws it') }
    await w.press('QQ')
    await wait(60)
    const first = w.drawn()
    w.open()
    expect(first.sym).toBe('QQ')
    expect(near(first.b)).toEqual(day('QQ', 'D', READ))
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', [FRI, 17, 5])), 'the answer is drawn')
  }, 120_000)
})

describe('DC4b off, in the session', () => {
  it('the candle stays as it was read until the answer, though the page holds a newer price', async () => {
    const at = [FRI, 11, 6], w = await page([FRI, 10, 32], { off: true })
    await w.back('QQ')
    w.later(at)
    await w.price('QQ', at)
    await w.press('QQ')
    await wait(20)
    expect(near(w.drawn().b)).toEqual(day('QQ', 'D', [FRI, 10, 32]))
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', at)), 'the answer is drawn')
  }, 120_000)
})

describe('DC5 never a blank', () => {
  it('a chart given another name with no switch in front of it shows what is held at once, as before', async () => {
    const w = await page(READ, { direct: true })
    const seen = await w.back('QQ')
    w.later([FRI, 17, 5])
    await w.press('QQ')
    await wait(60)
    expect([w.drawn()?.sym, w.drawn()?.n]).toEqual(['QQ', seen.n])
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', [FRI, 17, 5])), 'the answer is drawn over it')
  }, 120_000)
  it.each([
    ['the name', 'while the close passes', 'QQ', READ, [FRI, 17, 5]],
    ['an index', 'in its session, when its answer is more than five minutes old', 'SPX', [MON, 9, 50], [MON, 14, 0]],
  ])('a chart that shows %s keeps it %s, and through every render until its answer', async (_, __, sym, read, at) => {
    const w = await page(read)
    const seen = await w.first(sym)
    w.later(at)
    for (let i = 0; i < 3; i++) { await w.press(sym); await wait(30); expect(w.drawn()?.n, 'the candles stay').toBe(seen.n) }
    w.open()
  }, 120_000)
  it.each([['a ticker pressed', false], ['a timeframe pressed', true]])('%s and the server silent: what is held is shown when the press\'s own bound runs out', async (_, byTf) => {
    const w = await page(READ)
    const seen = byTf ? await w.first('QQ') : await w.back('QQ')
    if (byTf) { await w.press('QQ', 'W'); await w.until(() => w.drawn()?.n !== seen.n, 'the week is drawn') }
    const on = w.drawn()
    w.later([FRI, 17, 5])
    await w.press('QQ', 'D')
    await wait(1500)
    expect(w.drawn().n + w.drawn().sym, 'it waits').toBe(on.n + on.sym)
    if (!byTf) {
      await w.until(() => w.handed() === 'QQ', 'the switch gives the chart the name')
      await wait(100)
      expect(w.drawn()?.sym, 'no second wait in the chart: it would be blank').toBe('QQ')
    }
    await w.until(() => w.drawn()?.sym === 'QQ' && w.drawn().n === seen.n, 'the copy held is drawn')
    expect(near(w.drawn().b)).toEqual(day('QQ', 'D', READ))
    w.open()
    await w.until(() => JSON.stringify(near(w.drawn().b)) === JSON.stringify(day('QQ', 'D', [FRI, 17, 5])), 'the answer is drawn over it')
  }, 120_000)
})
