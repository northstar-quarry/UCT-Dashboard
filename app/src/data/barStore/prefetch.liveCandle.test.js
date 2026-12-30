// (2026-12-30) prefetch `liveCandle`: where a chart stands with its running candle, for the members' number "the picture and its current
// candle" (lib/switchSpeed `live`). With the page's real connections (lib/barsStreamManager) and a server that takes 180 ms to open one.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { fakeCandle, fakePrices } from './testing/fakeFeeds'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { installSymbolIds } from './types'
import { LIVE_STATE } from '../../lib/switchSpeed'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { INDICES_PRESET } from '../../components/chart/symbolSearchModel'
import * as stream from '../../lib/barsStreamManager'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const noted = vi.hoisted(() => [])
vi.mock('../deviceStore/extHours', async (original) => { const real = await original(); return { ...real, noteChartSession: (key, ext) => { noted.push(key); return real.noteChartSession(key, ext) } } })
vi.mock('../../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const NOW = (OPEN + 32 * 60 + 20) * 1000                       // Tue 10:02:20 ET: both sessions run
const PRE = (OPEN - 60 * 60) * 1000                            // Tue 8:30 ET: the extended session alone
const NIGHT = (OPEN + 11 * 3600 + 30 * 60) * 1000              // Tue 21:00 ET: none does
const OPENS_MS = 180
let es = [], quiet = false, tradeMs = null, answers = 'ok'
class FakeES {
  constructor(url) {
    const q = new URL(url, 'http://x').searchParams
    Object.assign(this, { pairs: q.get('bars').split(','), session: q.get('session') || 'rth', on: {}, closed: false })
    es.push(this)
    setTimeout(() => { if (!this.closed) { this.onopen?.({}); if (!quiet) for (const p of this.pairs) this.say(p) } }, OPENS_MS)
  }
  say(p, prices = { o: 10, h: 12, l: 1, c: 2 }) {
    const [sym, tf] = p.split(':'), t = Math.floor(Date.now() / (tf * 60_000)) * tf * 60_000
    for (const fn of this.on.bar || []) fn({ data: JSON.stringify({ sym, tf, rev: Date.now(), bar: { t, ...prices, v: 500, trade_ts: tradeMs ?? Date.now() - 1000 } }) })
  }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
  close() { this.closed = true }
}
let server, real
beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  es = []; quiet = false; tradeMs = null; answers = 'ok'; real = globalThis.EventSource; globalThis.EventSource = FakeES
  localStorage.setItem('uct.barsHistory.enabled', '0')
  stream._resetForTests(); server = installFakeBarsServer({ modeFor: () => answers })
})
afterEach(async () => { await server.drain(); stream._resetForTests(); globalThis.EventSource = real; vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled') })

let nth = 0
/** what the pool was told with each question of a status: `look` */
const questions = []
function page({ ext = false, push = true, sym = null } = {}) {
  const store = createBarStore({ stream: { ...stream, getStatus: (...a) => { questions.push(a[3]); return stream.getStatus(...a) } }, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => push, history: null, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => ext, visible: () => true })
  if (!sym) sym = `LC${String.fromCharCode(65 + nth++)}`
  return {
    pf, sym, run: (ms) => vi.advanceTimersByTimeAsync(ms),
    show: (tf = '5', showExtended = ext) => store.subscribe(pf.keyFor(sym, tf, { showExtended }), () => {}, { session: showExtended ? 'eth' : 'rth', shown: true }),
    at: (tf = '5', o = {}) => pf.liveCandle(sym, tf, { showExtended: ext, ago: 0, ...o }),
  }
}
const { NOBODY, ASKED, OPEN: OPENED, THERE, AFTER } = LIVE_STATE

describe('where a chart stands with its running candle', () => {
  it.each([['5', false], ['1', true], ['60', false], ['60', true], ['65', false]])('%s, extended %s: nobody, asked, there; closed: nobody', async (tf, ext) => {
    const p = page({ ext })
    expect(p.at(tf)).toBe(NOBODY)
    const off = p.show(tf)
    expect(p.at(tf)).toBe(ASKED)
    await p.run(20); await server.drain(); await p.run(120)
    expect(p.at(tf), 'its bars are here, its connection is not').toBe(ASKED)
    await p.run(200)
    expect(p.at(tf)).toBe(THERE)
    expect(es.find((e) => e.pairs.some((x) => x.startsWith(p.sym))).session).toBe(tf === '60' && ext ? 'eth' : 'rth')
    off()
    expect(p.at(tf)).toBe(NOBODY)
  })

  it('open and nothing traded; then the first trade, which came after the press', async () => {
    quiet = true; answers = 'closed'   // (nor has the server's answer a candle for now)
    const p = page(), off = p.show()
    await p.run(20); await server.drain(); await p.run(400)
    questions.length = 0
    expect(p.at()).toBe(OPENED)
    expect([questions.length > 0, questions.every((look) => look === true)], 'the pool keeps nothing of these').toEqual([true, true])
    await p.run(3000)
    tradeMs = Date.now() - 40
    es[0].say(`${p.sym}:5`, { o: 10, h: 10, l: 10, c: 10 })
    expect(p.at('5', { ago: 3400 }), 'pressed before that trade').toBe(AFTER)
    expect(p.at('5', { ago: 10 }), 'pressed after it').toBe(THERE)
    off()
    expect(p.at('5', { ago: 3400 }), 'closed, whatever its copy holds').toBe(NOBODY)
  })

  // (⛔ the server's way with a ticker nobody else shows: it waits for the next trade, a second more, and sends the whole candle so far)
  it.each([['up and down, back where it opened', { o: 10, h: 12, l: 9, c: 10 }], ['one tick up', { o: 10, h: 10.01, l: 10, c: 10.01 }]])(
    'its first candle comes late, by a trade made after the press, and had traded before (%s): it is late, not new', async (_, prices) => {
      quiet = true; answers = 'closed'
      const p = page(), off = p.show()
      await p.run(20); await server.drain(); await p.run(2400)
      expect(p.at('5', { ago: 2400 })).toBe(OPENED)
      tradeMs = Date.now() - 40
      es[0].say(`${p.sym}:5`, prices)
      expect(p.at('5', { ago: 2400 })).toBe(THERE)
      off()
    })

  it('the candle came before the chart\'s bars: it waits for them, and is not there until they are', async () => {
    const p = page(), off = p.show()
    await p.run(400)
    expect(es[0].closed).toBe(false)
    expect(p.at(), 'on its connection, held back').toBe(OPENED)
    await server.drain(); await p.run(20)
    expect(p.at()).toBe(THERE)
    off()
  })

  it('CONTROL none to wait for: a daily chart, a past date, no session running for its hours, the push feed off', async () => {
    const p = page(), offs = [p.show(), p.show('D')]
    await p.run(20); await server.drain(); await p.run(400)
    expect(p.at()).toBe(THERE)
    expect(p.at('D')).toBeNull()
    expect(p.at('5', { viewWindow: viewWindowOfDate('2026-06-10', '5') })).toBeNull()
    vi.setSystemTime(PRE)
    expect([p.at('5', { showExtended: false }), p.at('5', { showExtended: true }) === null]).toEqual([null, false])
    vi.setSystemTime(NIGHT)
    expect([p.at('5', { showExtended: false }), p.at('5', { showExtended: true })]).toEqual([null, null])
    vi.setSystemTime(NOW)
    for (const off of offs) off()
    const q = page({ push: false }), off = q.show()
    expect(q.at()).toBeNull()
    off()
  })

  it.each([['a currency pair', 'BTCUSD'], ['a ratio', 'QQQ/SPY'], ['a breadth series', 'NSAD'], ...INDICES_PRESET.map((x) => ['an index', x.ticker])])('CONTROL %s (%s): no stock stream carries it', (_, sym) => {
    installSymbolIds({ isBreadth: (s) => s === 'NSAD' })
    try { expect([page({ sym }).at(), page().at()], 'it, and a stock').toEqual([null, NOBODY]) } finally { installSymbolIds() }
  })

  it('it leaves nothing behind: no chart\'s session is noted, the store and the stream are asked for nothing', async () => {
    /** What a page asked for and noted in the 1.5 s after its chart had its candle, looked at or not. */
    const after = async (looks) => {
      const p = page({ ext: true }), off = p.show('60')
      await p.run(20); await server.drain(); await p.run(400)
      const [calls, streams] = [server.calls.length, es.length]
      noted.length = 0
      if (looks) {
        questions.length = 0
        expect(p.at('60')).toBe(THERE)
        expect([...new Set(questions)], 'the pool keeps nothing of these').toEqual([true])
        for (const tf of ['1', '5', '60', 'D']) for (const showExtended of [true, false]) p.at(tf, { showExtended })
      }
      await p.run(1500)
      const got = { asked: server.calls.slice(calls).map((c) => c.url.replace(p.sym, '')), streams: es.length - streams, noted: noted.length }
      off()
      return { got, p }
    }
    const { got } = await after(true), twin = await after(false)
    expect(got).toEqual(twin.got)
    expect(got.noted).toBe(0)
    // CONTROL naming the key the chart's way notes it
    twin.p.pf.keyFor(twin.p.sym, '5', { showExtended: true })
    expect(noted).toHaveLength(1)
  })
})
