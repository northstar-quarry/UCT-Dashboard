// ⭐ LEADING EDGE, THEN ONE ANIMATION FRAME (2026-11-25, objective 2; since 2026-11-30 a timer at the gap's end: X1). A developing bar used to wait for a
// trailing 250 ms timer; the first frame of a burst now dispatches at once, the rest coalesce to one
// dispatch per pair per animation frame, and a long main-thread task backs the gap off toward the cap.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as bars from './barsStreamManager'

class MockES {
  static instances = []
  constructor(url) { this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null; this.closed = false; MockES.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _open() { if (this.onopen) this.onopen() }
  _emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
}

// a hand-driven animation-frame queue: `frame()` runs what is queued, at the clock it is given
let rafQ = []
const frame = () => { const q = rafQ; rafQ = []; q.forEach(({ cb }) => cb(performance.now())) }
const KEY = 'uct.liveCadenceMs'
let hidden = false

beforeEach(() => {
  MockES.instances = []
  global.EventSource = MockES
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  rafQ = []
  let id = 0
  global.requestAnimationFrame = (cb) => { id += 1; rafQ.push({ id, cb }); return id }
  global.cancelAnimationFrame = (n) => { rafQ = rafQ.filter((x) => x.id !== n) }
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  localStorage.removeItem(KEY)
  bars._resetForTests()
})
afterEach(() => {
  bars._resetForTests()
  vi.useRealTimers()
  delete global.requestAnimationFrame
  delete global.cancelAnimationFrame
  localStorage.removeItem(KEY)
  delete document.hidden
})

const open = (sym = 'AAPL', tf = '1') => {
  const got = []
  bars.subscribe(sym, tf, { onBar: (d) => got.push(d.bar.c) })
  bars._flushRebuild()
  const es = MockES.instances[MockES.instances.length - 1]
  es._open()
  return { got, es, dev: (c, t = 1, s = sym) => es._emit('bar', { sym: s, tf, bar: { t, o: 1, h: 1, l: 1, c, v: 1 } }) }
}

describe('developing bars: leading edge, then one dispatch per animation frame', () => {
  it('an isolated developing frame is dispatched at once, not after a hold', () => {
    const { got, dev } = open()
    dev(1.1)
    expect(got).toEqual([1.1])
  })

  it('a burst: the first at once, the rest coalesced to the newest on the next frame', () => {
    const { got, dev } = open()
    dev(1.1); dev(1.2); dev(1.3)
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(17)
    frame()
    expect(got).toEqual([1.1, 1.3])
    frame()
    expect(got).toEqual([1.1, 1.3])          // nothing left: no duplicate, no further frames asked for
    expect(rafQ.length).toBe(0)
  })

  it('at most one dispatch per pair per frame: a frame inside the gap waits for the next one', () => {
    const { got, dev } = open()
    dev(1.1)
    dev(1.2)
    frame()                                  // the same instant: the 16 ms gap has not passed
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(16)
    frame()
    expect(got).toEqual([1.1, 1.2])
  })

  // ⚡ (2026-11-30, live tick -> paint p50 ~32 ms) flushed from a rAF callback, the bar's series.update() asked for its draw
  // from inside a frame callback: drawn a whole frame later. The coalesced frame now goes in a TIMER task at its gap's end.
  it("X1 the coalesced frame is flushed by a timer at its gap's end, never inside an animation frame", () => {
    const { got, dev } = open()
    dev(1.1)
    const spy = vi.spyOn(globalThis, 'setTimeout')
    dev(1.2)
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(15)
    expect(got, 'inside the gap: still one dispatch per pair per gap').toEqual([1.1])
    vi.advanceTimersByTime(1)
    expect(got).toEqual([1.1, 1.2])
    expect(rafQ.length, 'no animation frame asked for').toBe(0)
    // ONE timer, armed for the gap's end: never a 0 ms loop polling the gap
    expect(spy.mock.calls.filter(([, ms]) => ms != null && ms < 250).map(([, ms]) => ms)).toEqual([16])
    spy.mockRestore()
  })

  // (2026-12-31) a chart that is shown takes what waits: the first picture was an older price's, and the newest came up to 250 ms behind it
  it('takeNow: what waits for the gap goes on at once, once, and only this pair\'s', () => {
    const got = { AAPL: [], MSFT: [] }
    for (const s of ['AAPL', 'MSFT']) bars.subscribe(s, '1', { onBar: (d) => got[s].push(d.bar.c) })
    bars._flushRebuild()
    const es = MockES.instances.at(-1), dev = (s, c) => es._emit('bar', { sym: s, tf: '1', bar: { t: 1, o: 1, h: 1, l: 1, c, v: 1 } })
    es._open()
    bars.takeNow('AAPL', '1')
    expect(got.AAPL, 'nothing waits').toEqual([])
    for (const c of [1.1, 1.2, 1.3]) { dev('AAPL', c); dev('MSFT', c) }
    expect(got).toEqual({ AAPL: [1.1], MSFT: [1.1] })
    bars.takeNow('aapl', 1)
    expect(got).toEqual({ AAPL: [1.1, 1.3], MSFT: [1.1] })
    bars.takeNow('AAPL', '1')
    expect(got.AAPL).toEqual([1.1, 1.3])
    vi.advanceTimersByTime(10)
    bars.takeNow('AAPL', '1')
    dev('MSFT', 1.4)
    vi.advanceTimersByTime(6)
    expect(got, 'the other one at its gap\'s end').toEqual({ AAPL: [1.1, 1.3], MSFT: [1.1, 1.4] })
    dev('AAPL', 1.5); dev('AAPL', 1.6)
    vi.advanceTimersByTime(8)
    bars.takeNow('AAPL', '1')
    dev('AAPL', 1.7)
    vi.advanceTimersByTime(15)
    expect(got.AAPL, 'the gap starts anew').toEqual([1.1, 1.3, 1.5, 1.6])
    vi.advanceTimersByTime(300)
    expect(got, 'and nothing is told twice').toEqual({ AAPL: [1.1, 1.3, 1.5, 1.6, 1.7], MSFT: [1.1, 1.4] })
  })

  it('takeNow: 60 minutes of the extended hours are a pair of their own', () => {
    const got = { rth: [], eth: [] }
    for (const s of ['rth', 'eth']) bars.subscribe('AAPL', '60', { session: s, onBar: (d) => got[s].push(d.bar.c) })
    bars._flushRebuild()
    for (const es of MockES.instances) { es._open(); for (const c of [1.1, 1.2]) es._emit('bar', { sym: 'AAPL', tf: '60', bar: { t: 1, o: 1, h: 1, l: 1, c, v: 1 } }) }
    expect(got).toEqual({ rth: [1.1], eth: [1.1] })
    bars.takeNow('AAPL', '60', 'eth')
    expect(got).toEqual({ rth: [1.1], eth: [1.1, 1.2] })
  })

  // (2027-01-01) a list row the mouse passed: its newest candle came within the gap, the row was left, and at the gap's end nobody was there
  /** Readers of AAPL 1m, one of MSFT 1m; each has had the first of two candles, the second waits for the gap. */
  function waiting(readers) {
    const got = { other: [] }, off = {}
    for (const [name, opts] of Object.entries(readers)) {
      got[name] = []
      off[name] = bars.subscribe('AAPL', '1', { onBar: (d) => { got[name].push(d.bar.c); opts.told?.(off[name], got[name]) }, keeps: opts.keeps })
    }
    bars.subscribe('MSFT', '1', { onBar: (d) => got.other.push(d.bar.c) })
    bars._flushRebuild()
    const es = MockES.instances.at(-1), dev = (s, c) => es._emit('bar', { sym: s, tf: '1', bar: { t: 1, o: 1, h: 1, l: 1, c, v: 1 } })
    es._open()
    for (const c of [1.1, 1.2]) { dev('AAPL', c); dev('MSFT', c) }
    for (const a of Object.values(got)) expect(a).toEqual([1.1])
    return { got, off, dev }
  }

  it('a reader that keeps what it is told takes along what waits; the others of the pair keep the page\'s pace', () => {
    const { got, off, dev } = waiting({ store: { keeps: true }, head: {} })
    off.store()
    expect(got, 'the header still reads the pair: its gap goes on').toEqual({ store: [1.1, 1.2], head: [1.1], other: [1.1] })
    off.store()
    expect(got.store, 'left twice: nothing').toEqual([1.1, 1.2])
    vi.advanceTimersByTime(300)
    dev('AAPL', 1.3)
    expect(got, 'nothing is told twice, and nothing to one that left').toEqual({ store: [1.1, 1.2], head: [1.1, 1.2, 1.3], other: [1.1, 1.2] })
  })

  it('...and when it is the last one: nobody is left, and only this pair', () => {
    const { got, off, dev } = waiting({ store: { keeps: true } })
    off.store()
    expect(got).toEqual({ store: [1.1, 1.2], other: [1.1] })
    dev('AAPL', 1.3); dev('AAPL', 1.4)
    off.store()
    vi.advanceTimersByTime(300)
    expect(got).toEqual({ store: [1.1, 1.2], other: [1.1, 1.2] })
  })

  it('one that left while nothing waited is told nothing when it leaves again later', () => {
    const { got, off, dev } = waiting({ store: { keeps: true }, head: {} })
    vi.advanceTimersByTime(300)
    off.store()
    dev('AAPL', 1.3); dev('AAPL', 1.4)
    off.store()
    vi.advanceTimersByTime(300)
    expect(got).toEqual({ store: [1.1, 1.2], head: [1.1, 1.2, 1.3, 1.4], other: [1.1, 1.2] })
  })

  it('CONTROL a reader that draws is told nothing when it leaves, last one or not: its chart may show another ticker by then', () => {
    const { got, off } = waiting({ one: {}, two: {} })
    off.one(); off.two()
    vi.advanceTimersByTime(300)
    expect(got).toEqual({ one: [1.1], two: [1.1], other: [1.1, 1.2] })
  })

  it.each([['the last one of its pair', {}], ['beside another one', { head: {} }]])('a reader that leaves again while it is told what waits, %s, is told once', (_name, more) => {
    const { got, off } = waiting({ store: { keeps: true, told: (leave, had) => { if (had.length > 1) leave() } }, ...more })
    off.store()
    vi.advanceTimersByTime(300)
    expect(got).toEqual({ store: [1.1, 1.2], other: [1.1, 1.2], ...(more.head ? { head: [1.1, 1.2] } : {}) })
  })

  it('a reader that leaves while it is told at the gap\'s end breaks nothing', () => {
    const { got } = waiting({ one: { told: (leave, had) => { if (had.length === 2) leave() } }, two: {} })
    vi.advanceTimersByTime(300)
    expect(got).toEqual({ one: [1.1, 1.2], two: [1.1, 1.2], other: [1.1, 1.2] })
  })

  it('each pair has its own leading edge', () => {
    const a = []; const b = []
    bars.subscribe('AAPL', '1', { onBar: (d) => a.push(d.bar.c) })
    bars.subscribe('MSFT', '1', { onBar: (d) => b.push(d.bar.c) })
    bars._flushRebuild()
    const es = MockES.instances[MockES.instances.length - 1]
    es._open()
    es._emit('bar', { sym: 'AAPL', tf: '1', bar: { t: 1, o: 1, h: 1, l: 1, c: 1.1, v: 1 } })
    es._emit('bar', { sym: 'MSFT', tf: '1', bar: { t: 1, o: 2, h: 2, l: 2, c: 2.1, v: 1 } })
    expect(a).toEqual([1.1])
    expect(b).toEqual([2.1])
  })

  it('a pair quiet for longer than the gap dispatches its next frame at once', () => {
    const { got, dev } = open()
    dev(1.1)
    vi.advanceTimersByTime(40)
    dev(1.2)
    expect(got).toEqual([1.1, 1.2])
  })

  it('a final bar still goes at once, and replaces what was pending for its bucket', () => {
    const { got, es, dev } = open()
    dev(1.1); dev(1.2)
    es._emit('bar', { sym: 'AAPL', tf: '1', bar: { t: 1, o: 1, h: 1, l: 1, c: 1.25, v: 2, final: true } })
    expect(got).toEqual([1.1, 1.25])
    vi.advanceTimersByTime(20); frame()
    expect(got).toEqual([1.1, 1.25])
  })

  it('a hidden page (no animation frames) flushes what is pending on a timer at the cap', () => {
    const { got, dev } = open()
    hidden = true
    dev(1.1); dev(1.2)
    expect(got).toEqual([1.1])
    expect(rafQ.length).toBe(0)
    vi.advanceTimersByTime(249)
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(1)
    expect(got).toEqual([1.1, 1.2])
  })
})

describe('the draw-cost guard: a long main-thread task backs the gap off toward the cap', () => {
  it('after long tasks the gap reaches the cap (250 ms) and a burst is held that long', () => {
    const { got, dev } = open()
    for (let i = 0; i < 5; i++) bars._noteLongTask(80, performance.now())
    dev(1.1); dev(1.2)
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(200); frame()
    expect(got).toEqual([1.1])                 // 200 ms < the 250 ms gap
    vi.advanceTimersByTime(50); frame()
    expect(got).toEqual([1.1, 1.2])
  })

  it('a task under 50 ms is not a long task', () => {
    const { got, dev } = open()
    bars._noteLongTask(30, performance.now())
    dev(1.1); dev(1.2)
    vi.advanceTimersByTime(17); frame()
    expect(got).toEqual([1.1, 1.2])
  })

  it('the gap recovers after quiet time: halved every 2 s without a long task', () => {
    const { got, dev } = open()
    for (let i = 0; i < 5; i++) bars._noteLongTask(80, performance.now())
    vi.advanceTimersByTime(bars.LONG_TASK_RECOVER_MS * 5)   // 250 -> 125 -> 62.5 -> 31 -> 16
    dev(1.1); dev(1.2)
    vi.advanceTimersByTime(17); frame()
    expect(got).toEqual([1.1, 1.2])
  })

  it('the per-browser cap (uct.liveCadenceMs) bounds the backoff', () => {
    localStorage.setItem(KEY, '100')
    const { got, dev } = open()
    for (let i = 0; i < 5; i++) bars._noteLongTask(80, performance.now())
    dev(1.1); dev(1.2)
    vi.advanceTimersByTime(99); frame()
    expect(got).toEqual([1.1])
    vi.advanceTimersByTime(1); frame()
    expect(got).toEqual([1.1, 1.2])
  })
})
