// ⚡ THE OLD CONNECTION GOES ON UNTIL THE NEW ONE DELIVERS, AND THE CHART ABOUT TO OPEN IS ASKED FOR BEFORE THE PRESS (2026-12-29,
// a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current price").
//
// A regroup closed the page's connections and opened the one that carries every pair: 0.4 s after each switch every chart on the
// page stood still for a connect and a first frame. Now (barsStreamManager `_retire`):
//   O1  (red first) the page's charts miss no frame through a regroup; the old one goes when the new one has delivered every pair
//   O2  (red first) the pair's delivery is unbroken: `delivering` and `liveSince` as before, and nobody is asked for a gap
//   O3  a quiet pair: the old one goes RETIRE_MS after the regroup, and the open new one vouches from there, unbroken
//   O4  the new one does not open: the old one goes at RETIRE_MS, and its first frame decides, as after any regroup
//   O5  a closed candle still under way on the old one lands after the new one took over; its running one does not
//   O6  a roll in between: the pair's delivery starts again and the gap is asked for, once
//   O7  a closed candle sent again takes nothing over
//   O8  an old one that fails closes and is never opened again
//   O9  a browser on HTTP/1, and O10 the switch off (no `soon`): the regroup is what it always was
//   O11 a pair nobody holds any more is nobody's on the old one either
//   O12 regroup after regroup: one old connection for each pair is enough
//   O13 a wake or a network return closes the old ones; O14 a failing one is not kept
// ...and an EARLY ask (`early`: a name still being typed, a row under the pointer):
//   E1  (red first) leaves in the task after the ask, on a connection of its own, and the page's others are not regrouped for it
//   E2  (red first) the press finds it: nothing is asked again, and the regroup that comes with the quiet misses no frame of it
//   E3  let go, its connection closes and nothing else changes
//   E4  THE BOUND is one more than the hidden charts' (QUICK_MAX_EARLY a window); the chart on screen still goes at once
//   E4b (red first) the two are counted apart: what was asked early takes no hidden chart's turn, nor the other way round; asked for together they
//       are one connection, in the turn that comes first
//   E5  the page's regroups leave its connection alone
//   E6  on a connection others ride too, letting go is a change like any other
//   E7  HTTP/1: no connection of its own; E8 the kill switch closes it; E9 a pair already on the stream costs nothing
//   E10 a 60m chart in extended hours beside a 5m one: its own session's connection; E11 never in a press's own frame
//   E12 (red first) let go while a row ahead holds the pair too: its own connection closes
// (2026-12-30) ...and the tickers a typed text may be share one (prefetch `typedBeside`):
//   E13 (red first) one name's charts let go one after the other: the page's own connection is not opened again, the next name goes at once
//   E14 (red first) an early ask that found no room goes as soon as another one makes some
//   E15 (red first) let go while others need its connection, its frames there are nobody's; held again, it asks for nothing
//   E16 one of them opened, the others let go: it misses no frame, and one connection is left; E17 ...in the other order too
//   E18 (red first) the other timeframes of the ticker an open chart is on (prefetch `tfsAhead`): the page's regroup takes them in, and the
//       ones opened next open nothing; another ticker's on the same connection stays apart
//   E19 (red first) (2026-12-31) an early ask that found no room is asked again when its chart opens
//   E20 (red first) no room: a quick one whose held pairs are on the page's own too makes some; E21 with room it stays until the regroup
//   E22 CONTROL a gap is asked for as ever where no other open connection delivers the pair
//   E23 (red first) clicked, and the mouse goes on to the row beside: the chart is live all along, by the small connection's word while the page's own
//       opens; E24 CONTROL not by the word of one that never delivered the row it holds ahead
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { REBUILD_GATHER_MS, QUICK_MAX, QUICK_MAX_EARLY, QUICK_MAX_SHOWN, QUICK_WINDOW_MS } from './streamRebuildDelay'
import * as bars from './barsStreamManager'

const paintRule = vi.hoisted(() => ({ real: false }))
vi.mock('../utils/afterPaint', async (original) => {
  const m = await original()
  return { ...m, afterPaint: (fn) => { if (paintRule.real) return m.afterPaint(fn); fn(); return () => false } }
})

class MockES {
  static all = []
  constructor(url) { this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false; this.at = Date.now(); MockES.all.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _open() { this.onopen?.() }
  _emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
  _bar(sym, tf, t, c = 1, final = false) { this._emit('bar', { sym, tf, bar: { t, o: 1, h: 1, l: 1, c, v: 1, ...(final ? { final: true } : {}) } }) }
  _error() { this.onerror?.() }
}
const live = () => MockES.all.filter((e) => !e.closed)
const pairs = (es) => { const p = new URL(es.url, 'http://x').searchParams; return [...(p.get('bars') || '').split(','), ...(p.get('ahead') || '').split(',')].filter(Boolean).sort() }
const carrying = (pair) => MockES.all.filter((e) => pairs(e).includes(pair))
const tick = (ms) => vi.advanceTimersByTime(ms)
const QUIET = bars.REBUILD_DEBOUNCE_MS
const T = 1_800_000_000_000                                    // a bucket start (ms), and the next one
const T2 = T + 300_000

/** A chart's subscription as data/barStore/liveFeed makes it, with what reached it: `got` (closes), `gaps` (backfills asked). */
function chart(sym, tf = '5', { shown = false, session, early, soon = true } = {}) {
  const c = { got: [], gaps: [] }
  c.off = bars.subscribe(sym, tf, { soon, session, ...(early ? { early } : {}), onBar: (d) => c.got.push(d.bar.final ? `final ${d.bar.c}` : d.bar.c), onReconnect: (t) => c.gaps.push(t) })
  if (shown) bars.want(sym, tf, session)
  return c
}
const early = (sym, tf = '5', o = {}) => chart(sym, tf, { ...o, early: true })
/** SPY on screen, delivering on the page's one connection; the pool changed a moment ago, as while a member moves about. */
function settled(o = {}) {
  const spy = chart('SPY', '5', { shown: true, ...o })
  tick(REBUILD_GATHER_MS)
  const main = live()[0]
  main._open(); main._bar('SPY', '5', T)
  tick(150)
  spy.got.length = 0; spy.gaps.length = 0
  return { spy, main }
}
/** ...then a switch to TSLA whose own small connection delivers, and the regroup that comes with the quiet (not open yet). */
function regrouped() {
  const { spy, main } = settled()
  const tsla = chart('TSLA', '5', { shown: true })
  tick(REBUILD_GATHER_MS)
  const small = carrying('TSLA:5')[0]
  small._open(); small._bar('TSLA', '5', T, 50)
  tsla.got.length = 0; tsla.gaps.length = 0
  tick(QUIET - REBUILD_GATHER_MS)
  const next = MockES.all.at(-1)
  expect([small, next].map(pairs)).toEqual([['TSLA:5'], ['SPY:5', 'TSLA:5']])
  return { spy, main, tsla, small, next }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T + 1000)
  MockES.all = []
  globalThis.EventSource = MockES
  paintRule.real = false
  try { localStorage.removeItem('uct.barsPool.disabled') } catch { /* ignore */ }
  bars._resetForTests()
})
afterEach(() => { bars._resetForTests(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('the old connection goes on until the new one delivers', () => {
  it('O1 (red first) no chart misses a frame through a regroup, and none is told an older price after a newer one', () => {
    const { spy, main, tsla, small, next } = regrouped()
    main._bar('SPY', '5', T, 2); tick(20)
    small._bar('TSLA', '5', T, 51); tick(20)
    expect([spy.got, tsla.got], 'the charts stood still while the new connection opened').toEqual([[2], [51]])
    next._open(); tick(20)
    main._bar('SPY', '5', T, 3); tick(20)
    expect(spy.got).toEqual([2, 3])
    next._bar('SPY', '5', T, 4); tick(20)
    main._bar('SPY', '5', T, 3.5); tick(20)                    // on its way when the new one took over
    expect(spy.got).toEqual([2, 3, 4])
    expect([main.closed, small.closed], 'each goes when its own pairs are delivered').toEqual([true, false])
    next._bar('TSLA', '5', T, 52); tick(20)
    expect(tsla.got).toEqual([51, 52])
    expect(live()).toEqual([next])
  })

  it('O2 (red first) the pair stays delivering, since when it was, and nobody is asked for a gap', () => {
    const before = () => ['SPY', 'TSLA'].map((s) => { const x = bars.getStatus(s, '5'); return [x.connected, x.healthy, x.delivering, x.liveSince] })
    const { spy, tsla, next } = regrouped()
    const was = before()
    expect(was.every((x) => x[0] && x[1] && x[2] && Number.isFinite(x[3])), JSON.stringify(was)).toBe(true)
    tick(100); next._open()
    expect(before()).toEqual(was)
    next._bar('SPY', '5', T, 4); next._bar('TSLA', '5', T, 52)
    expect(before()).toEqual(was)
    tick(bars.REJOIN_KICK_MS + 5000)
    expect([spy.gaps, tsla.gaps]).toEqual([[], []])
  })

  it('O3 a quiet pair: the old one goes RETIRE_MS after the regroup, and the pair is unbroken on the new one', () => {
    const { spy, main, next } = regrouped()
    const was = bars.getStatus('SPY', '5').liveSince
    next._open(); next._bar('TSLA', '5', T, 52)
    tick(bars.RETIRE_MS - 1)
    expect(live()).toEqual([main, next])
    tick(1)
    expect(live()).toEqual([next])
    expect(bars.getStatus('SPY', '5')).toMatchObject({ delivering: true, liveSince: was })
    tick(bars.REJOIN_KICK_MS + 1000)
    expect(spy.gaps).toEqual([])
    next._bar('SPY', '5', T2, 9); tick(20)                     // its next trade, a bucket later: the new one was there all along
    expect(spy.got).toEqual([9])
    expect(bars.getStatus('SPY', '5').liveSince).toBe(was)
    expect(spy.gaps).toEqual([])
  })

  it('O4 the new one does not open: the old ones go at RETIRE_MS, and its first frame decides as it always did', () => {
    const { spy, tsla, next } = regrouped()
    tick(bars.RETIRE_MS)
    expect(live()).toEqual([next])
    expect(bars.getStatus('SPY', '5')).toMatchObject({ connected: false, delivering: false, liveSince: null })
    next._open()
    next._bar('SPY', '5', T, 5); next._bar('TSLA', '5', T2, 60); tick(20)
    tick(bars.REJOIN_KICK_MS)
    expect([spy.gaps, tsla.gaps]).toEqual([[], [T]])           // the same bucket: nothing missed; a later one: the gap
  })

  it('O5 a closed candle still under way on the old one lands after the new one took over; its running one does not', () => {
    const { spy, main } = settled()
    const amd = chart('AMD', '5'); tick(QUIET + 1)
    const both = MockES.all.at(-1)
    expect(pairs(both)).toEqual(['AMD:5', 'SPY:5'])
    both._open(); both._bar('SPY', '5', T, 2); both._bar('AMD', '5', T, 30); tick(20)
    expect(main.closed).toBe(true)
    chart('NVDA', '5'); tick(QUIET + 1)
    const next = MockES.all.at(-1)
    next._open(); next._bar('SPY', '5', T2, 8); tick(20)       // SPY is the new one's now; AMD is still the old one's
    expect(both.closed).toBe(false)
    expect(spy.got.at(-1)).toBe(8)
    spy.got.length = 0
    both._bar('SPY', '5', T2, 7); both._bar('SPY', '5', T, 3, true); tick(20)
    expect(spy.got).toEqual(['final 3'])
    amd.got.length = 0; both._bar('AMD', '5', T, 31); tick(20)
    expect(amd.got).toEqual([31])
  })

  it('O6 a roll in between: the delivery starts again, and the gap is asked for once', () => {
    const { spy, main, next } = regrouped()
    next._open(); tick(200)
    next._bar('SPY', '5', T2, 8); tick(20)                     // the old one never sent the new bucket, nor the old one's close
    expect(spy.got).toEqual([8])
    expect(spy.gaps).toEqual([T])
    expect(bars.getStatus('SPY', '5').liveSince).toBeGreaterThanOrEqual(Date.now() - 20)
    main._bar('SPY', '5', T2, 7); next._bar('SPY', '5', T2, 9); tick(3000)
    expect(spy.got).toEqual([8, 9])
    expect(spy.gaps).toEqual([T])
  })

  it('O7 a closed candle sent again takes nothing over', () => {
    const { spy, main, next } = regrouped()
    next._open()
    next._bar('SPY', '5', T - 300_000, 1, true); tick(20)
    expect(main.closed).toBe(false)
    main._bar('SPY', '5', T, 3); tick(20)
    expect(spy.got).toEqual(['final 1', 3])
  })

  it('O8 an old one that fails closes, and is never opened again', () => {
    const { main, small, next } = regrouped()
    main._error()
    expect(live()).toEqual([small, next])
    const n = MockES.all.length
    tick(20_000)
    expect(MockES.all.length).toBe(n)
    expect(bars.getStatus('SPY', '5').delivering).toBe(false)  // (the new one has not opened: nobody vouches)
  })

  it('O8b ...its pairs are where a regroup always left them: the new one\'s first frame, in the same candle, keeps them unbroken', () => {
    const { spy, main, next } = regrouped()
    const since = bars.getStatus('SPY', '5').liveSince
    main._error(); tick(50)
    next._open(); next._bar('SPY', '5', T, 3); tick(20)
    expect([bars.getStatus('SPY', '5').liveSince, spy.gaps, spy.got]).toEqual([since, [], [3]])
  })

  it('O9 control: a browser on HTTP/1 closes the old one with the regroup, as before', () => {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) => (type === 'navigation' ? [{ nextHopProtocol: 'http/1.1' }] : []))
    const { main } = settled()
    chart('TSLA', '5'); tick(QUIET + 1)
    expect(main.closed).toBe(true)
    expect(live().length).toBe(1)
  })

  it('O10 control: the switch off (data/barStore/liveSoonSwitch.js: nobody says `soon`): as before', () => {
    const { main } = settled({ soon: false })
    chart('TSLA', '5', { soon: false }); tick(QUIET + 1)
    expect(main.closed).toBe(true)
    expect(live().length).toBe(1)
  })

  it('O11 a pair nobody holds any more is nobody\'s on the old one: a chart that comes back starts fresh', () => {
    const { spy, main } = settled()
    chart('AMD', '5'); spy.off(); tick(QUIET + 1)
    expect(main.closed).toBe(true)                             // no pair of it is held: nothing to go on for
    const amd = MockES.all.at(-1)
    amd._open(); amd._bar('AMD', '5', T, 30)
    const s2 = chart('SPY', '5'); const x = chart('X', '1'); tick(QUIET + 1)
    const third = MockES.all.at(-1); third._open(); third._bar('SPY', '5', T, 5)
    chart('Y', '1'); x.off(); s2.off(); tick(QUIET + 1)        // `third` goes on for nobody but AMD's sake
    third._bar('SPY', '5', T, 6)
    const s3 = chart('SPY', '5')
    expect(bars.getStatus('SPY', '5')).toMatchObject({ delivering: false, liveSince: null })
    expect(s3.got).toEqual([])
  })

  it('O12 regroup after regroup: one old connection for each pair, never a pile', () => {
    const { main } = settled()
    let most = 0
    for (let i = 0; i < 12; i++) {                             // each regroup's connection opens and is replaced before a frame comes
      chart('N' + i, '5'); tick(QUIET + 1)
      MockES.all.at(-1)._open()
      most = Math.max(most, live().length)
    }
    expect(most).toBeLessThanOrEqual(4)                        // the page's own, the newest old one, and a quick one
    expect(main.closed).toBe(true)
    MockES.all.at(-1)._bar('SPY', '5', T, 5)
    tick(bars.RETIRE_MS + QUIET)
    expect(live().length).toBe(1)
  })

  it('O13 a wake or a network return closes the old ones and opens the page\'s own again', () => {
    const { main, small, next } = regrouped()
    bars.reconnectNow()
    expect([main.closed, small.closed, next.closed]).toEqual([true, true, true])
    expect(live().map(pairs)).toEqual([['SPY:5', 'TSLA:5']])
    expect(bars._getRetiring()).toEqual([])
  })

  it('O14 a connection that is failing is not kept', () => {
    const { main } = settled()
    main._error(); tick(100)
    chart('TSLA', '5'); tick(QUIET + 1)
    expect(bars._getRetiring()).toEqual([])
    expect(live().map(pairs)).toEqual([['SPY:5', 'TSLA:5']])
  })
})

describe('the chart about to open is asked for before the press', () => {
  it('E1 (red first) in the task after the ask, on its own connection; the page\'s others are not regrouped for it', () => {
    const { main } = settled()
    const t0 = Date.now()
    const n = MockES.all.length
    early('TSLA', '5'); early('TSLA', '60')
    expect(MockES.all.length, 'opened inside the keystroke').toBe(n)
    tick(0)
    expect(MockES.all.slice(n).map((e) => [pairs(e), e.at - t0])).toEqual([[['TSLA:5', 'TSLA:60'], 0]])
    tick(4000)
    expect(live()).toEqual([main, MockES.all[n]])
  })

  it('E1b once it is asked the pool is at rest: no regroup is due, and no timer runs for one', () => {
    settled(); tick(QUIET)
    const timers = vi.getTimerCount()
    early('TSLA', '5'); tick(0)
    MockES.all.at(-1)._open()
    tick(QUIET * 2)
    expect(vi.getTimerCount()).toBe(timers)
  })

  it('E2 (red first) the press finds it, and the regroup that comes with the quiet misses no frame of it', () => {
    settled()
    const typed = early('TSLA', '5'); tick(0)
    const own = MockES.all.at(-1)
    own._open(); own._bar('TSLA', '5', T, 50); tick(120)
    expect(typed.got).toEqual([50])
    const n = MockES.all.length
    typed.off.opened(); bars.want('TSLA', '5')                 // Enter: the feed hands the same subscription to the chart
    tick(QUIET - 1)
    expect(MockES.all.length, 'asked again at the press').toBe(n)
    own._bar('TSLA', '5', T, 51); tick(1)
    const next = MockES.all.at(-1)
    expect(pairs(next)).toEqual(['SPY:5', 'TSLA:5'])
    own._bar('TSLA', '5', T, 52); tick(20)
    next._open(); next._bar('TSLA', '5', T, 53); next._bar('SPY', '5', T, 5); tick(20)
    expect(typed.got).toEqual([50, 51, 52, 53])
    expect(live()).toEqual([next])
    expect(typed.gaps.length).toBeLessThanOrEqual(1)           // (its first connection's own open: the feed asks once, as ever)
  })

  it('E3 let go, its connection closes and nothing else changes', () => {
    const { main } = settled()
    const typed = early('TS', '5'); tick(0)
    const own = MockES.all.at(-1); own._open()
    typed.off()
    expect(own.closed).toBe(true)
    const n = MockES.all.length
    tick(QUIET * 3)
    expect(MockES.all.length).toBe(n)
    expect(live()).toEqual([main])
    typed.off(); typed.off.opened(); tick(QUIET * 3)           // twice, or opened after all: nothing
    expect(MockES.all.length).toBe(n)
  })

  it('E3b let go before it was asked: nothing is asked', () => {
    const { main } = settled()
    early('TS', '5').off(); tick(QUIET * 3)
    expect(MockES.all).toEqual([main])
  })

  it('E4 the bound is one more than the hidden charts\', and the chart on screen still goes at once', () => {
    expect([QUICK_MAX, QUICK_MAX_EARLY, QUICK_MAX_SHOWN]).toEqual([3, 4, 5])
    settled()
    const n = MockES.all.length
    let e = null
    for (let i = 0; i < 12; i++) { e?.off(); e = early('E' + i, '5'); tick(60) }
    expect(MockES.all.length - n).toBe(QUICK_MAX_EARLY)
    const t0 = Date.now()
    chart('SEEN', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(carrying('SEEN:5').map((x) => x.at - t0)).toEqual([REBUILD_GATHER_MS])
    tick(QUICK_WINDOW_MS)
    expect(carrying('E11:5').length, 'the one still wanted is asked when the window allows').toBe(1)
  })

  it('E4b (red first) counted apart: early asks take no hidden chart\'s turn, nor hidden charts theirs', () => {
    settled(); tick(QUICK_WINDOW_MS)
    chart('BUSY', '5'); tick(60)                                 // (the pool changed a moment ago: no change is taken in at once)
    const asks = (make, n, name) => { let c = null; const at = Date.now(); for (let i = 0; i < n; i++) { c?.off(); c = make(name + i, '5'); tick(60) } c?.off(); return MockES.all.filter((e) => e.at >= at && pairs(e).some((p) => p.startsWith(name))).length }
    expect(asks(early, 3, 'E')).toBe(3)
    expect(asks(chart, QUICK_MAX + 2, 'H'), 'the hidden charts have all of theirs').toBe(QUICK_MAX)
    const t0 = Date.now()
    const h = chart('HX', '5'); tick(100)
    expect(carrying('HX:5'), 'NON-VACUITY: not one more').toEqual([])
    const e = early('EX', '5'); tick(5)
    expect(carrying('EX:5').map((x) => x.at - t0), 'an early one still goes').toEqual([100])
    expect(pairs(carrying('EX:5')[0]), '...with the hidden chart that waits').toEqual(['EX:5', 'HX:5'])
    e.off(); h.off()
    const y = early('EY', '5'); tick(5)
    expect(carrying('EY:5'), 'its own four are gone').toEqual([])
    chart('SEEN', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    expect(carrying('SEEN:5').length, 'the chart on screen has its turns all the same').toBe(1)
    y.off()
    tick(QUICK_WINDOW_MS); chart('BUSY2', '5'); tick(60)
    expect([asks(chart, 1, 'I'), asks(early, 3, 'J'), asks(chart, QUICK_MAX + 2, 'K')], 'a hidden one, three early ones, and the hidden ones have the rest of theirs').toEqual([1, 3, QUICK_MAX - 1])
  })

  it('E5 the page\'s regroups leave its connection alone', () => {
    settled()
    const typed = early('TSLA', '5'); tick(0)
    const own = MockES.all.at(-1); own._open()
    chart('AMD', '5'); tick(QUIET + 1)
    expect(own.closed).toBe(false)
    const next = MockES.all.at(-1)
    expect(pairs(next)).toEqual(['AMD:5', 'SPY:5'])
    own._bar('TSLA', '5', T, 50)
    expect(typed.got).toEqual([50])
    typed.off()
    expect(own.closed).toBe(true)
  })

  it('E6 on a connection others ride too, letting go is a change like any other', () => {
    settled()
    chart('AMD', '5'); const typed = early('TSLA', '5'); tick(0)
    const both = MockES.all.at(-1)
    expect(pairs(both)).toEqual(['AMD:5', 'TSLA:5'])
    both._open(); both._bar('AMD', '5', T, 30)
    typed.off(); tick(QUIET + 1)
    const next = MockES.all.at(-1)
    expect(pairs(next)).toEqual(['AMD:5', 'SPY:5'])
    next._open(); next._bar('AMD', '5', T, 31); next._bar('SPY', '5', T, 2)
    expect(live()).toEqual([next])
  })

  it('E6b ...and where the page has regrouped since, the connection it shared goes', () => {
    settled()
    chart('AMD', '5'); const typed = early('TSLA', '5'); tick(0)
    const both = MockES.all.at(-1)
    both._open(); both._bar('AMD', '5', T, 30)
    tick(QUIET + 1)
    const next = MockES.all.at(-1)
    expect(pairs(next)).toEqual(['AMD:5', 'SPY:5'])
    next._open(); next._bar('AMD', '5', T, 31); next._bar('SPY', '5', T, 2)
    expect(live(), 'it still carries the name being typed').toEqual([both, next])
    typed.off(); tick(QUIET + 1)
    expect(live()).toEqual([next])
  })

  it('E12 (red first) let go while a row ahead holds the pair too: its own connection closes, the row\'s stays', () => {
    settled()
    chart('AAPL', '5', { shown: true })                        // a switch, and the row after it
    const row = bars.subscribe('NEXT', '5', { ahead: true, onBar: () => {} })
    tick(REBUILD_GATHER_MS)
    const small = carrying('AAPL:5')[0]
    small._open(); small._bar('AAPL', '5', T, 5)
    tick(150)
    const hover = early('NEXT', '5'); tick(1)                  // the pointer rests on that very row, ahead of the regroup
    const own = carrying('NEXT:5')[0]
    own._open(); own._bar('NEXT', '5', T, 7)
    tick(QUIET + 50)
    const page = MockES.all.at(-1)
    expect(pairs(page)).toEqual(['AAPL:5', 'NEXT:5', 'SPY:5'])
    page._open(); for (const s of ['SPY', 'AAPL', 'NEXT']) page._bar(s, '5', T, 8)
    tick(bars.RETIRE_MS + 100)
    expect(live(), 'NON-VACUITY: the early ask keeps its own').toEqual([own, page])
    hover.off(); tick(QUIET + 1)
    expect(live()).toEqual([page])
    row()
  })

  it('E13 (red first) a name\'s two charts let go one after the other: the next name goes at once, and the page\'s own connection stays', () => {
    const { main } = settled(); tick(QUIET)
    const a = early('B', '5'), b = early('B', '60'); tick(0)
    const first = MockES.all.at(-1); first._open()
    tick(QUIET)                                                // (a quiet pool: a regroup would come 30 ms after a change)
    const n = MockES.all.length, t0 = Date.now()
    early('BAC', '5'); early('BAC', '60'); a.off(); b.off()    // the next letter: the likelier name told, the older one let go
    expect(first.closed).toBe(true)
    tick(0)
    expect(MockES.all.slice(n).map((e) => [pairs(e), e.at - t0])).toEqual([[['BAC:5', 'BAC:60'], 0]])
    tick(QUIET * 3)
    expect(live()).toEqual([main, MockES.all[n]])
    expect(MockES.all.length).toBe(n + 1)
  })

  it('E14 (red first) no room for one: it goes when another early ask is let go', () => {
    settled()
    const a = early('AA', '5'), b = early('AA', '60', { session: 'eth' }); tick(0)
    expect(live().length, 'the two there is room for').toBe(3)
    tick(60)
    const late = early('BAC', '5'); tick(QUIET)
    expect(carrying('BAC:5')).toEqual([])
    const t0 = Date.now()
    a.off(); tick(0)
    expect(carrying('BAC:5').map((e) => e.at - t0)).toEqual([0])
    late.off(); b.off(); tick(QUIET)
    expect(live().length).toBe(1)
  })

  it('E15 (red first) let go while others need its connection: its frames there are nobody\'s, and held again it asks for nothing', () => {
    settled()
    early('BA', '5'); const bac = early('BAC', '5'); tick(0)
    const both = MockES.all.at(-1)
    expect(pairs(both)).toEqual(['BA:5', 'BAC:5'])
    both._open(); both._bar('BAC', '5', T, 30); tick(20)
    expect([bac.got, bars.getStatus('BAC', '5').delivering]).toEqual([[30], true])
    bac.off()
    both._bar('BAC', '5', T, 31); both._bar('BAC', '5', T2, 40); tick(200)   // a bucket rolled, and nobody took it
    const n = MockES.all.length
    const again = early('BAC', '5'); tick(QUIET)
    expect(MockES.all.length, 'it is on the stream already').toBe(n)
    expect(bars.getStatus('BAC', '5'), 'unbroken, over a candle nobody took').toMatchObject({ connected: true, delivering: false, liveSince: null })
    both._bar('BAC', '5', T2, 41); tick(20)
    expect([again.got, bars.getStatus('BAC', '5').delivering]).toEqual([[41], true])
    expect(both.closed).toBe(false)
  })

  it('E16 the chart that opens on a connection it shares misses no frame, and is alone on the page\'s in the end', () => {
    settled()
    const ba = early('BA', '5'), bac = early('BAC', '5'); tick(0)
    const both = MockES.all.at(-1)
    both._open(); both._bar('BA', '5', T, 50); both._bar('BAC', '5', T, 30); tick(120)
    bac.off(); ba.off.opened(); bars.want('BA', '5')           // Enter
    both._bar('BA', '5', T, 51); tick(QUIET)
    const next = MockES.all.at(-1)
    expect(pairs(next)).toEqual(['BA:5', 'SPY:5'])
    both._bar('BA', '5', T, 52); tick(20)
    expect(bars.getStatus('BA', '5')).toMatchObject({ connected: true, delivering: true })
    next._open(); next._bar('BA', '5', T, 53); next._bar('SPY', '5', T, 5); tick(20)
    expect(ba.got).toEqual([50, 51, 52, 53])
    expect(live()).toEqual([next])
  })

  it('E17 ...and where another early ask outlives the page\'s regroup, the shared connection goes with it', () => {
    settled()
    const ba = early('BA', '5'), bac = early('BAC', '5'); tick(0)
    const both = MockES.all.at(-1)
    both._open(); both._bar('BA', '5', T, 50); tick(120)
    ba.off.opened(); tick(QUIET)
    const next = MockES.all.at(-1)
    next._open(); next._bar('BA', '5', T, 51); next._bar('SPY', '5', T, 5); tick(20)
    expect(live(), 'NON-VACUITY: the other name is still typed').toEqual([next, both].sort((x, y) => MockES.all.indexOf(x) - MockES.all.indexOf(y)))
    bac.off(); tick(QUIET + 1)
    expect(live()).toEqual([next])
    expect(MockES.all.at(-1), 'the page\'s own stays as it is').toBe(next)
    ba.off()
  })

  it('E19 (red first) no room for one, and its chart opens: asked for again, as any chart that opens', () => {
    settled(); chart('SPY', '60', { shown: true, session: 'eth' }); tick(QUIET + 1)
    expect(live().map(pairs), 'the page\'s own').toEqual([['SPY:5'], ['SPY:60']])
    const was = [chart('AMZN', '5'), chart('AMZN', '60', { session: 'eth' })]   // "AM": the hidden charts of the likeliest ticker
    tick(REBUILD_GATHER_MS)
    expect(live().length, 'the two there is room for').toBe(4)
    tick(60)
    const typed = early('AMD', '5'); tick(60)                                   // "AMD"
    expect(carrying('AMD:5'), 'NON-VACUITY: it found none').toEqual([])
    const t0 = Date.now()
    typed.off.opened(); for (const c of was) c.off()                            // the hidden charts go to it
    tick(REBUILD_GATHER_MS)
    expect(carrying('AMD:5').map((e) => e.at - t0), 'not at the next regroup').toEqual([REBUILD_GATHER_MS])
    const own = carrying('AMD:5')[0]
    own._open(); own._bar('AMD', '5', T, 70); tick(20)
    expect(typed.got).toEqual([70])
  })

  it('E20 (red first) no room, and every held pair of a quick one is on the page\'s own too: it makes the room, and its pair misses no frame', () => {
    settled(); tick(QUIET)
    const row = early('ROW', '5'), next = early('NEXT', '5'); tick(0)            // the mouse comes to a list row, the one beside it shares its connection
    const both = MockES.all.at(-1)
    both._open(); both._bar('ROW', '5', T, 50); tick(60)
    row.gaps.length = 0
    row.off.opened(); tick(QUIET + 1)                                            // it rests there: the row's hidden chart, and the page's regroup
    const own = MockES.all.at(-1)
    expect(pairs(own)).toEqual(['ROW:5', 'SPY:5'])
    const a = chart('KEY1', '5'); tick(REBUILD_GATHER_MS)                        // the arrow keys begin
    expect([both, own, carrying('KEY1:5')[0]].map((e) => e.closed), 'one more, all there is room for').toEqual([false, false, false])
    next.off()
    const b = chart('KEY2', '5'); tick(REBUILD_GATHER_MS)
    expect(carrying('KEY2:5'), 'NON-VACUITY: the page\'s own has not delivered the row yet, nobody else has it').toEqual([])
    b.off(); own._open(); own._bar('ROW', '5', T, 51); own._bar('SPY', '5', T, 5); tick(20)
    const since = bars.getStatus('ROW', '5').liveSince, n = row.got.length
    const c = chart('KEY3', '5'); tick(REBUILD_GATHER_MS)
    expect(both.closed).toBe(true)
    expect(carrying('KEY3:5').length).toBe(1)
    own._bar('ROW', '5', T, 52); tick(20)
    expect([row.got.slice(n), bars.getStatus('ROW', '5')]).toMatchObject([[52], { connected: true, delivering: true, liveSince: since }])
    expect(row.gaps, 'nobody is asked for a gap, at the opening of the page\'s own either').toEqual([])
    a.off(); c.off()
  })

  it('E21 CONTROL ...while there is room it stays, until the page regroups: the row beside, asked for again, opens nothing', () => {
    settled(); tick(QUIET)
    const row = early('ROW', '5'), next = early('NEXT', '5'); tick(0)
    const both = MockES.all.at(-1)
    both._open(); both._bar('ROW', '5', T, 50); both._bar('NEXT', '5', T, 30); tick(60)
    row.off.opened(); tick(QUIET + 1)
    const own = MockES.all.at(-1), n = MockES.all.length
    own._open(); own._bar('ROW', '5', T, 51); own._bar('SPY', '5', T, 5); tick(20)
    next.off(); tick(60)
    const again = early('NEXT', '5'); tick(60)
    expect([both.closed, MockES.all.length]).toEqual([false, n])
    both._bar('NEXT', '5', T, 31); tick(20)
    expect(again.got).toEqual([31])
  })

  it('E22 CONTROL a gap is asked for as ever where no other connection delivers the pair: one not open yet, a row ahead the server has sent nothing of', () => {
    settled(); tick(QUIET)
    const row = early('ROW', '5'), next = early('NEXT', '5'); tick(0)
    const both = MockES.all.at(-1); tick(60)
    row.off.opened(); tick(QUIET + 1)
    const own = MockES.all.at(-1)
    expect([pairs(both), pairs(own), row.gaps]).toEqual([['NEXT:5', 'ROW:5'], ['ROW:5', 'SPY:5'], []])
    own._open()
    expect(row.gaps, 'the small one is still opening').toEqual([null])
    both._open()
    expect([row.gaps, next.gaps], 'the other pair is on that one alone').toEqual([[null], [null]])
    next.off()
    const ahead = bars.subscribe('LATER', '5', { ahead: true, onBar: () => {} }); tick(QUIET + 1)
    const page = MockES.all.at(-1)
    expect(pairs(page)).toEqual(['LATER:5', 'ROW:5', 'SPY:5'])
    page._open(); page._bar('SPY', '5', T, 5)
    const later = chart('LATER', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    const small = carrying('LATER:5').at(-1)
    expect(small, 'NON-VACUITY: the server may have refused that row').not.toBe(page)
    small._open()
    expect(later.gaps).toEqual([null])
    ahead()
  })

  it('E23 (red first) clicked, and the mouse goes on to the row beside: the chart is live all along', () => {
    settled(); tick(QUIET)
    const row = early('ROW', '5'), next = early('NEXT', '5'); tick(0)
    const both = MockES.all.at(-1)
    both._open(); both._bar('ROW', '5', T, 50); tick(60)
    const was = bars.getStatus('ROW', '5')
    expect(was, 'NON-VACUITY: live before the click').toMatchObject({ connected: true, healthy: true, delivering: true, liveSince: expect.any(Number) })
    row.off.opened()                                                             // clicked; the row beside is still pointed at
    const seen = []
    for (let i = 0; i < QUIET + 300; i += 10) { tick(10); seen.push(bars.getStatus('ROW', '5')) }
    const own = MockES.all.at(-1)
    expect([pairs(own), own.closed, both.closed], 'NON-VACUITY: the page\'s own has it too, and is still opening').toEqual([['ROW:5', 'SPY:5'], false, false])
    expect([...new Set(seen.map((s) => JSON.stringify([s.connected, s.healthy, s.delivering, s.liveSince])))]).toEqual([JSON.stringify([true, true, true, was.liveSince])])
    both._bar('ROW', '5', T, 51)
    own._open(); own._bar('ROW', '5', T, 52); tick(20)
    expect([row.got.slice(-2), bars.getStatus('ROW', '5')]).toMatchObject([[51, 52], { connected: true, delivering: true, liveSince: was.liveSince }])
    both._error()
    expect(bars.getStatus('ROW', '5'), 'from here the page\'s own word counts').toMatchObject({ connected: true, delivering: true, liveSince: was.liveSince })
    next.off()
  })

  it('E24 CONTROL a row held ahead that never came is no word: the chart\'s own connection is still opening', () => {
    settled(); tick(QUIET)
    const ahead = bars.subscribe('LATER', '5', { ahead: true, onBar: () => {} }); tick(QUIET + 1)
    const page = MockES.all.at(-1)
    page._open(); page._bar('SPY', '5', T, 5)
    chart('LATER', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    const small = carrying('LATER:5').at(-1)
    expect([small === page, pairs(page)], 'NON-VACUITY: the page\'s holds the row, the server may have refused it').toEqual([false, ['LATER:5', 'SPY:5']])
    expect(bars.getStatus('LATER', '5')).toMatchObject({ connected: false, delivering: false })
    small._open()
    expect(bars.getStatus('LATER', '5')).toMatchObject({ connected: true, delivering: false })
    small._bar('LATER', '5', T, 7)
    expect(bars.getStatus('LATER', '5')).toMatchObject({ connected: true, delivering: true })
    ahead()
  })

  it('E7 a browser on HTTP/1: no connection of its own; its pair rides the next regroup', () => {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type) => (type === 'navigation' ? [{ nextHopProtocol: 'http/1.1' }] : []))
    const { main } = settled()
    const typed = early('TSLA', '5'); tick(QUIET * 2)
    expect(live()).toEqual([main])
    typed.off.opened(); tick(QUIET + 1)
    expect(live().map(pairs)).toEqual([['SPY:5', 'TSLA:5']])
  })

  it('E8 the kill switch closes it with everything else', () => {
    settled()
    early('TSLA', '5'); tick(0)
    localStorage.setItem('uct.barsPool.disabled', '1')
    chart('AMD', '5'); tick(QUIET + 1)
    expect(live()).toEqual([])
    localStorage.removeItem('uct.barsPool.disabled')
  })

  it('E9 a pair already on the stream costs nothing, asked or let go', () => {
    const { main } = settled()
    const typed = early('SPY', '5'); tick(QUIET * 2)
    typed.off(); tick(QUIET * 2)
    expect(MockES.all).toEqual([main])
  })

  it('E18 (red first) the other timeframes of the chart\'s own ticker are taken in: the ones opened next open nothing', () => {
    settled()
    const row = ['15', '30', '60'].map((tf) => early('TSLA', tf)), typed = early('AMD', '5'); tick(0)
    const both = MockES.all.at(-1)
    expect(pairs(both)).toEqual(['AMD:5', 'TSLA:15', 'TSLA:30', 'TSLA:60'])
    both._open(); for (const tf of ['15', '30', '60']) both._bar('TSLA', tf, T, 50)
    tick(120)
    const a = chart('TSLA', '15', { shown: true }); tick(QUIET + 1)              // pressed
    const next = MockES.all.at(-1)
    expect(pairs(next), 'the name being typed stays apart').toEqual(['SPY:5', 'TSLA:15', 'TSLA:30', 'TSLA:60'])
    next._open(); next._bar('SPY', '5', T, 5); for (const tf of ['15', '30', '60']) next._bar('TSLA', tf, T, 51)
    const n = MockES.all.length
    typed.off(); tick(QUIET + 1)
    expect(live()).toEqual([next])
    const b = chart('TSLA', '30', { shown: true })
    expect(bars.getStatus('TSLA', '30')).toMatchObject({ connected: true, delivering: true })
    tick(QUIET * 2)
    expect(MockES.all.length, 'nothing opened for it').toBe(n)
    next._bar('TSLA', '30', T, 52); tick(20)
    expect([a.got.at(-1), b.got.at(-1)]).toEqual([51, 52])
    for (const x of row) x.off()
    tick(QUIET + 1)
    expect(pairs(MockES.all.at(-1)), 'let go: the page\'s own, without the one nobody has').toEqual(['SPY:5', 'TSLA:15', 'TSLA:30'])
  })

  it('E10 a 60m chart in extended hours beside a 5m one: each session\'s own connection', () => {
    settled()
    const n = MockES.all.length
    const a = early('TSLA', '5'), b = early('TSLA', '60', { session: 'eth' }); tick(0)
    expect(MockES.all.slice(n).map((e) => [pairs(e), /session=eth/.test(e.url)])).toEqual([[['TSLA:5'], false], [['TSLA:60'], true]])
    a.off(); b.off()
    expect(live().length).toBe(1)
  })

  it('E11 a press is under way: the early ask waits for its paint, with the chart on screen', () => {
    const { main } = settled()
    paintRule.real = true
    let frames = []
    vi.stubGlobal('requestAnimationFrame', (fn) => { frames.push(fn); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
    chart('NVDA', '5', { shown: true }); tick(REBUILD_GATHER_MS)
    early('TSLA', '5'); tick(10)
    expect(MockES.all, 'opened in front of the press\'s own paint').toEqual([main])
    const q = frames; frames = []; for (const fn of q) fn?.(0)
    tick(0)
    expect(live().map(pairs)).toEqual([['SPY:5'], ['NVDA:5', 'TSLA:5']])
    vi.unstubAllGlobals()
  })
})
