// ⭐ (2027-01-01) A CHART ON SCREEN WHILE A NEW DAY OPENS ASKS FOR ITS CANDLE SOON (liveFeed `_oweDay`). Only the server opens a day, and a D / W / M
// chart asks it every five minutes from whenever it was opened: standing at 09:30, it showed yesterday's candle as the newest for up to that long
// while its ticker traded. The real store, its real network and live feed; the stream and the server are made up. Monday 2027-01-04 is the first
// session of a week, a month and a year at once.
//   N1 (red first) D, W and M, opened 100 to 290 s before the open: the day's candle within 24 s of it, for one question more at the most
//   N2 (red first) the server has the day late: the next question comes after about 30 s
//   N3 a server that never has the day: four questions at growing distance, then the five-minute turns alone
//   N4 nothing is asked with no regular trade of a session day: a halted name, the pre-market, a holiday, a weekend, a half day after its close
//   N5 a half day's morning is a day like any other
//   N6 halted right after its first trade: one question, and none after it
//   N7 a thin name: from its first trade on, at 10:40
//   N8 a hidden layer's chart asks nothing; shown, it does
//   N9 a page in the background asks nothing; seen again, it asks at once, and once
//   N10 a coin and an index: as before
//   N11 many charts hear the same first trade: their questions are spread over 15 s
//   N12 the day came another way, the chart left, a running week: no question
//   N13 the switch ('uct.dayOpens' = '0'), and the one it rides on: as before
//   N14 a chart that stands for days asks anew for each of them
//   N15 the live feed alone: a chart that left asks nothing, and where nothing is missing nothing is planned
//   N16 a price that came before the first minute opened the day by itself (review of #7119): asked for all the same
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createRegistry } from './registry'
import { createLiveFeed, NEW_DAY_ASK_MS } from './liveFeed'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { __resetLiveSoonForTests } from './liveSoonSwitch'

const et = (day, hhmm) => { const [y, m, d] = day.split('-').map(Number), [h, n] = hhmm.split(':').map(Number); return Date.UTC(y, m - 1, d, h + 5, n) / 1000 }   // (EST)
const MON = '2027-01-04', OPEN = et(MON, '09:30')
// the rows before that Monday, and its own label, by timeframe
const ROWS = {
  D: { old: ['2026-12-30', '2026-12-31'], today: MON },
  W: { old: ['2026-12-25', '2027-01-01'], today: '2027-01-08' },
  M: { old: ['2026-11-01', '2026-12-01'], today: '2027-01-01' },
}
// (nothing saved: each test starts with what its server says)
const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
const now = () => Date.now() / 1000
const K = (tf = 'D', sym = 'ZZDAY') => keyOf({ sym, tf, session: 'rth' })
const run = (ms) => vi.advanceTimersByTimeAsync(ms)

/** The server: the day's row from `has` (unix s) on, written anew every 10 s; `asked`: when each question came (unix s). */
function server({ has = OPEN + 5, rows = ROWS, tf = 'D', sym = 'ZZDAY' } = {}) {
  const asked = []
  const answer = () => {
    asked.push(now())
    const day = now() >= has, rev = (day ? has + Math.floor((now() - has) / 10) * 10 : has - 60_000) * 1000
    const old = rows[tf].old.map((t) => ({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 }))
    const dev = day ? { t: rows[tf].today, o: 10.8, h: 11, l: 10.7, c: 10.9, v: 50 } : null
    return {
      ticker: sym, tf, bars: dev ? [...old, dev] : old, contract: 1, grid: 'plain', session: null, cache_key: `b1:${sym}:${tf}:plain`, series_rev: rev, history_rev: 5,
      newest_bar_is_forming: !!dev, verified_through: null, sealed_through: null, complete_through: null, developing: dev ? { ...dev, rev } : null,
    }
  }
  return { asked, answer }
}

let hidden = false, seenAgain = null, stores = []
function world(srv, { opened = OPEN - 90, sym = 'ZZDAY', tf = 'D', session = 'rth', hiddenLayer = false } = {}) {
  vi.setSystemTime(opened * 1000)
  const stream = fakeStream(), prices = fakePrices()
  const store = createBarStore({
    stream, candle: fakeCandle(), prices, pushEnabled: () => true, history: null, device: null, io,
    request: async () => { await new Promise((r) => setTimeout(r, 60)); return srv.answer() },
    isHidden: () => hidden, onVisible: (fn) => { seenAgain = fn; return () => {} }, idle: (fn) => fn(),
  })
  const key = K(tf, sym)
  const off = store.subscribe(key, () => {}, { session, hidden: hiddenLayer })
  stores.push(off)
  /** The running minute of a trade now, as the stream sends it. */
  const trade = (t = now()) => { const m = Math.floor(t / 60) * 60; stream.emit(sym, '1', { sym, tf: '1', t_s: m, bar: { t: m * 1000, o: 10.8, h: 12, l: 10.7, c: 11.5, v: 500, final: false, trade_ts: t * 1000 }, rev: Date.now() }) }
  const newest = () => { const s = store.getSnapshot(key); return s.developing?.t ?? s.bars.at(-1)?.t }
  return { store, stream, prices, key, off, trade, newest, close: () => store.getSnapshot(key).developing?.c }
}
/** On until `to` (unix s), with a trade every second from `from` on (null: none). */
async function until(w, to, from = null) { while (now() < to) { await run(1000); if (from != null && now() >= from && now() <= to) w.trade() } }
const label = (day) => Date.parse(`${day}T00:00:00Z`) / 1000
const since = (srv, t0) => srv.asked.filter((t) => t >= t0).map((t) => +(t - t0).toFixed(1))

beforeEach(() => { vi.useFakeTimers(); hidden = false; seenAgain = null; localStorage.clear(); localStorage.setItem('uct.barsHistory.enabled', '0'); __resetLiveSoonForTests() })
afterEach(() => { for (const off of stores.splice(0)) off(); vi.useRealTimers(); localStorage.clear(); __resetLiveSoonForTests() })

describe('a chart on screen while a new day opens', () => {
  it.each(['D', 'W', 'M'].flatMap((tf) => [100, 130, 220, 290].map((s) => [tf, s])))('N1 %s, opened %i s before the open', async (tf, before) => {
    const srv = server({ tf }), w = world(srv, { tf, opened: OPEN - before })
    await until(w, OPEN)
    expect(w.newest()).toBe(label(ROWS[tf].old[1]))
    let came = null
    while (now() < OPEN + 60) { await until(w, now() + 1, OPEN); if (came == null && w.newest() === label(ROWS[tf].today)) came = now() - OPEN }
    expect(came).not.toBe(null)
    expect(came).toBeLessThanOrEqual(25)
    expect(w.close()).toBe(11.5)                                    // ...and the day's candle follows its trades
    const turn = before > 240 ? 1 : 0                                // (the five-minute turn of a chart opened at 9:25:10 falls into these 60 s)
    expect(since(srv, OPEN).length).toBeLessThanOrEqual(1 + turn)
  })

  it('N2 the server has the day only after the first question: the next one brings it', async () => {
    const srv = server({ has: OPEN + 24 }), w = world(srv)
    await until(w, OPEN + 62, OPEN)
    const at = since(srv, OPEN)
    expect(at.length).toBe(2)
    expect(at[0]).toBeGreaterThanOrEqual(8); expect(at[0]).toBeLessThanOrEqual(24.5)
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(25); expect(at[1] - at[0]).toBeLessThanOrEqual(36.5)
    expect(w.newest()).toBe(label(MON))
  })

  it('N3 a server that never has the day: four questions, each later than the one before, then the five-minute turns', async () => {
    const srv = server({ has: Infinity }), w = world(srv)
    await until(w, OPEN + 1500, OPEN)
    const at = since(srv, OPEN), gaps = at.map((t, i) => t - (i ? at[i - 1] : 0))
    expect(NEW_DAY_ASK_MS.length).toBe(4)
    NEW_DAY_ASK_MS.forEach(([least, more], i) => { expect(gaps[i]).toBeGreaterThanOrEqual(least / 1000 - 0.1); expect(gaps[i]).toBeLessThanOrEqual((least + more) / 1000 + 1.5) })
    for (const g of gaps.slice(4)) expect(g).toBeGreaterThan(299)
    expect(at.length).toBeLessThanOrEqual(4 + 5)
  })

  it.each([
    ['a halted name: no trade', MON, '09:30', null, 'rth'],
    ['trades of the pre-market', MON, '09:20', ['09:05', '09:29:59'], 'eth'],
    ['a holiday', '2027-01-01', '09:30', ['09:30', '09:40'], 'rth'],
    ['a Saturday', '2027-01-02', '09:30', ['09:30', '09:40'], 'rth'],
    ['a half day after its close', '2026-12-24', '13:05', ['13:00', '13:15'], 'eth'],
  ])('N4 %s: nothing is asked', async (_name, day, at, trades, session) => {
    const old = day === '2026-12-24' ? ['2026-12-22', '2026-12-23'] : ['2026-12-30', '2026-12-31']
    const srv = server({ has: Infinity, rows: { D: { old, today: day } } })
    const w = world(srv, { opened: et(day, at) - 15, session })
    await run(1000)
    const t0 = now(), a = trades && et(day, trades[0].slice(0, 5)), b = trades && et(day, trades[1].slice(0, 5)) + Number(trades[1].slice(6) || 0)
    while (now() < t0 + 240) { await run(1000); if (trades) w.trade(Math.min(b, Math.max(a, now()))) }
    expect(since(srv, t0)).toEqual([])
  })

  it('N5 the morning of a half day is a day like any other', async () => {
    const day = '2026-12-24', open = et(day, '09:30')
    const srv = server({ has: open + 5, rows: { D: { old: ['2026-12-22', '2026-12-23'], today: day } } }), w = world(srv, { opened: open - 90 })
    await until(w, open + 30, open)
    expect(w.newest()).toBe(label(day))
    expect(since(srv, open).length).toBe(1)
  })

  it('N6 halted after its first trade: one question, and none after it', async () => {
    const srv = server({ has: Infinity }), w = world(srv, { opened: OPEN - 30 })
    await until(w, OPEN)
    w.trade()
    await until(w, OPEN + 260)
    expect(since(srv, OPEN).length).toBe(1)
  })

  it('N7 a name that first trades at 10:40 asks from there', async () => {
    const first = et(MON, '10:40')
    const srv = server({ has: first + 5 }), w = world(srv, { opened: first - 90 })
    await until(w, first)
    const quiet = srv.asked.length
    await until(w, first + 30, first)
    expect(srv.asked.length).toBe(quiet + 1)
    expect(w.newest()).toBe(label(MON))
  })

  it('N8 a hidden layer\'s chart asks nothing; shown, it does', async () => {
    const srv = server(), w = world(srv, { hiddenLayer: true })
    await until(w, OPEN + 120, OPEN)
    expect(since(srv, OPEN)).toEqual([])
    const asked = srv.asked.length
    w.off.setHidden(false)
    await until(w, OPEN + 150, OPEN)
    expect(srv.asked.length).toBe(asked + 1)
    expect(w.newest()).toBe(label(MON))
  })

  it('N9 a page in the background asks nothing; seen again, it asks at once and once', async () => {
    const srv = server(), w = world(srv)
    await until(w, OPEN - 10)
    hidden = true
    await until(w, OPEN + 200, OPEN)
    expect(since(srv, OPEN)).toEqual([])
    hidden = false; seenAgain()
    await until(w, OPEN + 202, OPEN)
    expect(since(srv, OPEN).length).toBe(1)
    expect(w.newest()).toBe(label(MON))
    await until(w, OPEN + 260, OPEN)
    expect(since(srv, OPEN).length).toBe(1)
  })

  it.each([['BTCUSD'], ['ZZCUSD']])('N10 a coin (%s) keeps its own pace, even if a minute of it came', async (sym) => {
    const srv = server({ has: Infinity, sym }), w = world(srv, { sym })
    await until(w, OPEN + 200, OPEN)
    expect(w.newest()).toBe(label('2026-12-31'))
    expect(since(srv, OPEN)).toEqual([])
  })
  it.each(['D', 'W', 'M'])('N16 %s: the first price came before the first minute and made a candle of its own: the server\'s is asked for and takes over', async (tf) => {
    const srv = server({ tf }), w = world(srv, { tf })
    await until(w, OPEN)
    w.stream.st.delivering = false                                  // (no trade for minutes: the stream counts as silent)
    await run(100)
    w.prices.set('ZZDAY', 10.85, { trade_ts: now() * 1000 })
    expect(w.store.getSnapshot(w.key).developing).toMatchObject({ t: label(ROWS[tf].today), o: 10.85, c: 10.85, src: 'tick' })
    w.stream.st.delivering = true
    await run(100)
    w.trade()
    await until(w, OPEN + 30, OPEN)
    const at = since(srv, OPEN)
    expect(at.length).toBe(1)
    expect(at[0]).toBeGreaterThanOrEqual(8); expect(at[0]).toBeLessThanOrEqual(24)
    expect(w.store.getSnapshot(w.key).developing).toMatchObject({ o: 10.8, h: 12, l: 10.7, c: 11.5 })
  })

  it('N10 an index has no trades here: nothing is asked for it', async () => {
    const srv = server({ has: Infinity, sym: 'SPX' }), w = world(srv, { sym: 'SPX' })
    await until(w, OPEN + 200)
    expect(w.newest()).toBe(label('2026-12-31'))
    expect(since(srv, OPEN)).toEqual([])
  })

  it('N12 a chart that left, a day that came another way, a running week: no question', async () => {
    const a = server(), left = world(a)
    await until(left, OPEN + 3, OPEN)
    left.off()
    await until(left, OPEN + 60)
    expect(since(a, OPEN)).toEqual([])
    const b = server(), other = world(b)
    await until(other, OPEN + 6, OPEN)
    other.store.network.kick(other.key)                             // (any other read of the key: a reconnect's, a gap's)
    await until(other, OPEN + 60, OPEN)
    expect(since(b, OPEN).length).toBe(1)
    const tue = OPEN + 86400, c = server({ tf: 'W' }), week = world(c, { tf: 'W', opened: tue - 90 })
    await until(week, tue + 60, tue)
    expect(since(c, tue)).toEqual([])
    expect(week.close()).toBe(11.5)
  })

  it.each([['uct.dayOpens'], ['uct.liveSoon']])('N13 %s = 0: the five-minute turn alone, as before', async (name) => {
    localStorage.setItem(name, '0'); __resetLiveSoonForTests()
    const srv = server(), w = world(srv)
    await until(w, OPEN + 200, OPEN)
    expect(since(srv, OPEN)).toEqual([])
    expect(w.newest()).toBe(label('2026-12-31'))
  })

  it('N14 the questions of Monday were for nothing: Tuesday has its own', async () => {
    const tue = OPEN + 86400
    const srv = server({ has: tue + 5, rows: { D: { old: ['2026-12-30', '2026-12-31'], today: '2027-01-05' } } }), w = world(srv)
    await until(w, OPEN + 320, OPEN)
    expect(w.newest()).toBe(label('2026-12-31'))
    while (now() < tue - 60) await run(60_000)
    srv.asked.length = 0
    await until(w, tue + 30, tue)
    expect(w.newest()).toBe(label('2027-01-05'))
    expect(since(srv, tue).length).toBeLessThanOrEqual(2)          // (one, and perhaps a five-minute turn)
  })
})

/** The live feed alone: `chart(sym, day)` attaches a daily chart whose rows end with `day` and lets its ticker trade at the open; `at`: when it asked. */
function feed(o = {}) {
  vi.setSystemTime(OPEN * 1000)
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) }), stream = fakeStream(), at = []
  const live = createLiveFeed({ registry, stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, onReanchor: () => at.push(now() - OPEN), ...o })
  const chart = (sym, day = '2026-12-31') => {
    const key = K('D', sym), off = live.attach(key)
    registry.dispatch(key, { type: 'rest-full', payload: {
      ticker: sym, tf: 'D', bars: [{ t: day, o: 10, h: 11, l: 9, c: 10.5, v: 100 }], contract: 1, grid: 'plain', cache_key: `b1:${sym}:D:plain`, series_rev: 1, history_rev: 1, complete_through: null, developing: null,
    } })
    stream.emit(sym, '1', { sym, tf: '1', t_s: OPEN, bar: { t: OPEN * 1000, o: 10, h: 10, l: 10, c: 10, v: 1, final: false }, rev: 1 })
    return off
  }
  return { at, chart }
}

it('N11 400 charts that hear the same first trade: 8 to 23 s later, spread', () => {
  const { at, chart } = feed()
  for (let i = 0; i < 400; i++) chart(`ZZ${i}`)
  vi.advanceTimersByTime(60_000)
  expect(at.length).toBe(400)
  expect(Math.min(...at)).toBeGreaterThanOrEqual(8); expect(Math.max(...at)).toBeLessThanOrEqual(23)
  const perSecond = Array.from({ length: 15 }, (_, s) => at.filter((t) => t >= 8 + s && t < 9 + s).length)
  expect(Math.max(...perSecond)).toBeLessThan(400 / 15 * 2.2)
  expect(Math.min(...perSecond)).toBeGreaterThan(400 / 15 * 0.2)
})

it('N15 a chart that left asks nothing; where the day is there already, nothing is planned', () => {
  let planned = 0
  const { at, chart } = feed({ setTimer: (fn, ms) => { planned++; return setTimeout(fn, ms) } })
  const off = chart('ZZLEFT')
  expect(planned).toBe(1)
  off()
  vi.advanceTimersByTime(60_000)
  expect(at).toEqual([])
  chart('ZZHAS', MON)                                               // (its row is there, no running candle: the minute is dropped all the same)
  expect(planned).toBe(1)
  chart('ZZSTAYS')                                                  // (the control)
  vi.advanceTimersByTime(60_000)
  expect([planned, at.length]).toEqual([2, 1])
})
