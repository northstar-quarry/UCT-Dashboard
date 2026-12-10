// ⭐⭐ (2026-12-04, production: a watchlist + 5m + 60m board, rows clicked at random 120-320 ms apart, made ~80-95
// /api/hist requests a click, most of them for symbols the member had already left)
// A SHOWN KEY THAT ALREADY PAINTS ROWS READS THE LAKE'S DEPTH ONLY ONCE THE MEMBER STAYS, AND GIVES IT UP WHEN HE LEAVES.
// The subscribe primed the lake at once (historyFeed `prime`: the pieces of the WHOLE depth, 20,000 bars, 50,000 on 60m),
// for every key shown, whatever it already held; and a depth load in flight outlived the chart that asked it.
//   P1 (red first) a switch through N symbols faster than the dwell (SHOWN_DEPTH_QUIET_MS): no prime, no lake read
//   P2 staying past the dwell: the prime and the lake's whole depth are read, and the depth joins
//   P3 (red first) leaving while the depth is in flight: its reads are aborted and its rows are NOT applied
//   P3b a caller that must not lose the load joined it (no signal): leaving does not cancel it, the rows join
//   P4 CONTROL a key with NO rows (its first paint may come from the lake) primes at once, as before
//   P5 CONTROL a scroll the member makes during the wait reads its older window at once
//   P6 the flip (a hidden subscriber shown): its owed prime waits for the dwell too
//   P8 the stayed chart's depth is a background join: it leaves the task its rows arrive in and waits out a recent press
//   P7 CONTROL a load a paint waits on that carries a leave signal (the switch's prepare) joins in the task its rows
//      arrive in, however recent the press: it is not held for input-quiet time like a typed warm
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, SHOWN_DEPTH_QUIET_MS, TYPED_JOIN_QUIET_MS } from './network'
import { keyOf } from './types'

const T0 = Date.UTC(2026, 10, 9, 21, 0)
let hadScheduler
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0)
  // the lake's `nextTask` on the fake clock: a later TASK, never a microtask (network.lakeJoinQuiet.test.js)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => setTimeout(resolve, 0)) } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.useRealTimers()
})

// 5-minute regular-session rows on the weekdays of the `days` days ending 2026-11-09
function rows5(days) {
  const out = []
  const d = new Date('2026-11-09T00:00:00Z')
  const dates = []
  while (dates.length < days) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) dates.push(d.getTime()); d.setUTCDate(d.getUTCDate() - 1) }
  for (const day of dates.reverse()) for (let k = 0; k < 78; k++) { const t = day / 1000 + 14.5 * 3600 + k * 300; out.push({ t, o: 100, h: 101, l: 99, c: 100, v: 10 }) }
  return out
}
const LAKE = rows5(20)
const TAIL = LAKE.slice(-3 * 78)
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF']

function world() {
  const clock = { press: -Infinity, input: -Infinity }
  let idles = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const request = vi.fn(async (url) => ({ ticker: decodeURIComponent(/\/api\/bars\/([^?]+)/.exec(String(url))?.[1] ?? 'SIM'), tf: '5', bars: TAIL }))
  /** the lake reads in flight: { key, opts, land() } */
  const reads = []
  const history = {
    olderBars: vi.fn((key, beforeT, opts = {}) => new Promise((resolve, reject) => {
      const read = { key, opts, land: () => resolve({ bars: LAKE.filter((b) => b.t <= beforeT) }) }
      opts.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
      reads.push(read)
    })),
    prime: vi.fn(),
  }
  const net = createNetwork({
    registry, request, history, isHidden: () => false, onVisible: () => () => {},
    idle: (fn) => { idles.push(fn); return () => { idles = idles.filter((f) => f !== fn) } },
    lastInput: () => clock.input, lastPress: () => clock.press,
  })
  const runIdle = () => { const q = idles; idles = []; q.forEach((f) => f()) }
  const flush = async () => { for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(0); await Promise.resolve() } }
  /** the key holds its first tail page before any chart shows it (the switch's prepare landed it) */
  const held = async (sym) => { const key = keyOf({ sym, tf: '5' }); await net.fetchOnce(key); await flush(); return key }
  /** a chart is shown on `key`: the store's subscribe (index._start: the network ref, then the subscribe's lake load) */
  const show = (key) => { clock.press = Date.now(); const stop = net.start(key, {}); net.lakeSeedOnSubscribe(key, { awaited: false }); return stop }
  /** the whole-depth lake loads asked (lakeSeed's: the only reads with a `yieldTask`) */
  const lakeLoads = () => reads.filter((r) => typeof r.opts.yieldTask === 'function')
  const rest = async () => { await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS + 20); runIdle(); await flush() }
  return { clock, registry, request, history, net, reads, runIdle, flush, held, show, lakeLoads, rest }
}

describe('a shown key that paints rows reads the lake only once the member stays, and gives it up when he leaves', () => {
  it('P1 a switch through N symbols faster than the dwell: no prime and no lake read for any of them', async () => {
    const w = world()
    const keys = []
    for (const sym of SYMS) keys.push(await w.held(sym))
    for (const key of keys) {
      expect(w.registry.peek(key).bars.length, 'NON-VACUITY: the chart has rows to paint').toBe(TAIL.length)
      const stop = w.show(key)
      await w.flush()
      await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS - 100)   // the member moves on before the dwell
      w.runIdle(); await w.flush()
      stop()
    }
    await w.rest()                                                    // and nothing comes later for the keys he left
    expect(w.history.prime, 'a key the member passed through primed the lake').not.toHaveBeenCalled()
    expect(w.history.olderBars, 'a key the member passed through read the lake').not.toHaveBeenCalled()
  })

  it('P2 staying past the dwell: the prime and the whole depth are read, and the depth joins', async () => {
    const w = world()
    const key = await w.held('AAA')
    const stop = w.show(key)
    await w.flush()
    expect(w.history.prime, 'the prime left before the member stayed').not.toHaveBeenCalled()
    await w.rest()
    expect(w.history.prime, 'the member stayed and the lake was never primed').toHaveBeenCalledTimes(1)
    expect(w.history.prime.mock.calls[0][0]).toBe(key)
    expect(w.lakeLoads().length, 'the member stayed and the depth was never read').toBe(1)
    w.lakeLoads()[0].land()
    await vi.advanceTimersByTimeAsync(2500)
    expect(w.registry.peek(key).bars.length, 'the depth did not join').toBe(LAKE.length)
    stop()
  })

  it('P3 leaving while the depth is in flight: the reads are aborted and the rows are not applied', async () => {
    const w = world()
    const key = await w.held('AAA')
    const stop = w.show(key)
    await w.flush()
    await w.rest()
    const load = w.lakeLoads()[0]
    expect(load, 'NON-VACUITY: the depth is in flight').toBeTruthy()
    expect(load.opts.signal?.aborted).toBe(false)
    const primeSignal = w.history.prime.mock.calls[0][1]?.signal
    expect(primeSignal?.aborted, 'NON-VACUITY: the prime carries the key\'s signal').toBe(false)
    stop()                                                            // the chart moves to another symbol
    expect(load.opts.signal.aborted, 'the lake read of a symbol the chart left stayed in flight').toBe(true)
    expect(primeSignal.aborted, 'the prime of a symbol the chart left stayed in flight').toBe(true)
    load.land()                                                       // its bytes arrive anyway
    await vi.advanceTimersByTimeAsync(2500)
    expect(w.registry.peek(key).bars.length, 'the rows of a read the chart had left were applied').toBe(TAIL.length)
    expect(w.net.lakePending(key), 'an abandoned load is still due, not settled').toBe(true)
  })

  it('P3b a caller that must not lose the load joined it: leaving does not cancel it', async () => {
    const w = world()
    const key = await w.held('AAA')
    const stop = w.show(key)
    await w.flush()
    await w.rest()
    const load = w.lakeLoads()[0]
    w.net.lakeSeed(key)                                               // (a neighbour hold, a hover: no signal)
    stop()
    load.land()
    await vi.advanceTimersByTimeAsync(2500)
    expect(w.lakeLoads().length, 'the joiner started a second load').toBe(1)
    expect(w.registry.peek(key).bars.length, 'a load another caller still wanted was dropped').toBe(LAKE.length)
  })

  it('P4 CONTROL a key with no rows primes at once: its first paint may come from the lake', async () => {
    const w = world()
    const key = keyOf({ sym: 'AAA', tf: '5' })
    const stop = w.net.start(key, {})
    expect(w.history.prime, 'a key with nothing to paint must prime the lake at its open').toHaveBeenCalledTimes(1)
    const [k, o] = w.history.prime.mock.calls[0]
    expect(k).toBe(key)
    expect([o.wanted(), o.signal.aborted], 'its chart waits on it').toEqual([true, false])
    stop()
    expect([o.wanted(), o.signal.aborted], 'and leaves').toEqual([false, true])
  })

  it('P5 CONTROL a scroll the member makes during the wait reads its older window at once', async () => {
    const w = world()
    const key = await w.held('AAA')
    const stop = w.show(key)
    await w.flush()
    const res = w.net.scrollBack(key)                                 // 'urgent': the member scrolled back
    await w.flush()
    expect(w.reads.length, 'a scroll-back waited for the dwell').toBe(1)
    w.reads[0].land()
    await w.flush()
    await res
    expect(w.registry.peek(key).bars.length).toBeGreaterThan(TAIL.length)
    stop()
  })

  it('P7 CONTROL the load of a paint with a leave signal joins in the task its rows arrive in', async () => {
    const w = world()
    const key = await w.held('AAA')
    const ctl = new AbortController()
    w.clock.press = Date.now(); w.clock.input = Date.now()            // the press that asked for this chart
    w.net.lakeSeed(key, { awaited: true, signal: ctl.signal, own: true })
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(w.lakeLoads().length, 'NON-VACUITY: the load was asked without a task of delay').toBe(1)
    w.lakeLoads()[0].land()
    for (let i = 0; i < 20; i++) await Promise.resolve()              // that task's promise reactions only: no timer
    expect(w.registry.peek(key).bars.length, 'a first frame waited for input-quiet time').toBe(LAKE.length)
  })

  it('P8 the depth of a chart the member stayed on joins in a task of its own, once the press is quiet', async () => {
    const w = world()
    const key = await w.held('AAA')
    const stop = w.show(key)
    await w.flush()
    await w.rest()
    w.clock.press = Date.now()                                        // a press elsewhere on the board, 0 ms ago
    w.lakeLoads()[0].land()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(w.registry.peek(key).bars.length, 'the join ran inside the task its rows arrived in, inside a press').toBe(TAIL.length)
    await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS + 50)
    expect(w.registry.peek(key).bars.length).toBe(LAKE.length)
    stop()
  })

  it('P6 the flip: a hidden subscriber shown pays its owed prime after the dwell, not at the press', async () => {
    const w = world()
    const key = keyOf({ sym: 'AAA', tf: '5' })
    const stop = w.net.start(key, { hidden: true })
    await w.flush()
    w.clock.press = Date.now()                                        // the press that flips the layer
    stop.setHidden(false)
    await w.flush()
    expect(w.history.prime, 'the flip primed the whole depth inside the press').not.toHaveBeenCalled()
    await w.rest()
    expect(w.history.prime).toHaveBeenCalledTimes(1)
    stop()
  })
})
