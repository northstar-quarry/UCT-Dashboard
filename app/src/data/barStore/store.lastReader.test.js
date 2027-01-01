// ⚡ (2027-01-01) A ROW THE MOUSE PASSED KEEPS ITS NEWEST CANDLE. The page's connections hand a running candle on at most once per gap (16 ms,
// up to 250 ms on a busy page: lib/barsStreamManager). When a pair's last reader left inside that gap, nobody was there at its end, the
// store kept the candle before it, and the chart that opened seconds later began with the older price (measured with QQQ on 2026-12-31: the
// click 3.8 s after the mouse had passed showed the older price for 75 ms).
//   L1 (red first) an early ask that leaves inside the gap: the store holds the newest candle, and a chart's first look has it
//   L2 (red first) the same for a chart that leaves, intraday and daily (its 1m pair is folded)
//   L3 (red first) somebody else still reads the pair (on a 1m chart the header's price, or another chart): the one that leaves has the
//      newest candle, the other keeps the page's pace
//   L4 CONTROL what waited is put in by the store's own rule: not behind a gap in the rows, and never a closed candle made to run again
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { fakeCandle, fakePrices } from './testing/fakeFeeds'
import { createBarStore } from './index'
import { keyOf } from './types'
import * as stream from '../../lib/barsStreamManager'

vi.mock('../../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const NOW = (OPEN + 32 * 60 + 20) * 1000                       // Tue 10:02:20 ET
const OPENS_MS = 180
let es = [], rev = 0
class FakeES {
  constructor(url) {
    const q = new URL(url, 'http://x').searchParams
    Object.assign(this, { pairs: [...q.get('bars').split(','), ...(q.get('ahead') || '').split(',')], on: {}, closed: false })
    es.push(this)
    setTimeout(() => { if (!this.closed) this.onopen?.({}) }, OPENS_MS)
  }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
  close() { this.closed = true }
}
/** The running candle of `pair` at the price `c`, on every open connection that carries it. */
const say = (pair, c, t = null) => {
  const [sym, tf] = pair.split(':'), ms = tf * 60_000
  const on = es.filter((e) => !e.closed && e.pairs.includes(pair))
  expect(on.length, `a connection carries ${pair}`).toBeGreaterThan(0)
  for (const e of on) for (const fn of e.on.bar || []) {
    fn({ data: JSON.stringify({ sym, tf, rev: Date.now() + (rev += 1), bar: { t: t ?? Math.floor(Date.now() / ms) * ms, o: 10, h: 12, l: 1, c, v: 500, trade_ts: Date.now() } }) })
  }
}
let server, real
beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  es = []; rev = 0; real = globalThis.EventSource; globalThis.EventSource = FakeES
  localStorage.setItem('uct.barsHistory.enabled', '0')
  stream._resetForTests(); server = installFakeBarsServer({ modeFor: () => 'ok' })
})
afterEach(async () => { await server.drain(); stream._resetForTests(); globalThis.EventSource = real; vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled') })

const run = (ms) => vi.advanceTimersByTimeAsync(ms)
const K = (tf = '5', session = 'rth') => keyOf({ sym: 'QQQ', tf, session })
const newStore = () => createBarStore({ stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
const close = (store, key = K()) => store.getSnapshot(key).developing?.c
/** A chart of `key` with its rows and its connection, still open: the function that closes it. */
async function chart(store, key = K(), session = 'rth') {
  const off = store.subscribe(key, () => {}, { session, shown: true })
  await run(20); await server.drain(); await run(400)
  return off
}
/** A busy page (long tasks): the gap between two candles of a pair is at its cap, 250 ms, and the last one is past. */
async function busy() { await run(300); for (let i = 0; i < 6; i++) stream._noteLongTask(200) }

describe('what waits for the page\'s pace when the store leaves a pair', () => {
  it.each([['the mouse passes it', { early: true }], ['it was made ready ahead', { pushOnly: true }]])('L1 (red first) a row, %s: its newest candle is in the store, and in the first look of the chart that opens later', async (_name, how) => {
    const store = newStore()
    ;(await chart(store))()                                    // the row's copy: its chart was open a while ago
    if (how.pushOnly) await chart(store, keyOf({ sym: 'SPY', tf: '5', session: 'rth' }))   // (a row ahead rides on a chart's connection)
    await run(3000)
    const passed = store.live.attach(K(), { session: 'rth', ...how })
    await run(600)
    if (how.pushOnly) { stream._flushRebuild(); await run(600) }
    await busy()
    say('QQQ:5', 11.1); say('QQQ:5', 11.2)
    expect(close(store), 'the second one waits for the gap').toBe(11.1)
    passed()
    expect(close(store)).toBe(11.2)
    await run(3800)                                            // no trade in between
    const seen = []
    const off = store.subscribe(K(), (s) => seen.push(s.developing?.c), { session: 'rth', shown: true })
    expect(close(store), 'the click').toBe(11.2)
    await run(20); await server.drain(); await run(300)
    expect(seen.filter((c) => c === 11.1)).toEqual([])
    off()
  })

  it.each([['5', 'QQQ:5'], ['D', 'QQQ:1']])('L2 (red first) a %s chart leaves inside the gap', async (tf, pair) => {
    const store = newStore(), off = await chart(store, K(tf))
    await busy()
    say(pair, 11.1); say(pair, 11.2)
    expect(close(store, K(tf))).toBe(11.1)
    off()
    expect(close(store, K(tf))).toBe(11.2)
  })

  it('L3 (red first) a 1m chart leaves while the header still reads the ticker\'s price from the same pair', async () => {
    const store = newStore(), head = []
    const offHead = stream.subscribe('QQQ', '1', { onBar: (d) => head.push(d.bar.c) })
    const off = await chart(store, K('1'))
    await busy()
    say('QQQ:1', 11.1); say('QQQ:1', 11.2)
    expect([close(store, K('1')), head.at(-1)]).toEqual([11.1, 11.1])
    off()
    expect([close(store, K('1')), head.at(-1)], 'the header keeps the page\'s pace').toEqual([11.2, 11.1])
    await run(260)
    expect(head.at(-1)).toBe(11.2)
    offHead()
  })

  it('L3 (red first) a daily chart leaves and a 1m chart of the ticker stays: each has the newest one in its own time', async () => {
    const store = newStore(), minute = await chart(store, K('1')), day = await chart(store, K('D'))
    await busy()
    say('QQQ:1', 11.1); say('QQQ:1', 11.2)
    expect([close(store, K('1')), close(store, K('D'))]).toEqual([11.1, 11.1])
    day()
    expect([close(store, K('1')), close(store, K('D'))]).toEqual([11.1, 11.2])
    await run(260)
    expect(close(store, K('1'))).toBe(11.2)
    minute()
  })

  it('L4 CONTROL an early ask\'s candle does not go behind a hole in the rows, leaving or not', async () => {
    const store = newStore()
    ;(await chart(store))()
    const before = store.getSnapshot(K())
    vi.setSystemTime(NOW + 20 * 60_000)                        // the store's rows end 20 minutes back
    await run(1000)
    const passed = store.live.attach(K(), { session: 'rth', early: true })
    await run(600)
    await busy()
    say('QQQ:5', 11.1); say('QQQ:5', 11.2)
    passed()
    expect(store.getSnapshot(K()).developing?.t ?? null).toBe(before.developing?.t ?? null)
    expect(close(store)).not.toBe(11.2)
  })
})
