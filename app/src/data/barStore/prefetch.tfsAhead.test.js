// ⭐⭐ (2026-12-30, the live page, a hand's mouse on the timeframe buttons, 24 presses in extended hours: the picture 24-63 ms after the
// click on most of them, its current candle 84-879 ms behind it) THE MOUSE IS ON A CHART'S TIMEFRAME BUTTONS (prefetch `tfsAhead`), WITH
// THE PAGE'S REAL CONNECTIONS (lib/barsStreamManager) and a server that takes 180 ms to open one. A board of a 5m and a 1h chart:
//   T1  (red first) the button pressed 230 ms after the mouse came: its current candle is there at the press, in both sessions
//   T2  one connection for all of them (a second for the 1h candle in extended hours), and none for the timeframes on show
//   T3  told again and again while the mouse goes to and fro: nothing more is asked; no request for bars at all
//   T4  (red first) 5m, 15m and back to 5m: the stream of 5m went on without a break
//   T5  they go TFS_LIVE_MS after the last time, and the page's own connection never opens again for them
//   T6  another ticker chosen, typed, or its row under the pointer: they go at once, and nothing of them reaches the new chart
//   T7  a ticker typed right after: its connections are as many, and its candle as early, as if the mouse had never been there
//   T8  a page of many charts: one ticker at a time, 5 pairs at most
//   T9  from a list's row onto the buttons: the row's pairs go
//   T10 CONTROL no session, daily buttons only, no ticker, the switch off: nothing
//   T11 (red first) one timeframe after the other: each current at its press, no connection for any but the first, no trade told twice
//   T12 the chart's own hours, whatever the page's setting says (the 1h candle of the two is not the same)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { fakeCandle, fakePrices } from './testing/fakeFeeds'
import { createBarStore } from './index'
import { createPrefetch, TFS_LIVE_MS, TFS_LIVE_MAX_KEYS } from './prefetch'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'
import * as stream from '../../lib/barsStreamManager'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const NOW = (OPEN + 32 * 60 + 20) * 1000                       // Tue 10:02:20 ET: both sessions run
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000              // Tue 21:00 ET: none does
const OPENS_MS = 180, HAND_MS = 230                            // (a hand rests 150 ms on a button and holds it 80)
const ROW = ['1', '5', '15', '30', '60', '65', 'D', 'W']       // the buttons (65 minutes: drawn from another timeframe's candles)
let es = []
/** The stream service: a connection opens after OPENS_MS and sends each pair's running candle at once. */
class FakeES {
  constructor(url) {
    const q = new URL(url, 'http://x').searchParams
    Object.assign(this, { pairs: q.get('bars').split(','), session: q.get('session') || 'rth', on: {}, closed: false, up: false })
    es.push(this)
    setTimeout(() => { if (!this.closed) { this.up = true; this.onopen?.({}); for (const p of this.pairs) this.say(p, 2) } }, OPENS_MS)
  }
  say(p, c) {
    const [sym, tf] = p.split(':'), t = Math.floor(Date.now() / (tf * 60_000)) * tf * 60_000
    for (const fn of this.on.bar || []) fn({ data: JSON.stringify({ sym, tf, rev: Date.now(), bar: { t, o: 10, h: 12, l: 1, c, v: 500 } }) })
  }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
  close() { this.closed = true }
}
const open = () => es.filter((e) => !e.closed)

let server, real
beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  es = []; real = globalThis.EventSource; globalThis.EventSource = FakeES
  localStorage.setItem('uct.barsHistory.enabled', '0'); localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests()
  stream._resetForTests(); server = installFakeBarsServer()
})
afterEach(async () => {
  await server.drain(); stream._resetForTests(); globalThis.EventSource = real; vi.useRealTimers()
  for (const k of ['uct.barsHistory.enabled', LIVE_SOON_KEY]) localStorage.removeItem(k); __resetLiveSoonForTests()
})

/** How many running candles of (sym, tf) the page's connections have handed to its chart. */
const told = new Map()
const frames = (sym, tf) => told.get(`${sym}:${tf}`) || 0
const pool = { ...stream, subscribe: (sym, tf, cbs) => stream.subscribe(sym, tf, { ...cbs, onBar: (d) => { told.set(`${sym}:${tf}`, frames(sym, tf) + 1); cbs.onBar(d) } }) }
let nth = 0
/** A page with a chart of `sym` at each of `tfs`, that has stood for a while. `ext`: extended hours; `page`: the page's own setting. */
async function board(ext, tfs = ['5', '60'], syms = ['SPY'], page = ext) {
  const store = createBarStore({ stream: pool, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => page, visible: () => true })
  const session = ext ? 'eth' : 'rth', o = { showExtended: ext }
  const salt = `Q${String.fromCharCode(65 + Math.floor(nth / 26))}${String.fromCharCode(65 + nth++ % 26)}`   // (what one page asked of the server is not another's)
  const name = (s) => s + salt
  const key = (s, tf) => pf.keyFor(name(s), tf, o)
  const heard = []
  const chart = (s, tf) => store.subscribe(key(s, tf), () => { heard.push(`${s}:${tf}`) }, { session, shown: true })
  const shown = new Map(syms.flatMap((s) => tfs.map((tf) => [`${s}:${tf}`, chart(s, tf)])))
  const run = (ms) => vi.advanceTimersByTimeAsync(ms)
  await run(20); await server.drain()
  await run(2500)                                              // (the page's own start is out of the two seconds the pool's bound looks at)
  const before = es.length, own = new Set(open()), asks = server.calls.length
  return {
    pf, store, name, key, run, heard, o,
    near: (s = 'SPY', row = ROW) => pf.tfsAhead(name(s), row, o),
    /** the chart of (s, from) shows (t, to) from now on */
    press(from, to) {
      const [s, tf] = to.split(':')
      pf.pinForSwitch(name(s), tf, o)
      const off = shown.get(from)
      shown.delete(from); shown.set(to, chart(s, tf)); off()
    },
    live: (s, tf) => stream.getStatus(name(s), tf, session).delivering,
    since: (s, tf) => stream.getStatus(name(s), tf, session).liveSince,
    candle: (s, tf) => store.peek(key(s, tf))?.developing?.c ?? null,
    /** the connections asked for since the page stood, and those of them that are open: their pairs */
    asked: () => es.slice(before).map((e) => e.pairs.map((p) => p.replace(salt, '')).sort().join(' ')),
    beside: () => open().filter((e) => !own.has(e)).map((e) => e.pairs.map((p) => p.replace(salt, '')).sort().join(' ')).sort(),
    barsAsked: () => server.calls.slice(asks).filter((c) => c.url.startsWith('/api/bars/')).length,
    /** every connection that is open says something of `s` */
    says(s, c) { for (const e of open()) if (e.up) for (const p of e.pairs) if (p.startsWith(name(s) + ':')) e.say(p, c) },
    end() { for (const off of shown.values()) off(); store.dispose?.() },
  }
}

describe.each([['extended hours', true], ['regular hours', false]])('the mouse is on the timeframe buttons, %s', (_, ext) => {
  it('T1 (red first) the one pressed has its current candle at the press, T2 in one connection', async () => {
    const b = await board(ext, ['5'])
    b.near(); await b.run(HAND_MS)
    for (const tf of ['1', '15', '30', '60']) expect(b.live('SPY', tf), tf).toBe(true)
    expect(b.asked()).toEqual(ext ? ['SPY:1 SPY:15 SPY:30', 'SPY:60'] : ['SPY:1 SPY:15 SPY:30 SPY:60'])
    b.press('SPY:5', 'SPY:15')
    await b.run(120); await server.drain()                     // (the server's rows)
    b.says('SPY', 7); await b.run(1)
    expect(b.candle('SPY', '15'), 'from its first rows on, every trade').toBe(7)
    for (let i = 0; i < 120; i++) { await b.run(10); expect(b.live('SPY', '15'), `${i * 10} ms on`).toBe(true) }   // (the page's connections regroup meanwhile)
    b.end()
  })

  it('T2 the timeframes on show are asked for by nobody; T3 told again while they are on, nothing more; no bars', async () => {
    const b = await board(ext)
    for (let i = 0; i < 12; i++) { b.near(); await b.run(300) }
    expect(b.asked()).toEqual(['SPY:1 SPY:15 SPY:30'])
    expect(b.barsAsked()).toBe(0)
    b.end()
  })

  it('T11 (red first) one timeframe after the other: each current at its press, one regroup, no trade told twice', async () => {
    const b = await board(ext, ['5'])
    b.near(); await b.run(HAND_MS)
    const asked = b.asked().length
    let at = '5'
    for (const tf of ['15', '30', '60', '1', '5', '15']) {
      b.near(); expect(b.live('SPY', tf), tf).toBe(true)
      b.press(`SPY:${at}`, `SPY:${tf}`); at = tf
      await b.run(120); await server.drain()
      for (let i = 0; i < 90; i++) { await b.run(10); expect(b.live('SPY', tf), `${tf}, ${i * 10} ms on`).toBe(true) }
      const before = frames(b.name('SPY'), tf)
      b.says('SPY', 11); await b.run(20)
      expect([frames(b.name('SPY'), tf) - before, b.candle('SPY', tf)], `${tf}: one trade`).toEqual([1, 11])
      b.says('SPY', 10); await b.run(20)
    }
    // (extended hours: the 1h candle's connection is taken in at its own press)
    expect(b.asked().length - asked).toBeLessThanOrEqual(ext ? 3 : 1)
    expect(b.beside().length, 'nothing beside the page\'s own').toBe(ext ? 2 : 1)
    b.end()
  })

  it('T12 the chart\'s own hours, whatever the page\'s setting says', async () => {
    const b = await board(ext, ['5'], ['SPY'], !ext)
    b.near(); await b.run(HAND_MS)
    expect(open().filter((e) => e.pairs.some((p) => p.endsWith(':60'))).map((e) => e.session)).toEqual([ext ? 'eth' : 'rth'])
    b.press('SPY:5', 'SPY:60')
    expect(b.live('SPY', '60')).toBe(true)
    b.end()
  })

  it('T4 (red first) 5m, 15m and back: the stream of 5m went on without a break', async () => {
    const b = await board(ext, ['5'])
    const since = b.since('SPY', '5')
    expect(since).toBeGreaterThan(0)
    b.near(); await b.run(HAND_MS); b.press('SPY:5', 'SPY:15')
    await b.run(2500); b.says('SPY', 6)
    expect(b.candle('SPY', '5'), 'its copy goes on').toBe(6)
    b.near(); await b.run(HAND_MS); b.press('SPY:15', 'SPY:5')
    expect([b.since('SPY', '5'), b.candle('SPY', '5')]).toEqual([since, 6])
    b.end()
  })

  it('T5 nobody presses: they go after the time since the last word, and the page\'s own connection never opens again', async () => {
    const b = await board(ext)
    b.near(); await b.run(TFS_LIVE_MS - 200); b.near(); await b.run(TFS_LIVE_MS - 200)
    expect(b.beside()).toEqual(['SPY:1 SPY:15 SPY:30'])
    await b.run(400)
    expect(b.beside()).toEqual([])
    await b.run(3000)
    expect(b.asked().length).toBe(1)
    b.end()
  })

  it.each([
    ['chosen', (b) => b.press('SPY:5', 'NVDA:5')],
    ['typed', (b) => b.pf.tailAhead(b.name('NVDA'), '5', { ...b.o, lane: 'typed' })],
    ['the likeliest of the text', (b) => b.pf.tailAhead(b.name('NVDA'), '5', { ...b.o, lane: 'guess' })],
    ['under the pointer', (b) => b.pf.liveAhead(b.name('NVDA'), '5', { ...b.o, lane: 'hover' })],
  ])('T6 another ticker %s: they go at once, and nothing of them reaches its chart', async (how, does) => {
    const b = await board(ext)
    b.near(); await b.run(HAND_MS)
    expect(b.live('SPY', '15')).toBe(true)
    does(b)
    expect(b.beside().filter((p) => /SPY:(1|15|30)\b/.test(p)), 'closed in the same breath').toEqual([])
    await b.run(600); b.heard.length = 0
    b.says('SPY', 7); await b.run(20)
    expect([b.live('SPY', '15'), b.heard.filter((h) => h.startsWith('NVDA'))]).toEqual([false, []])
    b.end()
  })

  it('T7 a ticker typed right after: as early, and in as many connections, as without the mouse', async () => {
    const typed = async (near) => {
      const b = await board(ext)
      if (near) { b.near(); await b.run(HAND_MS) } else await b.run(HAND_MS)
      const n = es.length
      b.pf.typedBeside(b.name('BAC'), [b.name('BA')])
      for (const tf of ['5', '60']) b.pf.tailAhead(b.name('BAC'), tf, { ...b.o, lane: 'guess' })
      await b.run(OPENS_MS + 40)
      const got = [es.length - n, b.live('BA', '5'), b.live('BA', '60'), b.live('BAC', '5')]
      b.end(); await b.run(3000)
      return got
    }
    expect(await typed(true)).toEqual(await typed(false))
    expect((await typed(true)).slice(1)).toEqual([true, true, true])
  })

  it('T8 a page of many charts: one ticker at a time', async () => {
    const b = await board(ext, ['5'], ['SPY', 'NVDA', 'AMD'])
    for (const s of ['SPY', 'NVDA', 'AMD', 'SPY', 'AMD']) {
      b.near(s); await b.run(700)
      const pairs = b.beside().flatMap((p) => p.split(' '))
      expect(pairs.filter((p) => !p.endsWith(':5')).sort()).toEqual(['1', '15', '30', '60'].map((tf) => `${s}:${tf}`).sort())
      expect(pairs.length).toBeLessThanOrEqual(TFS_LIVE_MAX_KEYS)
    }
    b.end()
  })

  it('T9 from a list\'s row onto the buttons: the row\'s pairs go', async () => {
    const b = await board(ext)
    for (const tf of ['5', '60']) b.pf.liveAhead(b.name('AMD'), tf, { ...b.o, lane: 'hover' })
    await b.run(HAND_MS)
    expect(b.live('AMD', '5')).toBe(true)
    b.near(); await b.run(HAND_MS)
    expect([b.live('AMD', '5'), b.live('SPY', '15')]).toEqual([false, true])
    b.end()
  })
})

it('T10 CONTROL no session, daily buttons only, no ticker, the switch off: nothing', async () => {
  const b = await board(false)
  b.near('SPY', ['D', 'W', 'M']); b.near('SPY', []); b.near('SPY', null); b.pf.tfsAhead('', ROW, b.o); b.pf.tfsAhead(null, ROW)
  await b.run(HAND_MS)
  expect(b.asked()).toEqual([])
  localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
  b.near(); await b.run(HAND_MS)
  expect(b.asked()).toEqual([])
  localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests()
  vi.setSystemTime(NIGHT)
  b.near(); await b.run(HAND_MS)
  expect(b.asked().filter((p) => p.includes('SPY:15'))).toEqual([])
  b.end()
})
