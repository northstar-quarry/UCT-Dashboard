import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('./realtimeCandle', () => ({
  applyTick: vi.fn(),
  applyBarClose: vi.fn(),
  applyCorrection: vi.fn(),
}))

import * as realtimeCandle from './realtimeCandle'
import * as mgr from './priceStreamManager'
import { ensurePressClock, __resetPressClockForTests } from './pressClock'
import { LIVE_UI_CADENCE_MS } from '../utils/streamStatus'

class FakeEventSource {
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.listeners = {}
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.closed = false
    FakeEventSource.instances.push(this)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.readyState = 2; this.closed = true }
  emitOpen() { this.readyState = 1; this.onopen?.() }
  emitMessage(obj) { this.onmessage?.({ data: JSON.stringify(obj) }) }
  emitEvent(type, obj) { for (const fn of this.listeners[type] || []) fn({ data: JSON.stringify(obj) }) }
  emitError() { this.onerror?.() }
}

function openInstances() {
  return FakeEventSource.instances.filter(es => !es.closed)
}

function flushRebuild() {
  vi.advanceTimersByTime(mgr.REBUILD_DEBOUNCE_MS + 10)
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  globalThis.EventSource = FakeEventSource
  mgr._resetForTests()
})

afterEach(() => {
  mgr._resetForTests()
  vi.useRealTimers()
})

describe('subscriptions → union → buckets', () => {
  it('two subscribers share ONE connection carrying the deduped sorted union', () => {
    mgr.subscribe(['NVDA', 'AAPL'], () => {})
    mgr.subscribe(['AAPL', 'MSFT'], () => {})
    flushRebuild()
    const open = openInstances()
    expect(open).toHaveLength(1)
    expect(open[0].url).toBe('/api/stream/prices?tickers=AAPL,MSFT,NVDA')
  })

  it('unions above 50 tickers split into buckets of at most 50', () => {
    const many = Array.from({ length: 120 }, (_, i) => `T${String(i).padStart(3, '0')}`)
    mgr.subscribe(many, () => {})
    flushRebuild()
    const open = openInstances()
    expect(open).toHaveLength(3)
    for (const es of open) {
      const n = es.url.split('=')[1].split(',').length
      expect(n).toBeLessThanOrEqual(50)
    }
  })

  it('last unsubscribe closes every connection', () => {
    const un1 = mgr.subscribe(['AAPL'], () => {})
    const un2 = mgr.subscribe(['MSFT'], () => {})
    flushRebuild()
    expect(openInstances()).toHaveLength(1)
    un1(); un2()
    flushRebuild()
    expect(openInstances()).toHaveLength(0)
  })

  it('rapid subscribe/unsubscribe inside the debounce window causes ONE rebuild', () => {
    const un = mgr.subscribe(['AAPL'], () => {})
    un()
    mgr.subscribe(['AAPL', 'MSFT'], () => {})
    mgr.subscribe(['NVDA'], () => {})
    flushRebuild()
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.instances[0].url).toBe('/api/stream/prices?tickers=AAPL,MSFT,NVDA')
  })

  it('a bucket whose ticker list is unchanged across a rebuild keeps its EventSource', () => {
    mgr.subscribe(['AAPL', 'MSFT'], () => {})
    flushRebuild()
    const first = openInstances()[0]
    // Adding a subscriber with the SAME tickers → union unchanged → no reconnect
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    expect(openInstances()).toHaveLength(1)
    expect(openInstances()[0]).toBe(first)
  })

  it('empty ticker lists never open a connection', () => {
    mgr.subscribe([], () => {})
    flushRebuild()
    expect(openInstances()).toHaveLength(0)
  })

  it('an unchanged bucket is reused even when its index shifts', () => {
    const bBlock = Array.from({ length: 50 }, (_, i) => `B${String(i).padStart(2, '0')}`)
    mgr.subscribe(bBlock, () => {})
    flushRebuild()
    expect(openInstances()).toHaveLength(1)
    const bEs = openInstances()[0]
    // A-block sorts BEFORE the B-block → B-block shifts index 0 → 1, content unchanged
    const aBlock = Array.from({ length: 50 }, (_, i) => `A${String(i).padStart(2, '0')}`)
    mgr.subscribe(aBlock, () => {})
    flushRebuild()
    expect(openInstances()).toHaveLength(2)
    expect(openInstances()).toContain(bEs)   // fails under positional matching
    expect(bEs.closed).toBe(false)
  })
})

describe('event fanout + snapshot', () => {
  it('price messages merge into the snapshot and notify listeners', () => {
    const listener = vi.fn()
    mgr.subscribe(['AAPL', 'MSFT'], listener)
    flushRebuild()
    const es = openInstances()[0]
    es.emitOpen()
    es.emitMessage({ AAPL: { price: 101.5, change_pct: 1.2 } })
    expect(listener).toHaveBeenCalled()
    expect(mgr.getSnapshot().prices.AAPL.price).toBe(101.5)
    es.emitMessage({ MSFT: { price: 402 } })
    // AAPL survives later messages (accumulator, not replacement)
    expect(mgr.getSnapshot().prices.AAPL.price).toBe(101.5)
    expect(mgr.getSnapshot().prices.MSFT.price).toBe(402)
  })

  it('snapshot reference only changes when data changes', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es = openInstances()[0]
    es.emitOpen()
    es.emitMessage({ AAPL: { price: 1 } })
    const snap1 = mgr.getSnapshot()
    expect(mgr.getSnapshot()).toBe(snap1)  // stable between publishes
    es.emitMessage({ AAPL: { price: 2 } })
    expect(mgr.getSnapshot()).not.toBe(snap1)
  })

  it('connected is true only when every bucket is open', () => {
    const many = Array.from({ length: 60 }, (_, i) => `T${String(i).padStart(2, '0')}`)
    mgr.subscribe(many, () => {})
    flushRebuild()
    const [es1, es2] = openInstances()
    es1.emitOpen()
    expect(mgr.getSnapshot().connected).toBe(false)
    es2.emitOpen()
    expect(mgr.getSnapshot().connected).toBe(true)
  })

  it('stale/fresh transitions maintain the global stale set', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es = openInstances()[0]
    es.emitOpen()
    es.emitEvent('stale', { sym: 'AAPL' })
    expect(mgr.getSnapshot().staleSymbols.has('AAPL')).toBe(true)
    es.emitEvent('fresh', { sym: 'AAPL' })
    expect(mgr.getSnapshot().staleSymbols.has('AAPL')).toBe(false)
  })

  it('candle events hit realtimeCandle exactly once each', () => {
    realtimeCandle.applyTick.mockClear()
    realtimeCandle.applyBarClose.mockClear()
    // Two subscribers of the SAME symbol share one bucket by construction —
    // this asserts one listener registration/apply per event (guarding against
    // accidental double addEventListener), which is the only dedup this
    // architecture needs: per-subscriber apply cannot exist here.
    mgr.subscribe(['AAPL'], () => {})
    mgr.subscribe(['AAPL'], () => {})   // second consumer of the SAME ticker
    flushRebuild()
    const es = openInstances()[0]
    es.emitOpen()
    es.emitEvent('tick', { sym: 'AAPL', price: 100, vol: 5, ts: 1 })
    expect(realtimeCandle.applyTick).toHaveBeenCalledTimes(1)
    es.emitEvent('bar_close', { sym: 'AAPL', tf: '1', bar: { t: 0, c: 100, v: 5 } })
    expect(realtimeCandle.applyBarClose).toHaveBeenCalledTimes(1)
  })
})

describe('reconnect + watchdog', () => {
  it('onerror backs off 5s → 10s → 20s (capped) and reconnects the bucket', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es1 = openInstances()[0]
    es1.emitOpen()
    es1.emitError()
    expect(mgr.getSnapshot().connected).toBe(false)
    expect(openInstances()).toHaveLength(0)
    vi.advanceTimersByTime(5000 + 10)
    expect(openInstances()).toHaveLength(1)   // reconnected after 5s
    const es2 = openInstances()[0]
    es2.emitError()
    vi.advanceTimersByTime(5000 + 10)
    expect(openInstances()).toHaveLength(0)   // second retry waits 10s, not 5s
    vi.advanceTimersByTime(5000)
    expect(openInstances()).toHaveLength(1)
    // Third error: delay is now 20000 (capped) — and a fourth stays capped
    const es3 = openInstances()[0]
    es3.emitError()
    vi.advanceTimersByTime(10000 + 10)
    expect(openInstances()).toHaveLength(0)   // 10s is no longer enough
    vi.advanceTimersByTime(10000)
    expect(openInstances()).toHaveLength(1)   // reconnected at 20s
    const es4 = openInstances()[0]
    es4.emitError()
    vi.advanceTimersByTime(20000 + 10)
    expect(openInstances()).toHaveLength(1)   // still 20s — cap does not grow
  })

  it('prices persist across a reconnect (never cleared)', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es = openInstances()[0]
    es.emitOpen()
    es.emitMessage({ AAPL: { price: 55 } })
    es.emitError()
    expect(mgr.getSnapshot().prices.AAPL.price).toBe(55)
  })

  it('watchdog force-reconnects a silently dead bucket', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es1 = openInstances()[0]
    es1.emitOpen()
    // No events (not even heartbeat) for > STREAM_WATCHDOG_MS (30s) → sweep kills it
    vi.advanceTimersByTime(45000)
    const open = openInstances()
    expect(open).toHaveLength(1)
    expect(open[0]).not.toBe(es1)
    expect(es1.closed).toBe(true)
  })

  it('heartbeats keep the watchdog satisfied', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const es1 = openInstances()[0]
    es1.emitOpen()
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(10000)
      es1.emitEvent('heartbeat', {})
    }
    expect(openInstances()[0]).toBe(es1)  // never replaced
    expect(es1.closed).toBe(false)
  })
})

describe('recovery: reconnectNow and isConnected', () => {
  it('reopens every bucket at once, with the backoff reset, after an error had it waiting', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const first = openInstances()[0]
    first.emitOpen()
    expect(mgr.isConnected()).toBe(true)
    first.emitError() // now waiting on a backoff timer
    expect(mgr.isConnected()).toBe(false)
    expect(openInstances()).toHaveLength(0)
    mgr.reconnectNow()
    expect(openInstances()).toHaveLength(1)
    expect(openInstances()[0]).not.toBe(first)
    vi.advanceTimersByTime(60000) // the old backoff timer must not open a second connection
    expect(openInstances()).toHaveLength(1)
    openInstances()[0].emitOpen()
    expect(mgr.isConnected()).toBe(true)
  })

  it('closes a connection that looks open but is dead, and reports not connected until it reopens', () => {
    mgr.subscribe(['AAPL'], () => {})
    flushRebuild()
    const first = openInstances()[0]
    first.emitOpen()
    mgr.reconnectNow()
    expect(first.closed).toBe(true)
    expect(mgr.isConnected()).toBe(false)
  })

  it('with nothing subscribed there is nothing to wait for', () => {
    expect(mgr.isConnected()).toBe(true)
    expect(() => mgr.reconnectNow()).not.toThrow()
  })
})

// ⚡ (2026-12-13, the normal-PC sweep: the pool's resubscribe ran 40-112 ms inside switches, re-rendering every price consumer
// for a connection flag; MOS's typed switch waited 82 ms behind it)
//   Q1 a rebuild that moves nothing a consumer reads tells nobody and keeps the snapshot (React re-renders no one)
//   Q2 a connection-only change (the new connection opening right after a switch) is current in the snapshot at once and
//      told in a task of its own once input is quiet, never in the connection's own task; a price is still told at once
// Mutation proof (remote runs): `_refreshSnapshot` always making a new object -> Q1 red; `_publishConnection` calling
// `_publish()` at once -> Q2 red.
const QUIET = mgr.CONNECTION_TELL_QUIET_MS
const press = () => { ensurePressClock(); window.dispatchEvent(new Event('pointerdown')) }

describe('a connection-only change is told off the switch path', () => {
  beforeEach(() => { __resetPressClockForTests() })

  it('Q1 a rebuild that moves nothing tells nobody and keeps the snapshot object', () => {
    const first = vi.fn()
    mgr.subscribe(['AAPL'], first)
    flushRebuild()
    openInstances()[0].emitOpen()
    openInstances()[0].emitMessage({ AAPL: { price: 1 } })
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + QUIET + 50)
    expect(first, 'NON-VACUITY: told of the price').toHaveBeenCalled()
    first.mockClear()
    const snap = mgr.getSnapshot()
    // a second consumer of the same ticker (a chart header on the row): the union is the same, the bucket kept
    mgr.subscribe(['AAPL'], () => {})
    vi.advanceTimersByTime(mgr.REBUILD_DEBOUNCE_MS + LIVE_UI_CADENCE_MS + QUIET + 50)
    expect(openInstances(), 'the bucket kept its connection').toHaveLength(1)
    expect(mgr.getSnapshot(), 'a new snapshot re-renders every consumer').toBe(snap)
    expect(first, 'a rebuild that moved nothing re-rendered the consumers').not.toHaveBeenCalled()
  })

  it('Q2 the new connection opening right after a switch is told once input is quiet, not in its own task', () => {
    const listener = vi.fn()
    mgr.subscribe(['AAPL'], listener)
    flushRebuild()
    openInstances()[0].emitOpen()
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + QUIET + 50)
    expect(listener, 'NON-VACUITY: the first open is told').toHaveBeenCalledTimes(1)
    // the switch: a new symbol's header subscribes, the pool rebuilds, the new connection opens under the member's keys
    mgr.subscribe(['MSFT'], () => {})
    flushRebuild()
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + QUIET + 50)
    listener.mockClear()
    const es = openInstances()[0]
    expect(es.url).toBe('/api/stream/prices?tickers=AAPL,MSFT')
    expect(mgr.getSnapshot().connected).toBe(false)
    press()
    es.emitOpen()
    expect(mgr.getSnapshot().connected, 'the snapshot is current at once').toBe(true)
    expect(listener, 'every consumer re-rendered in the connection\'s own task').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET - 20)
    expect(listener, 'told while the member was still pressing').not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(listener, 'NON-VACUITY: told once input is quiet').toHaveBeenCalledTimes(1)
    // CONTROL: a price is told at once (the throttle's leading edge), as before
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + 10)
    listener.mockClear()
    es.emitMessage({ AAPL: { price: 2 } })
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
