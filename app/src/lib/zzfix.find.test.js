// REVIEW SCRATCH (never merged)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { REBUILD_GATHER_MS, QUICK_MAX, QUICK_WINDOW_MS } from './streamRebuildDelay'
import * as bars from './zzfix_barsStreamManager'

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


const beat = (ms) => { for (let t = 0; t < ms; t += 5000) { tick(5000); live().forEach((e) => e._emit('heartbeat', {})) } }
describe('review', () => {
  // the pointer rests on the very row the page already has ahead (the next row of the list), before the regroup of the last switch
  function pointerOnNextRow() {
    const { spy, main } = settled()
    const a = chart('AAPL', '5', { shown: true })              // the switch
    const nextRow = bars.subscribe('NEXT', '5', { ahead: true, onBar: () => {} })
    tick(REBUILD_GATHER_MS)
    carrying('AAPL:5')[0]._open(); carrying('AAPL:5')[0]._bar('AAPL', '5', T, 5)
    tick(150)
    const e = early('NEXT'); tick(1)                           // (the hover's 120 ms are over)
    const own = carrying('NEXT:5')[0]
    own._open(); own._bar('NEXT', '5', T, 7)
    tick(QUIET + 50)                                           // the regroup: the charts, and NEXT as a row ahead
    const all = MockES.all.at(-1)
    expect(pairs(all)).toEqual(['AAPL:5', 'NEXT:5', 'SPY:5'])
    all._open(); for (const s of ['SPY', 'AAPL', 'NEXT']) all._bar(s, '5', T, 8)
    tick(bars.RETIRE_MS + 100)
    return { spy, main, a, nextRow, e, own, all }
  }
  it('K1 the early ask of a row that is also a row ahead lets go: its own connection closes', () => {
    const { e, own, all } = pointerOnNextRow()
    beat(5000); e.off()                                        // prefetch EARLY_LIVE_MS: nobody opened it
    beat(600_000)                                              // ten minutes of a member who only watches
    expect({ open: live().map(pairs), own: own.closed, all: all.closed }).toEqual({ open: [['AAPL:5', 'NEXT:5', 'SPY:5']], own: true, all: false })
  })
  it('K1b control: a row that is not a row ahead', () => {
    const { spy } = settled()
    const e = early('LONE'); tick(1)
    const own = carrying('LONE:5')[0]; own._open(); own._bar('LONE', '5', T, 7)
    beat(5000); e.off(); beat(5000)
    expect(live().length).toBe(1); expect(spy.got).toBeTruthy()
  })
  it('K2 a row ahead the server refused (at 80% load): the replaced connection goes once every chart is delivered', () => {
    const { main } = settled()
    const refused = bars.subscribe('REF', '5', { ahead: true, onBar: () => {} })
    tick(QUIET)
    const one = MockES.all.at(-1); one._open(); one._bar('SPY', '5', T, 2)          // REF never comes: refused
    tick(bars.RETIRE_MS + 10)
    expect(main.closed).toBe(true)
    const a = chart('AAPL', '5', { shown: true }); tick(QUIET + 100)
    const two = MockES.all.at(-1)
    expect(pairs(two)).toEqual(['AAPL:5', 'REF:5', 'SPY:5'])
    two._open(); two._bar('SPY', '5', T, 3); two._bar('AAPL', '5', T, 3)
    tick(10)
    expect({ oldClosed: one.closed, open: live().length }).toEqual({ oldClosed: true, open: 1 })
    refused(); a.off()
  })
  // an old connection that died without a word (a network change): nothing came on it for 30 s; does a regroup's new one still ask?
  it('K3 the replaced connection had been silent for 40 s and the new one brings no frame within RETIRE_MS: the gap is asked', () => {
    const { spy, main } = settled()
    for (let i = 0; i < 8; i++) tick(5000)                     // 40 s: no frame, no heartbeat (the watchdog waits for 45)
    expect(main.closed).toBe(false)
    const a = chart('AAPL', '5', { shown: true }); tick(QUIET + 100)
    const next = MockES.all.at(-1); expect(pairs(next)).toContain('SPY:5')
    next._open(); next._bar('AAPL', '5', T, 3)
    tick(bars.RETIRE_MS + bars.REJOIN_KICK_MS + 500)
    const st = bars.getStatus('SPY', '5')
    expect({ gaps: spy.gaps.length > 0, liveSince: st.liveSince }, JSON.stringify(st)).toEqual({ gaps: true, liveSince: null })
    a.off()
  })
})
