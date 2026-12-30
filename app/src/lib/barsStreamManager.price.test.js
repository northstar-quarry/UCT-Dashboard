// ⭐ (2026-12-30, the live page before the open: the price in a new chart's header came 0.5-1.1 s after the switch, its 1m pair being asked
// once the switch had settled) A TICKER'S PRICE IS IN EVERY PAIR OF IT (barsStreamManager `_priceIn`), and a reader with `onPrice` is told it:
//   P1  (red first) the newest one known the moment it subscribes, with its minute and the time it came
//   P2  (red first) then each one the ticker's other pairs bring; nothing for another ticker's reader
//   P3  (red first) until its own pair has sent a running candle: from there its own alone
//   P4  ⛔ never from a closed candle, nor from the 1h candle of the regular session (it stands still before the open and after the
//       close); the 1h candle of extended hours tells it
//   P5  ⛔ never back to an older trade: each pair hands its candles on at its own pace; the candle a connection starts with has no
//       revision of the server: it is the current one
//   P6  nothing is remembered of a ticker nobody has any more, nor told with the push feed killed
//   P7  CONTROL a chart is told its own pair's candles alone
//   P8  ⛔ never from a candle whose time is over, at any change of session (04:00, 09:30, 16:00, 20:00 New York, a half day's 13:00) nor
//       for a ticker without a trade yet today: the first candle of a connection is its newest, whenever that was; the next one tells it
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as bars from './barsStreamManager'

vi.mock('../utils/afterPaint', async (original) => ({ ...(await original()), afterPaint: (fn) => { fn(); return () => false } }))

const T0 = Date.UTC(2026, 11, 30, 13, 3, 20), MIN = T0 - 20_000, M5 = MIN - 180_000      // 8:03:20 ET, before the open
let es = []
class MockES {
  constructor(url) { Object.assign(this, { url, on: {}, closed: false }); es.push(this) }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn) }
  close() { this.closed = true }
  open() { this.onopen?.() }
  bar(sym, tf, t, c, { final = false, rev = Date.now() } = {}) { for (const fn of this.on.bar || []) fn({ data: JSON.stringify({ sym, tf, rev, bar: { t, o: 1, h: 9, l: 1, c, v: 1, ...(final ? { final: true } : {}) } }) }) }
}
const tick = (ms) => vi.advanceTimersByTime(ms)
/** A chart about to be opened: its pair, on a connection of its own. Returns { es, off }. */
function typed(sym, tf = '5', session) {
  const off = bars.subscribe(sym, tf, { soon: true, early: true, session }); tick(60)
  es.at(-1).open()
  return { es: es.at(-1), off }
}
/** The header of `sym`: what it was told. */
function header(sym) {
  const said = [], own = []
  const off = bars.subscribe(sym, '1', { onBar: (d) => own.push(d.bar.c), onPrice: (bar, at) => said.push([bar.c, bar.t, at]) })
  return { said, own, off, prices: () => said.map(([c]) => c) }
}
let real
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0); es = []; real = globalThis.EventSource; globalThis.EventSource = MockES; bars._resetForTests()
  bars.subscribe('SPY', '5', { soon: true }); tick(2500); es[0].open(); tick(2500)
})
afterEach(() => { bars._resetForTests(); globalThis.EventSource = real; vi.useRealTimers(); localStorage.removeItem('uct.barsPool.disabled') })

describe('the price of a ticker whose chart is on the stream', () => {
  it('P1 (red first) the newest one known, the moment a header asks', () => {
    const c = typed('BA')
    c.es.bar('BA', '5', M5, 214.1); tick(200)
    const at = Date.now(); c.es.bar('BA', '5', M5, 214.2); tick(700)
    expect(header('ba').said).toEqual([[214.2, MIN, at]])
    expect(header('MS').said, 'another ticker').toEqual([])
  })
  it('P2 (red first) then each one its other pairs bring', () => {
    const c = typed('BA'), h = header('BA'), other = header('MS')
    tick(100)
    c.es.bar('BA', '5', M5, 214.1); tick(100); c.es.bar('BA', '5', M5, 214.3); tick(100)
    expect([h.prices(), h.own, other.said]).toEqual([[214.1, 214.3], [], []])
  })
  it('P3 (red first) until its own pair has sent a running candle', () => {
    const c = typed('BA'), h = header('BA')
    c.es.bar('BA', '5', M5, 214.1); tick(1000)
    const page = es.at(-1); page.open()
    page.bar('BA', '1', MIN - 60_000, 213, { final: true }); tick(50)
    page.bar('BA', '5', M5, 214.4); tick(50)
    expect([h.prices(), h.own], 'a closed minute is not its price').toEqual([[214.1, 214.4], [213]])
    page.bar('BA', '1', MIN, 214.5); tick(50); page.bar('BA', '5', M5, 214.6); tick(50)
    expect([h.prices(), h.own]).toEqual([[214.1, 214.4], [213, 214.5]])
  })
  it('P4 never from a closed candle, nor from the 1h candle of the regular session', () => {
    const c = typed('BA', '60')
    c.es.bar('BA', '60', M5, 210); tick(50)
    const f = typed('BA', '5')
    f.es.bar('BA', '5', M5, 211, { final: true }); tick(50)      // (by a clock that runs behind its time is not over)
    const h = header('BA')
    expect(h.said).toEqual([])
    const x = typed('BA', '60', 'eth')
    x.es.bar('BA', '60', M5, 214.2); tick(50)
    expect(h.prices(), 'the 1h candle of extended hours').toEqual([214.2])
  })
  it('P5 never back to an older trade', () => {
    const c = typed('BA'), h = header('BA')
    c.es.bar('BA', '5', M5, 214.3, { rev: T0 + 900 }); tick(50)
    c.es.bar('BA', '15', M5, 214.1, { rev: T0 + 700 }); tick(50)
    c.es.bar('BA', '15', M5, 214.4, { rev: T0 + 950 }); tick(50)
    expect(h.prices()).toEqual([214.3, 214.4])
    c.es.bar('BA', '30', M5, 214.5, { rev: null }); tick(50); c.es.bar('BA', '5', M5, 214.6, { rev: T0 + 960 }); tick(50)
    expect(h.said.slice(2).map(([p, t]) => [p, t])).toEqual([[214.5, MIN], [214.6, MIN]])
  })
  it('P6 nothing is remembered once nobody has the ticker, and nothing told with the feed killed', () => {
    const c = typed('BA')
    c.es.bar('BA', '5', M5, 214.1); tick(50); c.off()
    expect(header('BA').said).toEqual([])
    const d = typed('MS')
    d.es.bar('MS', '5', M5, 180); tick(50)
    localStorage.setItem('uct.barsPool.disabled', '1')
    expect(header('MS').said).toEqual([])
  })
  it('P7 CONTROL a chart is told its own pair\'s candles alone', () => {
    const c = typed('BA'), got = []
    bars.subscribe('BA', '15', { soon: true, onBar: (d) => got.push(d.bar.c) })
    c.es.bar('BA', '5', M5, 214.1); tick(50); c.es.bar('BA', '15', M5, 214.2); tick(50)
    expect(got).toEqual([214.2])
  })
  // (New York is UTC-5 here; the last trade's 5-minute candle, still marked running: no trade came after it)
  it.each([
    ['04:00, no trade yet today', '2026-12-30T09:00:10Z', '2026-12-30T00:55:00Z'],
    ['09:30', '2026-12-30T14:30:02Z', '2026-12-30T14:25:00Z'],
    ['16:00', '2026-12-30T21:00:02Z', '2026-12-30T20:55:00Z'],
    ['20:00', '2026-12-31T01:00:02Z', '2026-12-31T00:55:00Z'],
    ['13:00 on a half day', '2026-12-24T18:00:02Z', '2026-12-24T17:55:00Z'],
  ])('P8 never from a candle whose time is over: %s', (_, now, over) => {
    vi.setSystemTime(Date.parse(now))
    const c = typed('BA'), h = header('BA'), t = Date.parse(over)
    c.es.bar('BA', '5', t, 213.9, { rev: null }); tick(50)
    expect(h.said).toEqual([])
    const next = Math.floor(Date.now() / 300_000) * 300_000
    c.es.bar('BA', '5', next, 214.2); tick(50)
    expect(h.prices(), 'the first trade of the running candle').toEqual([214.2])
  })
})
