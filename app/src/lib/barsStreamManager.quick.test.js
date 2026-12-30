// ⚡ A CHART'S OWN PAIR NEVER WAITS FOR THE OTHERS TO SETTLE (2026-12-29, a member: "every time i switch to new chart on
// intraday timeframe there is a little lag in loading the current price and correct current candle").
//
// The hidden charts share the pool, and each of their changes started its 400 ms wait again: on production the chart on
// screen had its pair asked ~600 ms after the press (cloud run 52572876659; why and the numbers: streamRebuildDelay.js
// QUICK_*). Now a chart's pair that no connection carries gets a small one of its own, beside the open one:
//   Q1  (red first) it is asked REBUILD_GATHER_MS after the press, whatever the hidden charts change meanwhile
//   Q2  the open connection is not touched: its charts miss no frame
//   Q3  the quiet regroups everything into ONE connection, with every pair on it
//   Q4  THE BOUND: a held arrow key opens at most QUICK_MAX_SHOWN in any QUICK_WINDOW_MS, never one per row, and never
//       more than QUICK_MAX_EXTRA beside the page's own; when it stops, the row on screen is on the wire within the old debounce
//   Q5  hidden charts alone stop at QUICK_MAX, and leave room for the chart on screen
//   Q6  a connection nobody holds a pair of any more (a typed prefix's) stays while there is room, and closes to make some;
//       Q6b so a member who goes back to the last chart finds its candle live, and nothing is asked
//   Q7  no room for one more: a hidden chart waits for the quiet, a chart on screen regroups the pool at once;
//       Q7b but once in QUICK_WINDOW_MS: each regroup takes the page's other charts off the stream for a connect
//   Q8  a browser on HTTP/1 never gets a second connection
//   Q9  while a connection is failing nothing is asked faster than before; Q9b nor when a server never answers; Q9c a quick
//       connection whose first try fails does not hold its chart for the backoff: the quiet asks again, as ever; Q9d a kept
//       one waits its backoff out like the page's own
//   Q10 rows ahead, plain subscribers and a pair already carried change nothing
//   Q11 a row ahead that never delivered is asked again when its chart is on screen; one that delivers is not
//   Q12 a 60m extended-hours pair gets its own session's connection
//   Q13 a whole switch arms at most two timers and clears one
//   Q14 the kill switch opens nothing
//   Q15 (red first) ⛔ never in a press's own frame: due before the press has painted, it waits for the paint
//   Q16 a hidden page draws no frames: at once; Q17 no frame comes: MAX_WAIT_MS at most
//   Q18 the quiet comes first: the regroup carries the pair, and the waiting one opens nothing
//   Q19 a press during a hidden chart's wait starts its own gather, and both go together after the press has painted
//   Q20 a board with a 60m chart in extended hours needs two connections: a switch gets its two beside them, never a fifth
//   Q21 a pair on two connections (a row ahead the server refused, and its chart's own): its own one decides
//   Q22 a page of more than MAX_BARS_PAIRS pairs still gets its quick connection
//   Q23 (red first) room for one connection when the press needs two: the pool regroups, never one too many
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { REBUILD_GATHER_MS, QUICK_MAX, QUICK_MAX_SHOWN, QUICK_WINDOW_MS, quickLeft } from './streamRebuildDelay'
import * as bars from './barsStreamManager'
import { MAX_WAIT_MS } from '../utils/afterPaint'

// the next frame is painted at once, so a time below is the pool's own (Q15-Q19 wait for real frames)
const paintRule = vi.hoisted(() => ({ real: false }))
vi.mock('../utils/afterPaint', async (original) => {
  const m = await original()
  return { ...m, afterPaint: (fn) => { if (paintRule.real) return m.afterPaint(fn); fn(); return () => false } }
})

class MockES {
  static all = []
  static answers = null                                        // ms after which a connection opens by itself (null: never)
  constructor(url) {
    this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false; this.at = Date.now()
    MockES.all.push(this)
    if (MockES.answers != null) setTimeout(() => { if (!this.closed) this._open() }, MockES.answers)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _open() { this.onopen?.() }
  _emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
  _error() { this.onerror?.() }
}
// the page's connections: an older one that goes on until the new one delivers is not among them (barsStreamManager.overlap.test.js)
const live = () => MockES.all.filter((e) => !e.closed && !bars._getRetiring().some((b) => b.es === e))
const pairs = (es) => { const p = new URL(es.url, 'http://x').searchParams; return [...(p.get('bars') || '').split(','), ...(p.get('ahead') || '').split(',')].filter(Boolean) }
const carrying = (pair) => MockES.all.filter((e) => pairs(e).includes(pair))
const frame = (sym, tf, t, c = 1) => ({ sym, tf, bar: { t, o: 1, h: 1, l: 1, c, v: 1 } })
const tick = (ms) => vi.advanceTimersByTime(ms)

/** A chart's subscription, as data/barStore/liveFeed makes it. `shown`: it is on screen. Returns its unsubscribe. */
function chart(sym, tf = '5', { shown = false, session, onBar } = {}) {
  const off = bars.subscribe(sym, tf, { soon: true, session, onBar })
  if (shown) bars.want(sym, tf, session)
  return off
}
/** One settled connection carrying `SPY:5` (a chart on screen), and a pool that has just been busy. */
function settled({ onBar } = {}) {
  const off = chart('SPY', '5', { shown: true, onBar })
  tick(REBUILD_GATHER_MS + 1)
  expect(live().length).toBe(1)
  live()[0]._open()
  live()[0]._emit('bar', frame('SPY', '5', 1000))
  tick(150)                                                    // the pool connected a moment ago: a change now is "busy"
  return { off, main: live()[0] }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  MockES.all = []
  MockES.answers = null
  globalThis.EventSource = MockES
  paintRule.real = false
  try { localStorage.removeItem('uct.barsPool.disabled') } catch { /* ignore */ }
  bars._resetForTests()
})
afterEach(() => { bars._resetForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe("a chart's own pair, at once", () => {
  it('Q1 (red first) the chart on screen is asked at the gather, whatever the hidden charts change meanwhile', () => {
    settled()
    const t0 = Date.now()
    chart('TSLA', '5', { shown: true })                        // the press
    for (const [ms, sym, tf] of [[20, 'TSLA', '1'], [130, 'TSLA', '15'], [100, 'NVDA', '5'], [200, 'NVDA', '60'], [300, 'AMD', '5']]) {
      tick(ms); chart(sym, tf)                                 // the hidden charts move on to their next targets
    }
    const asked = carrying('TSLA:5')
    expect(asked.length, 'the pair was not asked at all while the hidden charts were moving').toBeGreaterThan(0)
    expect(asked[0].at - t0).toBe(REBUILD_GATHER_MS)
  })

  it('Q1b a hidden chart\'s pair is asked at the gather too, so its candle is there when it is shown', () => {
    settled()
    const t0 = Date.now()
    chart('TSLA', '5')                                         // the last typed letter; the Enter comes later
    tick(REBUILD_GATHER_MS)
    expect(carrying('TSLA:5').map((e) => e.at - t0)).toEqual([REBUILD_GATHER_MS])
    const n = MockES.all.length
    bars.want('TSLA', '5')                                     // the press: already on the wire
    tick(REBUILD_GATHER_MS * 2)
    expect(MockES.all.length).toBe(n)
  })

  it('Q2 the open connection is not touched, and its charts miss no frame', () => {
    const got = []
    const { main } = settled({ onBar: (d) => got.push(d.bar.c) })
    got.length = 0
    chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    expect(live().length).toBe(2)
    expect(main.closed).toBe(false)
    tick(50)
    main._emit('bar', frame('SPY', '5', 1000, 7))
    expect(got).toEqual([7])
    expect(bars.getStatus('SPY', '5').delivering).toBe(true)
    // the new one delivers for its own chart only once it is open and has sent a developing bar
    expect(bars.getStatus('TSLA', '5')).toMatchObject({ connected: false, delivering: false })
    carrying('TSLA:5')[0]._open()
    carrying('TSLA:5')[0]._emit('bar', frame('TSLA', '5', 1000))
    expect(bars.getStatus('TSLA', '5')).toMatchObject({ connected: true, delivering: true })
  })

  it('Q3 the quiet regroups everything into ONE connection with every pair on it', () => {
    const { main } = settled()
    chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    const small = carrying('TSLA:5')[0]
    expect(pairs(small)).toEqual(['TSLA:5'])
    small._open(); small._emit('bar', frame('TSLA', '5', 1000))
    tick(bars.REBUILD_DEBOUNCE_MS - REBUILD_GATHER_MS - 1)
    expect(live()).toEqual([main, small])                      // not before the quiet
    tick(1)
    expect(live().length).toBe(1)
    const all = live()[0]
    expect(pairs(all).sort()).toEqual(['SPY:5', 'TSLA:5'])
    all._open(); all._emit('bar', frame('SPY', '5', 1000)); all._emit('bar', frame('TSLA', '5', 1000))
    expect(main.closed && small.closed).toBe(true)
    tick(60_000)
    expect(live().length).toBe(1)
  })

  it('Q3b a page with one chart: the switch is one connection, and the quiet opens no second one', () => {
    const { off } = settled()
    const n = MockES.all.length
    off(); chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    expect(live().map(pairs)).toEqual([['SPY:5'], ['TSLA:5']])
    const own = carrying('TSLA:5')[0]
    tick(5000)
    expect(live()).toEqual([own])                              // the regroup keeps it: its candle never stops
    expect(MockES.all.length).toBe(n + 1)
  })

  it('Q4 THE BOUND: a held arrow key opens a few a second, never one per row, and the last row is live soon after it stops', () => {
    MockES.answers = 150
    settled()
    const from = MockES.all.length
    let off = null, most = 0
    const rows = 300                                           // 10 s at 33 ms a row (a keyboard's repeat)
    for (let i = 0; i < rows; i++) {
      off?.(); off = chart('R' + i, '5', { shown: true })
      tick(33)
      most = Math.max(most, live().length)
    }
    const at = MockES.all.slice(from).map((e) => e.at)
    for (const t of at) expect(at.filter((x) => x >= t && x < t + QUICK_WINDOW_MS).length, 'opened in one window').toBeLessThanOrEqual(QUICK_MAX_SHOWN)
    expect(at.length).toBeLessThanOrEqual(QUICK_MAX_SHOWN * Math.ceil(rows * 33 / QUICK_WINDOW_MS))
    expect(at.length).toBeGreaterThan(3)                       // (and it does open: the scan is not left dark)
    expect(most).toBeLessThanOrEqual(1 + bars.QUICK_MAX_EXTRA)
    tick(bars.REBUILD_DEBOUNCE_MS)
    expect(live().map((e) => pairs(e)).flat()).toContain('R' + (rows - 1) + ':5')
    expect(live().length).toBe(1)
  })

  it('Q5 hidden charts alone stop at QUICK_MAX in a window, and the chart on screen still goes at once', () => {
    MockES.answers = 150
    settled()
    const from = MockES.all.length
    let off = null
    for (let i = 0; i < 12; i++) { off?.(); off = chart('H' + i, '5'); tick(100) }        // 1.2 s of re-targets, never quiet
    expect(MockES.all.length - from).toBe(QUICK_MAX)
    const t0 = Date.now()
    chart('SEEN', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    expect(carrying('SEEN:5').map((e) => e.at - t0)).toEqual([REBUILD_GATHER_MS])
  })

  it('Q6 a connection nobody holds a pair of any more stays while there is room, and closes to make some', () => {
    const { main } = settled()
    let off = []
    const type = (sym) => { off.forEach((f) => f()); off = [chart(sym, '5'), chart(sym, '60')]; tick(REBUILD_GATHER_MS + 80) }
    type('TS')                                                 // a typed prefix, on two hidden charts
    const prefix = carrying('TS:5')[0]
    expect(pairs(prefix).sort()).toEqual(['TS:5', 'TS:60'])
    type('TSL')
    expect(prefix.closed).toBe(false)
    type('TSLA')
    expect(prefix.closed).toBe(true)
    expect(main.closed).toBe(false)
    expect(live().map((e) => pairs(e).sort())).toEqual([pairs(main), ['TSLA:5', 'TSLA:60']])
  })

  it('Q6c so does the page\'s own, once nobody holds a pair of it: the chart on screen needs no regroup', () => {
    const { off, main } = settled()
    chart('A', '5', { shown: true }); off(); tick(REBUILD_GATHER_MS + 50)
    chart('B', '5', { shown: true }); tick(REBUILD_GATHER_MS + 50)
    expect(live().map(pairs)).toEqual([['SPY:5'], ['A:5'], ['B:5']])
    chart('C', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(main.closed).toBe(true)
    expect(live().map(pairs)).toEqual([['A:5'], ['B:5'], ['C:5']])
  })

  it('Q6b (red first) back to the chart before: its connection is still there, and nothing is asked', () => {
    settled()
    chart('TSLA', '5', { shown: true })(); chart('TSLA', '5', { shown: true })
    const offNvda = [chart('NVDA', '5', { shown: true })]
    tick(REBUILD_GATHER_MS)
    const both = carrying('NVDA:5')[0]
    expect(pairs(both).sort()).toEqual(['NVDA:5', 'TSLA:5'])
    offNvda[0](); chart('AMD', '5', { shown: true }); tick(REBUILD_GATHER_MS + 50)
    const n = MockES.all.length
    const got = []
    chart('NVDA', '5', { shown: true, onBar: (d) => got.push(d.bar.c) })
    tick(REBUILD_GATHER_MS)
    expect(MockES.all.length).toBe(n)
    both._open(); both._emit('bar', frame('NVDA', '5', 1000, 3))
    expect(got).toEqual([3])
  })

  it('Q7 no room for one more: a hidden chart waits for the quiet, a chart on screen regroups the pool at once', () => {
    settled()
    chart('A', '5'); tick(REBUILD_GATHER_MS + 50)
    chart('B', '5'); tick(REBUILD_GATHER_MS + 50)
    expect(live().length).toBe(1 + bars.QUICK_MAX_EXTRA)
    const n = MockES.all.length
    chart('C', '5'); tick(REBUILD_GATHER_MS + 50)
    expect(MockES.all.length, 'a hidden chart opened a fourth').toBe(n)
    chart('D', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(live().length).toBe(1)
    expect(pairs(live()[0]).sort()).toEqual(['A:5', 'B:5', 'C:5', 'D:5', 'SPY:5'])
    expect(MockES.all.length).toBe(n + 1)
  })

  it('Q7b (red first) a full pool is regrouped ahead of the quiet once in a window: the other charts keep their connection', () => {
    MockES.answers = 20
    settled()
    chart('SPY', '60', { shown: true, session: 'eth' }); tick(bars.REBUILD_DEBOUNCE_MS + 50)
    chart('X', '1')(); tick(10)                                // the pool is busy; every press below leaves its pairs to hidden charts
    const press = (sym) => { chart(sym, '60', { shown: true, session: 'eth' }); chart(sym, '5', { shown: true }); tick(REBUILD_GATHER_MS + 50) }
    press('A')
    expect(live().length).toBe(4)
    press('B')                                                 // no room: the pool regroups
    const spy = live()
    expect(spy.map((e) => pairs(e).sort())).toEqual([['A:5', 'B:5', 'SPY:5'], ['A:60', 'B:60', 'SPY:60']])
    press('C')
    expect(live().length).toBe(4)
    press('D')                                                 // no room again
    expect(spy.some((e) => e.closed), 'SPY went off the stream a second time in one window').toBe(false)
    expect(carrying('D:5')).toEqual([])
    tick(bars.REBUILD_DEBOUNCE_MS)                             // the quiet
    expect(live().map((e) => pairs(e).sort())).toEqual([['A:5', 'B:5', 'C:5', 'D:5', 'SPY:5'], ['A:60', 'B:60', 'C:60', 'D:60', 'SPY:60']])
  })

  it('Q8 a browser on HTTP/1 never gets a second connection: the chart on screen regroups the one it has', () => {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) => (type === 'navigation' ? [{ nextHopProtocol: 'http/1.1' }] : []))
    settled()
    chart('A', '5'); tick(REBUILD_GATHER_MS + 50)
    expect(live().map(pairs)).toEqual([['SPY:5']])
    chart('D', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(live().map((e) => pairs(e).sort())).toEqual([['A:5', 'D:5', 'SPY:5']])
  })

  it('Q9 while a connection is failing nothing is asked faster than before', () => {
    const { main } = settled()
    main._error()                                              // its backoff runs (5 s)
    const n = MockES.all.length
    chart('TSLA', '5', { shown: true })
    tick(bars.REBUILD_DEBOUNCE_MS - 1)
    expect(MockES.all.length).toBe(n)
    tick(1)
    expect(MockES.all.length).toBe(n + 1)
    expect(pairs(live()[0]).sort()).toEqual(['SPY:5', 'TSLA:5'])
  })

  it('Q23 (red first) room for one connection when the press needs two (5m, and 60m in extended hours): the pool regroups', () => {
    MockES.answers = 20
    settled()
    chart('SPY', '60', { shown: true, session: 'eth' }); tick(bars.REBUILD_DEBOUNCE_MS + 50)
    chart('X', '1')(); tick(10)                                // the pool is busy
    chart('A', '5'); tick(REBUILD_GATHER_MS + 50)              // the board needs two: one beside them
    expect(live().length).toBe(3)
    chart('B', '60', { shown: true, session: 'eth' }); chart('B', '5', { shown: true }); tick(REBUILD_GATHER_MS + 50)
    expect(live().map((e) => pairs(e).sort())).toEqual([['A:5', 'B:5', 'SPY:5'], ['B:60', 'SPY:60']])
  })

  it('Q9b (red first) a server that takes connections and never answers is asked no faster than before', () => {
    settled()
    const n = MockES.all.length
    chart('A', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(MockES.all.length).toBe(n + 1)                      // it may just be slow
    let off = null, late = 0
    const t0 = Date.now()
    for (let i = 0; i < 20; i++) {                             // 6 s, never quiet
      off?.(); off = chart('S' + i, '5', { shown: true })
      const before = MockES.all.length
      tick(300)
      if (Date.now() - t0 > bars.QUICK_OPEN_MS + 300) late += MockES.all.length - before
    }
    expect(late, 'asked a server that does not answer').toBe(0)
    tick(bars.REBUILD_DEBOUNCE_MS)                             // the quiet asks once, as ever
    expect(live().map(pairs).flat()).toContain('S19:5')
  })

  it('Q9c (red first) a quick connection whose first try fails is asked again with the quiet, not after its backoff', () => {
    const { off } = settled()
    off(); chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    const own = carrying('TSLA:5')[0]
    tick(40); own._error()                                     // refused (the server is full); its backoff runs for 5 s
    tick(bars.REBUILD_DEBOUNCE_MS)
    expect(carrying('TSLA:5').length).toBe(2)
    expect(live()).toEqual([carrying('TSLA:5')[1]])
  })

  it('Q9d once the regroup kept it, it is the page\'s connection like any other: its backoff is waited out', () => {
    const { off } = settled()
    off(); chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    const own = carrying('TSLA:5')[0]
    own._open(); tick(1000)
    expect(live()).toEqual([own])
    own._error()                                               // hours later the server goes away
    bars.subscribe('TSLA', '5', {}); tick(bars.REBUILD_DEBOUNCE_MS * 2)
    expect(carrying('TSLA:5').length).toBe(1)
  })

  it('Q10 control: rows ahead, plain subscribers and a pair already carried change nothing', () => {
    settled()
    const n = MockES.all.length
    bars.want('SPY', '5')                                      // carried
    tick(REBUILD_GATHER_MS * 3)
    expect(MockES.all.length).toBe(n)
    bars.subscribe('ROW', '5', { ahead: true, soon: true })    // a row ahead is never a chart's pair
    bars.subscribe('PLAIN', '5', {})
    tick(bars.REBUILD_DEBOUNCE_MS - 1)
    expect(MockES.all.length).toBe(n)
    tick(1)
    expect(MockES.all.length).toBe(n + 1)
    expect(live().length).toBe(1)
  })

  it('Q11 a row ahead that never delivered is asked again when its chart is on screen; one that delivers is not', () => {
    const { main: first } = settled()
    bars.subscribe('DEAD', '5', { ahead: true })               // (the server may refuse a row ahead: it is then never sent)
    bars.subscribe('LIVE', '5', { ahead: true })
    tick(bars.REBUILD_DEBOUNCE_MS)
    const main = live()[0]
    main._open(); main._emit('bar', frame('SPY', '5', 1000)); main._emit('bar', frame('LIVE', '5', 1000))
    expect(first.closed).toBe(true)
    chart('OTHER', '60'); tick(10)                             // the pool is busy
    const n = MockES.all.length
    chart('LIVE', '5', { shown: true })
    chart('DEAD', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    expect(MockES.all.length).toBe(n + 1)
    expect(pairs(MockES.all.at(-1)).sort()).toEqual(['DEAD:5', 'OTHER:60'])
  })

  it('Q12 a 60m extended-hours pair gets its own session\'s connection', () => {
    settled()
    chart('TSLA', '60', { shown: true, session: 'eth' }); chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    const [eth] = MockES.all.filter((e) => /session=eth/.test(e.url))
    expect(pairs(eth)).toEqual(['TSLA:60'])
    expect(live().filter((e) => e !== eth).map(pairs)).toEqual([['SPY:5'], ['TSLA:5']])
  })

  it('Q20 (red first) a 5m + 60m board in extended hours: each switch gets its two beside the page\'s two, never a fifth', () => {
    MockES.answers = 20
    settled()
    chart('SPY', '60', { shown: true, session: 'eth' }); tick(bars.REBUILD_DEBOUNCE_MS + 50)
    const own = live()
    expect(own.map(pairs)).toEqual([['SPY:5'], ['SPY:60']])
    chart('X', '1')(); tick(10)                                // the pool is busy
    let off = [], n = MockES.all.length
    const press = (sym) => { off.forEach((f) => f()); off = [chart(sym, '60', { shown: true, session: 'eth' }), chart(sym, '5', { shown: true })]; tick(REBUILD_GATHER_MS + 100) }
    press('TSLA')
    expect(MockES.all.slice(n).map(pairs)).toEqual([['TSLA:5'], ['TSLA:60']])
    expect(own.some((e) => e.closed), 'the other charts lost their connection').toBe(false)
    expect(live().length).toBe(4)
    n = MockES.all.length
    press('NVDA')
    expect(MockES.all.slice(n).map(pairs)).toEqual([['NVDA:5'], ['NVDA:60']])
    expect(own.some((e) => e.closed)).toBe(false)
    expect(live().length).toBe(4)
    const kept = [chart('NVDA', '60', { session: 'eth' }), chart('NVDA', '5')]   // still held by hidden charts: nothing to drop
    press('AMD')
    expect(live().length).toBe(2)                              // the pool regroups instead
    expect(live().map((e) => pairs(e).sort())).toEqual([['AMD:5', 'NVDA:5', 'SPY:5'], ['AMD:60', 'NVDA:60', 'SPY:60']])
    kept.forEach((f) => f())
  })

  describe('Q21 a pair on two connections: its chart\'s own one decides', () => {
    /** NVDA is a row ahead the server refused (no frame of it on the page's connection), and its chart's own beside it. */
    function two() {
      const { main: first } = settled()
      bars.subscribe('NVDA', '5', { ahead: true }); tick(bars.REBUILD_DEBOUNCE_MS)
      const main = live()[0]
      main._open(); main._emit('bar', frame('SPY', '5', 1000))
      expect(first.closed).toBe(true)
      tick(150)
      chart('NVDA', '5', { shown: true }); tick(REBUILD_GATHER_MS)
      const own = MockES.all.at(-1)
      expect([pairs(main), pairs(own)]).toEqual([['SPY:5', 'NVDA:5'], ['NVDA:5']])
      return { main, own }
    }
    it('(red first) not connected until its own is, and not delivering once its own fails', () => {
      const { own } = two()
      expect(bars.getStatus('NVDA', '5')).toMatchObject({ connected: false, delivering: false })
      own._open(); own._emit('bar', frame('NVDA', '5', 1000))
      expect(bars.getStatus('NVDA', '5')).toMatchObject({ connected: true, delivering: true })
      own._error()
      expect(bars.getStatus('NVDA', '5').delivering).toBe(false)   // (the price ticks take the candle over)
    })
    it('(red first) still delivering when the other one fails', () => {
      const { main, own } = two()
      own._open(); own._emit('bar', frame('NVDA', '5', 1000))
      main._error()
      expect(bars.getStatus('NVDA', '5').delivering).toBe(true)
    })
  })

  it('Q22 a page of more pairs than one connection takes still gets its quick connection, and never more than two', () => {
    MockES.answers = 20
    settled()
    for (let i = 0; i < bars.MAX_BARS_PAIRS + 5; i++) bars.subscribe('P' + String(i).padStart(2, '0'), '5', {})
    tick(bars.REBUILD_DEBOUNCE_MS + 50)
    const own = live()
    expect(own.length).toBe(2)
    chart('X', '1')(); tick(10)
    for (const s of ['TSLA', 'NVDA', 'AMD']) { chart(s, '5'); tick(REBUILD_GATHER_MS + 50) }
    expect(own.some((e) => e.closed)).toBe(false)
    expect(live().length).toBe(4)
    expect([carrying('TSLA:5').length, carrying('NVDA:5').length, carrying('AMD:5').length]).toEqual([1, 1, 0])
  })

  it('Q13 a whole switch arms at most two timers and clears one', () => {
    const { off } = settled()
    const set = vi.spyOn(globalThis, 'setTimeout'), clear = vi.spyOn(globalThis, 'clearTimeout')
    off()
    for (let i = 0; i < 10; i++) chart('TSLA', String([1, 5, 15, 30, 60][i % 5]), { shown: i % 2 === 0 })
    const armed = set.mock.calls.length, cleared = clear.mock.calls.length
    set.mockRestore(); clear.mockRestore()
    expect(armed).toBeLessThanOrEqual(2)
    expect(cleared).toBeLessThanOrEqual(1)
  })

  it('Q14 the kill switch opens nothing', () => {
    settled()
    localStorage.setItem('uct.barsPool.disabled', '1')
    const n = MockES.all.length
    chart('TSLA', '5', { shown: true })
    tick(5000)
    expect(MockES.all.length).toBe(n)
    expect(live().length).toBe(0)
    localStorage.removeItem('uct.barsPool.disabled')
  })
})

describe("never in a press's own frame", () => {
  let frames
  const waiting = () => frames.filter(Boolean).length
  /** The coming frame is painted, and the first task after it runs. */
  const paint = () => { const q = frames; frames = []; for (const cb of q) cb?.(0); tick(0) }
  beforeEach(() => {
    paintRule.real = true
    frames = []
    vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
  })
  afterEach(() => { delete document.hidden })

  it('Q15 (red first) due before the press has painted, it waits for the paint', () => {
    const { main } = settled()
    const t0 = Date.now()
    chart('TSLA', '5', { shown: true })
    tick(60)                                                   // a slow computer: the press's pixels are not there yet
    expect(carrying('TSLA:5')).toEqual([])
    paint()
    expect(carrying('TSLA:5').map((e) => e.at - t0)).toEqual([60])
    expect(main.closed).toBe(false)
  })

  it('Q16 a hidden page draws no frames: at once', () => {
    settled()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    const t0 = Date.now()
    chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS)
    expect(carrying('TSLA:5').map((e) => e.at - t0)).toEqual([REBUILD_GATHER_MS])
  })

  it('Q17 no frame comes: MAX_WAIT_MS at most, and the regroup keeps its own time', () => {
    settled()
    const t0 = Date.now()
    chart('TSLA', '5', { shown: true })
    tick(REBUILD_GATHER_MS + MAX_WAIT_MS - 1)
    expect(carrying('TSLA:5')).toEqual([])
    tick(1)
    expect(carrying('TSLA:5').map((e) => e.at - t0)).toEqual([REBUILD_GATHER_MS + MAX_WAIT_MS])
    tick(bars.REBUILD_DEBOUNCE_MS - REBUILD_GATHER_MS - MAX_WAIT_MS)
    expect(live().map((e) => pairs(e).sort())).toEqual([['SPY:5', 'TSLA:5']])
    expect(live()[0].at - t0).toBe(bars.REBUILD_DEBOUNCE_MS)
  })

  it('Q18 the quiet comes first: the regroup carries the pair, and the waiting one opens nothing', () => {
    MockES.answers = 20
    settled()
    const T0 = Date.now()
    let off = null
    for (let i = 0; i < QUICK_MAX; i++) { off?.(); off = chart('H' + i, '5'); tick(REBUILD_GATHER_MS); paint(); tick(70) }
    chart('LATE', '5')                                         // the bound holds it until the first of those is a window old
    const due = T0 + REBUILD_GATHER_MS + QUICK_WINDOW_MS
    const last = due + 10 - bars.REBUILD_DEBOUNCE_MS           // the pool's last change: its quiet ends 10 ms after that
    for (let i = 0; Date.now() < last; i++) { bars.subscribe('P' + i, '5', {}); tick(Math.min(100, last - Date.now())) }
    bars.subscribe('LAST', '5', {})
    const n = MockES.all.length
    tick(due + 5 - Date.now())
    expect([MockES.all.length, waiting()]).toEqual([n, 1])     // due, and waiting for a frame
    tick(5)
    expect(live().length).toBe(1)
    expect(pairs(live()[0])).toContain('LATE:5')
    expect(waiting()).toBe(0)
    paint(); tick(1000)
    expect(MockES.all.length).toBe(n + 1)
  })

  it("Q19 a press during a hidden chart's wait starts its own gather, and both go together", () => {
    settled()
    chart('HID', '5'); tick(REBUILD_GATHER_MS + 5)
    expect(waiting()).toBe(1)
    const t0 = Date.now()
    chart('TSLA', '5', { shown: true })
    tick(10); paint()                                          // its pixels: the board's other charts may still be on their way
    expect(carrying('HID:5')).toEqual([])
    tick(t0 + REBUILD_GATHER_MS - Date.now())
    expect(waiting()).toBe(1)
    paint()
    expect(live().map(pairs)).toEqual([['SPY:5'], ['HID:5', 'TSLA:5']])
  })
})

describe('quickLeft: when a chart\'s own pair may go', () => {
  const now = () => Date.now()
  it('the gather from the first ask, then the oldest of the last `max` must be a window old', () => {
    const t = now()
    expect(quickLeft(t, [], QUICK_MAX)).toBe(REBUILD_GATHER_MS)
    expect(quickLeft(t - 500, [], QUICK_MAX)).toBe(0)
    const three = [t - 900, t - 600, t - 100]
    expect(quickLeft(t - 500, three, QUICK_MAX)).toBe(QUICK_WINDOW_MS - 900)
    expect(quickLeft(t - 500, three, QUICK_MAX_SHOWN)).toBe(0)
    expect(quickLeft(t - 500, [t - 1800, t - 1500, ...three], QUICK_MAX_SHOWN)).toBe(QUICK_WINDOW_MS - 1800)
  })
  it('a clock set back or forward never holds a pair longer than the window', () => {
    const t = now()
    for (const jump of [-3600e3, 3600e3]) {
      vi.setSystemTime(t + jump)
      expect(quickLeft(t, [t, t, t], QUICK_MAX)).toBe(0)
    }
  })
})
