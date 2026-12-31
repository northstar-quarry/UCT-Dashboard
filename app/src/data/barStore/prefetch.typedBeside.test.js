// ⭐⭐ (2026-12-30, the live page in extended hours: BA typed, its picture there 4 ms after Enter and its current candle ~180, at any
// typing speed; so for every ticker a likelier one starts with: GOOG, GE, MS, MA... 140 of the 1,000 busiest) TYPED LETTER BY LETTER
// ON A BOARD OF A 5m AND A 1h CHART, WITH THE PAGE'S REAL CONNECTIONS (lib/barsStreamManager) and a server that takes 130 ms to open one:
//   B1  (red first) the ticker a likelier one extends has its current candle before Enter, on both charts, in both sessions
//   B2  (red first) no letter opens the page's own connection again, and there are never more than two beside it
//   B3  (red first) its ticker told 40 ms after the likeliest name (a browser without the device store): the same
//   B4  the likelier one itself (BAC) is there as it was; B5 two tickers typed right after each other
//   B6  the switch off (liveSoonSwitch): nothing is asked before the press
//   B7  (red first) four letters that each ask for something new, typed slowly: PAYC through P, PAYX and PAY
//   B8  the names not chosen: nothing the stream still says of them after the press reaches a chart, the store or a price
//   B9  (red first in extended hours) a letter that is a ticker, then a text that is none: QQQ through Q and QQ, SPY through S and SP
//   B11 (red first in extended hours) shown in the press's own task (no pin), then a click on a list row: the names not chosen have left
// ...(2026-12-31) and THE MOUSE ON A LIST (rowsNear, by the clock of components/chart/useRowPress: 40 ms on a row, its bars at 120):
//   M1  (red first) a member's click: 100 ms on the row, a press, 90 ms: the current candle is there, in both sessions, where a row takes one
//       connection (M5: where it takes two)
//   M2  (red first) a row beside the one the mouse slowed down on: there with the first connection, nothing opened for it
//   M3  a mouse drawn slowly over thirty rows and stopped: the row it stops on is there at the click, as without `rowsNear`
//   M4  (red first) one click after another, each shown in its own press: every current candle is there
//   M5  CONTROL a row that takes both connections (5m and 1h in extended hours): connection for connection as without `rowsNear`
//   B10 (red first in extended hours) the pointer rested on a list row a second before the first letter: another ticker, or one of those names
//   B12 CONTROL (review) a row under the pointer, a key to another ticker and back to that row, by a click or a key: its candle is there
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { fakeCandle, fakePrices } from './testing/fakeFeeds'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'
import * as stream from '../../lib/barsStreamManager'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const NOW = (OPEN + 32 * 60 + 20) * 1000                       // Tue 10:02:20 ET: both sessions run
const OPENS_MS = 130, LETTER_MS = 150
let es = []
/** The stream service: a connection opens after OPENS_MS and sends each pair's running candle at once. */
class FakeES {
  constructor(url) {
    const q = new URL(url, 'http://x').searchParams
    Object.assign(this, { pairs: q.get('bars').split(','), session: q.get('session') || 'rth', on: {}, closed: false, at: Date.now() })
    es.push(this)
    setTimeout(() => {
      if (this.closed) return
      this.onopen?.({})
      for (const p of this.pairs) {
        const [sym, tf] = p.split(':'), t = Math.floor(Date.now() / (tf * 60_000)) * tf * 60_000
        for (const fn of this.on.bar || []) fn({ data: JSON.stringify({ sym, tf, bar: { t, o: 1, h: 2, l: 1, c: 2, v: 3 } }) })
      }
    }, OPENS_MS)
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

let nth = 0
/** A board on SPY that has stood for a while, and a member who types. `ext`: extended hours. `tfs`: its charts. */
async function board(ext, tfs = ['5', '60']) {
  const prices = fakePrices(), priced = [], plain = prices.subscribe
  prices.subscribe = (t, cb) => { priced.push(...[].concat(t)); return plain(t, cb) }
  const store = createBarStore({ stream, candle: fakeCandle(), prices, pushEnabled: () => true, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => ext, visible: () => true })
  const session = ext ? 'eth' : 'rth', o = { showExtended: ext }
  const salt = 'QX'[Math.floor(nth / 26)] + String.fromCharCode(65 + nth++ % 26)   // (what one board asked of the server is not another's)
  const name = (s) => s + salt
  let heard = 0
  const charts = (s) => tfs.map((tf) => store.subscribe(pf.keyFor(name(s), tf, o), () => { heard++ }, { session, shown: true }))
  let shown = charts('SPY')
  const run = (ms) => vi.advanceTimersByTimeAsync(ms)
  await run(2500)                                              // (the page's own start is out of the two seconds the bound looks at)
  const own = open(), before = es.length
  let most = 0, reopened = 0
  const count = () => { most = Math.max(most, open().length - own.length); reopened += es.slice(before).filter((e) => !e.seen && (e.seen = true) && e.pairs.some((p) => p.startsWith(name('SPY') + ':'))).length }
  return {
    /** `text`, its likeliest name and the others it may be; its own ticker told `late` ms after them (null: it is none) */
    async type(text, likely = null, others = [], late = 0, ms = LETTER_MS) {
      if (likely) { pf.typedBeside?.(name(likely), others.map(name)); for (const tf of tfs) pf.tailAhead(name(likely), tf, { ...o, lane: 'guess' }) }
      const is = () => { for (const tf of tfs) pf.tailAhead(name(text), tf, { ...o, lane: 'typed' }) }
      if (late) setTimeout(is, late); else if (late === 0) is()
      for (let i = 0; i < ms; i += 5) { await run(5); count() }
    },
    /** Enter: the switch pins its copy (`decided`: it is shown in the press's own task, and says only which ticker it is) and mounts its
     *  charts (hooks/useSymbolHandoff). The current candle is there on [5m, 1h]? */
    press(s, decided = false) {
      if (decided) pf.switchedTo?.(name(s)); else for (const tf of tfs) pf.pinForSwitch(name(s), tf, o)
      const next = charts(s)
      for (const off of shown) off()
      shown = next
      return tfs.map((tf) => stream.getStatus(name(s), tf, session).delivering)
    },
    run,
    /** the mouse goes over `rows`, `each` ms on every one but the last, where it stays `stay` ms and clicks (`hold` ms of button) */
    async mouse(rows, { each = 30, stay = 60, hold = 90, near = true } = {}) {
      const at = (i) => rows[i] && name(rows[i])
      for (let i = 0; i < rows.length; i++) {
        const last = i === rows.length - 1, ms = last ? stay : each, was = es.length
        for (let t = 5; t <= ms; t += 5) {
          await run(5); count()
          if (near && t === 40) pf.rowsNear(at(i), [at(i + 1), at(i - 1), at(i + 2), at(i - 2)].filter(Boolean), tfs, o)
          if (t === 120) for (const tf of tfs) pf.liveAhead(at(i), tf, { ...o, lane: 'hover' })
        }
        if (!last) continue
        for (const tf of tfs) pf.liveAhead(at(i), tf, { ...o, lane: 'hover' })         // (the button goes down: its bars are asked for at once)
        for (let t = 0; t < hold; t += 5) { await run(5); count() }
        this.opened4 = es.length - was
      }
    },
    /** the pointer rests on a list row of `s` */
    hover(s) { for (const tf of tfs) pf.liveAhead(name(s), tf, { ...o, lane: 'hover' }) },
    /** their copies are in the store, as after a click on each earlier */
    async opened(...syms) {
      for (const tf of tfs) pf.prefetchBarsToIDB(syms.map(name), tf, { immediate: true, showExtended: ext, warmers: false })
      await server.drain(); await run(50)
      return syms.every((s) => store.peek(pf.keyFor(name(s), '5', o))?.bars?.length > 0)
    },
    connections: () => ({ most, reopened }),
    /** the stream says something of `s` on every connection that carries it: how many did, and what of it reached the page? */
    async says(s) {
      heard = 0
      const rows = () => tfs.map((tf) => { const e = store.peek(pf.keyFor(name(s), tf, o)); return JSON.stringify([e?.bars?.slice(-2), e?.developing]) }), was = rows()
      const on = open().filter((e) => e.pairs.some((p) => p.startsWith(name(s) + ':')))
      for (const e of on) for (const p of e.pairs) {
        const [sym, tf] = p.split(':')
        if (sym === name(s)) for (const fn of e.on.bar || []) fn({ data: JSON.stringify({ sym, tf, bar: { t: Math.floor(Date.now() / (tf * 60_000)) * tf * 60_000, o: 7, h: 9, l: 7, c: 8, v: 9 } }) })
      }
      await run(20)
      return { connections: on.length, charts: heard, store: rows().filter((x, i) => x !== was[i]).length, prices: priced.filter((x) => String(x?.sym ?? x).includes(name(s))).length, delivering: tfs.some((tf) => stream.getStatus(name(s), tf, session).delivering) }
    },
    end() { for (const off of shown) off(); store.dispose?.() },
  }
}

describe.each([['extended hours', true], ['regular hours', false]])('typed letter by letter, %s', (_, ext) => {
  it('B1, B2 (red first) BA, which BAC extends: live before Enter, and no letter opens the page\'s own connection again', async () => {
    const b = await board(ext)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
    expect(b.connections()).toEqual({ most: ext ? 2 : 1, reopened: 0 })
    expect(b.press('BA')).toEqual([true, true])
    await b.run(1500)
    expect(open().map((e) => e.pairs.length).reduce((x, y) => x + y, 0), 'its two charts, once each').toBe(2)
    b.end()
  })

  it('B3 (red first) ...its own ticker told 40 ms after the likeliest name', async () => {
    const b = await board(ext)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'], 40); await b.run(30)
    expect(b.press('BA')).toEqual([true, true])
    b.end()
  })

  it('B4 the likelier one itself: BAC, typed through BA', async () => {
    const b = await board(ext)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA']); await b.type('BAC', 'BAC')
    expect(b.press('BAC')).toEqual([true, true])
    expect(b.connections()).toEqual({ most: ext ? 2 : 1, reopened: 0 })
    b.end()
  })

  it('B5 (red first) two of them right after each other: BA, then MET 0.4 s later', async () => {
    const b = await board(ext)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
    expect(b.press('BA')).toEqual([true, true])
    await b.run(400)
    await b.type('M'); await b.type('ME', 'META', ['MET', 'MELI']); await b.type('MET', 'META', ['MET'])
    expect(b.press('MET')).toEqual([true, true])
    b.end()
  })

  it('B7 (red first in regular hours) four letters that each ask for something new, typed slowly: PAYC', async () => {
    const b = await board(ext)
    await b.type('P', null, [], 0, 250); await b.type('PA', 'PANW', ['PATH', 'PAYX'], null, 250)
    await b.type('PAY', 'PAYX', ['PAY', 'PAYC'], 0, 250); await b.type('PAYC', 'PAYC', [], 0, 250)
    expect(b.press('PAYC')).toEqual([true, true])
    expect(b.connections().reopened).toBe(0)
    b.end()
  })

  it('B9 (red first in extended hours) a letter that is a ticker, then a text that is none: QQQ and SPY\'s kind, typed fast', async () => {
    const b = await board(ext)
    await b.type('Q', null, [], 0, 100); await b.type('QQ', 'QQQ', ['QQQM', 'QQQX'], null, 100); await b.type('QQQ', 'QQQ', ['QQQM', 'QQQX'], 0, 100)
    expect(b.press('QQQ')).toEqual([true, true])
    expect(b.connections()).toEqual({ most: ext ? 2 : 1, reopened: 0 })
    b.end()
  })

  it.each(['ROW', 'NVO'])('B10 (red first in extended hours) the pointer rested on a list row a second before: %s', async (row) => {
    const b = await board(ext)
    b.hover(row); await b.run(1000)                             // (NVO: one of the names the text may be, and it must not keep the room for itself)
    await b.type('N', null, [], null); await b.type('NV', 'NVDA', ['NVO', 'NVT'], null); await b.type('NVD', 'NVDA', ['NVD', 'NVDD'], 0); await b.type('NVDA', 'NVDA', [], 0)
    expect(b.press('NVDA')).toEqual([true, true])
    expect(b.connections()).toEqual({ most: 2, reopened: 0 })   // (in regular hours the row's own stays beside the text's)
    b.end()
  })

  it.each([['a click on it', 0], ['...clicked, a key down, a key up again to it', 1]])('B12 CONTROL the row under the pointer, the charts gone from it by a key: %s', async (_, clicked) => {
    const b = await board(ext)
    b.hover('ROW'); await b.run(600)
    if (clicked) { expect(b.press('ROW', true)).toEqual([true, true]); await b.run(500) }
    expect(b.press('NEXT', true), 'NON-VACUITY: nobody asked for this one').toEqual([false, false])
    await b.run(700)
    expect(b.press('ROW', true)).toEqual([true, true])
    b.end()
  })

  it('B11 (red first in extended hours) shown in the press\'s own task, then a click on a list row: the names not chosen have left', async () => {
    const b = await board(ext)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
    expect(b.press('BA', true)).toEqual([true, true])
    await b.run(1200)
    b.hover('ROW'); await b.run(170)                            // (its live price asked at 120 ms on the row; the click 170 ms later)
    expect(b.press('ROW', true)).toEqual([true, true])
    b.end()
  })

  // (a row that takes one connection: in extended hours without a 1h chart beside the other)
  const list = () => board(ext, ext ? ['5', '15'] : ['5', '60'])
  it('M1 (red first) a member\'s click on a list row: the current candle is there', async () => {
    const b = await list()
    await b.mouse(['AAA', 'BBB', 'CCC', 'DDD', 'EEE'], { stay: 100, hold: 90 })
    expect(b.press('EEE')).toEqual([true, true])
    expect(b.connections()).toEqual({ most: 1, reopened: 0 })
    const w = await list()                                  // (without: asked for at the button, 90 ms before the click)
    await w.mouse(['AAA', 'BBB', 'CCC', 'DDD', 'EEE'], { stay: 100, hold: 90, near: false })
    expect(w.press('EEE'), 'NON-VACUITY').toEqual([false, false])
    b.end(); w.end()
  })

  it('M2 (red first) the row beside the one the mouse slowed down on: there already, with nothing opened for it', async () => {
    const b = await list()
    await b.mouse(['AAA', 'BBB', 'CCC'], { each: 100 })
    expect(b.opened4, 'the last row\'s own').toBe(0)
    expect(b.press('CCC')).toEqual([true, true])
    b.end()
  })

  it('M3 a mouse drawn slowly over thirty rows, then a click: never later than without', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `R${i}X`)
    for (const near of [true, false]) {
      const b = await list()
      await b.mouse(rows, { each: 50, stay: 200, hold: 90, near })
      expect(b.press('R29X'), `rows near: ${near}`).toEqual([true, true])
      expect(b.connections().reopened).toBe(0)
      b.end()
    }
  })

  it('M4 (red first) one click after another, six rows apart, each shown in its own press: every current candle is there', async () => {
    const b = await list(), rows = Array.from({ length: 40 }, (_, i) => `R${i}Y`)
    for (let i = 0; i < 5; i++) {
      await b.mouse(rows.slice(i * 6, i * 6 + 7), { each: 25, stay: 130, hold: 80 })
      expect(b.press(rows[i * 6 + 6], true), `click ${i + 1}`).toEqual([true, true])
      await b.run(700)
    }
    expect(b.connections().reopened).toBe(0)
    b.end()
  })

  it('M5 CONTROL a row that takes both connections (5m and 1h in extended hours): as without `rowsNear`, one by one', async () => {
    const runs = []
    for (const near of [true, false]) {
      const b = await board(true), n = es.length, t0 = Date.now()
      await b.mouse(['AAA', 'BBB', 'CCC', 'DDD'], { each: 90, stay: 200, hold: 90, near })
      const seen = [b.press('DDD', true)]
      await b.run(300)
      await b.mouse(['EEE', 'FFF'], { each: 130, stay: 130, hold: 80, near })
      seen.push(b.press('FFF', true))
      await b.run(300); await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
      seen.push(b.press('BA', true))
      runs.push([seen, es.slice(n).map((e) => [e.at - t0, e.pairs.map((p) => p.replace(/..:/, ':')).join()])])
      b.end()
    }
    expect(runs[0]).toEqual(runs[1])
    expect(runs[0][1].length, 'NON-VACUITY').toBeGreaterThan(4)
  })

  it('B8 the names not chosen: nothing the stream still says of them after the press reaches the page', async () => {
    const b = await board(ext)
    expect(await b.opened('BA', 'BAC', 'BABA')).toBe(true)
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
    expect(b.press('BA')).toEqual([true, true])
    const chosen = await b.says('BA')
    expect([chosen.charts > 0, chosen.store, chosen.prices > 0, chosen.delivering], 'NON-VACUITY: the chosen one reaches all of them').toEqual([true, 2, true, true])
    for (const s of ['BAC', 'BABA']) expect(await b.says(s), s).toEqual({ connections: ext ? 2 : 1, charts: 0, store: 0, prices: 0, delivering: false })
    await b.run(1500)
    expect(open().some((e) => e.pairs.some((p) => p.startsWith('BAC'))), 'and soon no connection carries them').toBe(false)
    b.end()
  })

  it('B6 CONTROL the switch off: nothing is asked before the press', async () => {
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const b = await board(ext), n = es.length
    await b.type('B'); await b.type('BA', 'BAC', ['BA', 'BABA'])
    expect(es.length).toBe(n)
    expect(b.press('BA')).toEqual([false, false])
    b.end()
  })
})
