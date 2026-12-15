// ⭐⭐ (2026-12-15, the low-end rig in a live session) THE LIVE READOUTS' RE-RENDER ON A MEASURED SLOW DEVICE (lib/liveUiTell).
//   U1 a fast device (no probe, or a probe answering false) is told AT ONCE, in the caller's task: unchanged
//   U2 a slow device: never in the caller's task, never while input is recent, once it is quiet; the latest tell per feed;
//      every feed's tell in ONE flush
//   U3 a slow device: at most one flush per LIVE_UI_CADENCE_MS
//   P1 the price stream, slow device: the price is in the snapshot at once and the bar store's DATA feed is told at once;
//      the readouts are not told in the message's task, and are told once input is quiet
//   P2 the price stream, fast device: every subscriber told at once in the message's task, as before
//   P3 pushed quotes, slow device: every readout whose symbol moved in ANY batch since its last tell is told (none lost),
//      a readout whose symbol did not move is not
//   R1 the REST poll, slow device: its prices are in the store at once; its readers are told in the input-quiet flush
//   B1 the chart header's bar price, slow device: shown after the input-quiet flush, with the newest tick
//   D1 the bar store's live feed subscribes to the price stream as a DATA subscriber (its candle is never held back)
// Mutation proofs (remote runs): `liveUiTell` always running `fn` at once -> U2, U3, P1, P3, R1 red; `_notifyListeners`
// telling every subscriber at once -> P1 red; `_flush`'s quiet wait removed (`_flush()` straight from the timer) -> U2,
// P1 red; the cadence gap removed (`wait` 0) -> U3 red; `_pushedUntold` replaced per batch -> P3 red; the bar hook always
// on rAF -> B1 red; `liveUiTell` always queueing -> U1, P2 red; liveFeed's `{ data: true }` removed -> D1 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('./realtimeCandle', () => ({ applyTick: vi.fn(), applyBarClose: vi.fn(), applyCorrection: vi.fn() }))
const barSubs = vi.hoisted(() => [])
vi.mock('./barsStreamManager', () => ({
  subscribe: (sym, tf, cbs) => { barSubs.push({ sym, tf, ...cbs }); return () => {} },
}))

import * as mgr from './priceStreamManager'
import { liveUiTell, setLiveUiSlowProbe, liveUiTellStats, __resetLiveUiTellForTests } from './liveUiTell'
import { noteBoardInput, HIDDEN_QUIET_MS, __resetKeptCatchUpForTests } from '../components/chart/boardVisibility'
import { LIVE_UI_CADENCE_MS } from '../utils/streamStatus'
import { registerTickers, getSnapshot as restSnapshot, subscribe as restSubscribe, __resetForTest as resetRest } from '../hooks/livePriceStore'
import useRealtimeBarPrices from '../hooks/useRealtimeBarPrices'
import { createLiveFeed } from '../data/barStore/liveFeed'
import { createRegistry } from '../data/barStore/registry'
import { fakeStream, fakeCandle } from '../data/barStore/testing/fakeFeeds'
import { keyOf } from '../data/barStore/types'

class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  emitOpen() { this.onopen?.() }
  emitMessage(obj) { this.onmessage?.({ data: JSON.stringify(obj) }) }
}
const open = () => FakeEventSource.instances.filter((es) => !es.closed)
const QUIET = HIDDEN_QUIET_MS
const slow = (on) => setLiveUiSlowProbe(() => on)
/** The pool connected and its first tell done (fast: no probe yet); the throttle window behind it. */
function connected() {
  vi.advanceTimersByTime(mgr.REBUILD_DEBOUNCE_MS + 10)
  const es = open()[0]
  es.emitOpen()
  vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + QUIET + 50)
  return es
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  globalThis.EventSource = FakeEventSource
  mgr._resetForTests()
  __resetLiveUiTellForTests()
  __resetKeptCatchUpForTests()
  barSubs.length = 0
})
afterEach(() => {
  mgr._resetForTests()
  __resetLiveUiTellForTests()
  vi.useRealTimers()
})

describe('liveUiTell', () => {
  it('U1 a fast device is told at once, in the caller\'s task (no probe; a probe answering false)', () => {
    const fn = vi.fn()
    liveUiTell('a', fn)
    expect(fn).toHaveBeenCalledTimes(1)
    slow(false)
    liveUiTell('a', fn)
    liveUiTell('b', fn, { sync: true })
    expect(fn).toHaveBeenCalledTimes(3)
    expect(liveUiTellStats()).toMatchObject({ slow: false, once: 3, queued: 0, flushes: 0 })
  })

  it('U2 a slow device: not in the caller\'s task, not while input is recent; once quiet, the latest per feed, all in one flush', () => {
    slow(true)
    const a1 = vi.fn(), a2 = vi.fn(), b = vi.fn()
    noteBoardInput()                                     // a key, now
    liveUiTell('a', a1)
    liveUiTell('b', b)
    liveUiTell('a', a2)                                  // the same feed again: the newer tell stands
    expect(a1).not.toHaveBeenCalled()
    expect(a2, 'told in the caller\'s task').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET - 20)
    expect(a2, 'told while the member was still pressing').not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(a2, 'NON-VACUITY: told once input is quiet').toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(a1, 'a replaced tell ran too').not.toHaveBeenCalled()
    expect(liveUiTellStats()).toMatchObject({ slow: true, flushes: 1, queued: 2, coalesced: 1 })
  })

  it('U3 a slow device: at most one flush per LIVE_UI_CADENCE_MS', () => {
    slow(true)
    const fn = vi.fn()
    liveUiTell('a', fn)
    vi.advanceTimersByTime(1)
    expect(fn, 'NON-VACUITY: the first flush (no input)').toHaveBeenCalledTimes(1)
    liveUiTell('a', fn)
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS - 100)
    expect(fn, 'a second flush within the cadence').toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(150)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})

describe('the price stream through liveUiTell', () => {
  it('P1 slow device: the snapshot and the DATA feed at once; the readouts not in the message task, once input is quiet', () => {
    const ui = vi.fn(), data = vi.fn()
    mgr.subscribe(['AAPL'], ui)
    mgr.subscribe(['AAPL'], data, { data: true })
    const es = connected()
    ui.mockClear(); data.mockClear()
    slow(true)
    noteBoardInput()
    es.emitMessage({ AAPL: { price: 2 } })
    expect(mgr.getSnapshot().prices.AAPL.price, 'the price is current at once (any render reads it)').toBe(2)
    expect(data, 'the bar store\'s live feed waited').toHaveBeenCalledTimes(1)
    expect(ui, 'a readout re-rendered in the message\'s task, in front of the next key').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET - 20)
    expect(ui).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(ui, 'NON-VACUITY: told once input is quiet').toHaveBeenCalledTimes(1)
  })

  it('P2 fast device: every subscriber is told at once, in the message\'s task, as before', () => {
    const ui = vi.fn(), data = vi.fn()
    mgr.subscribe(['AAPL'], ui)
    mgr.subscribe(['AAPL'], data, { data: true })
    const es = connected()
    ui.mockClear(); data.mockClear()
    slow(false)
    noteBoardInput()
    es.emitMessage({ AAPL: { price: 3 } })
    expect(ui).toHaveBeenCalledTimes(1)
    expect(data).toHaveBeenCalledTimes(1)
  })

  it('P3 pushed quotes, slow device: every readout whose symbol moved in any batch is told, none other', () => {
    const a = vi.fn(), m = vi.fn(), t = vi.fn(), data = vi.fn()
    mgr.subscribe(['AAPL'], a)
    mgr.subscribe(['MSFT'], m)
    mgr.subscribe(['TSLA'], t)
    mgr.subscribe(['AAPL'], data, { data: true })
    connected()
    for (const f of [a, m, t, data]) f.mockClear()
    slow(true)
    noteBoardInput()
    mgr.applyPushedQuotes({ AAPL: { price: 5, volume: 1, trade_ts: Date.now() } })
    mgr.applyPushedQuotes({ MSFT: { price: 6, volume: 1, trade_ts: Date.now() } })
    expect(data, 'the data feed of a moved symbol is told at once').toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET + 50)
    expect(a, 'a symbol of the first batch was lost').toHaveBeenCalledTimes(1)
    expect(m).toHaveBeenCalledTimes(1)
    expect(t, 'a symbol that did not move re-rendered').not.toHaveBeenCalled()
  })
})

describe('the REST poll and the bar price through liveUiTell', () => {
  afterEach(() => { resetRest() })

  it('R1 slow device: the poll\'s prices are in the store at once; its readers are told in the input-quiet flush', async () => {
    resetRest()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ AAPL: { price: 7 } }) }))
    slow(true)
    noteBoardInput()
    const seen = vi.fn()
    restSubscribe(seen)
    registerTickers(['AAPL'])
    for (let i = 0; i < 12; i++) await Promise.resolve()
    expect(restSnapshot().AAPL, 'NON-VACUITY: the poll answered').toEqual({ price: 7 })
    expect(seen, 'the readers re-rendered in the poll\'s task').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET + 50)
    expect(seen).toHaveBeenCalled()
  })

  it('B1 slow device: the chart header\'s bar price shows after the input-quiet flush, with the newest tick', () => {
    slow(true)
    const { result } = renderHook(() => useRealtimeBarPrices(['SYN']))
    const s = barSubs.find((x) => x.sym === 'SYN')
    noteBoardInput()
    act(() => {
      s.onBar({ sym: 'SYN', tf: '1', bar: { t: 60000, c: 10 } })
      s.onBar({ sym: 'SYN', tf: '1', bar: { t: 60000, c: 11 } })
    })
    act(() => { vi.advanceTimersByTime(QUIET - 20) })
    expect(result.current.SYN, 'shown while the member was still pressing').toBeUndefined()
    act(() => { vi.advanceTimersByTime(60) })
    expect(result.current.SYN?.price, 'NON-VACUITY: shown once input is quiet, the newest tick').toBe(11)
  })
})

describe('the candle\'s data is never held back', () => {
  it('D1 the bar store\'s live feed subscribes to the price stream as a DATA subscriber', () => {
    const seen = []
    const prices = { subscribe: (tickers, cb, opts) => { seen.push(opts); return () => {} }, getSnapshot: () => ({ prices: {} }) }
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const off = createLiveFeed({ registry, stream: fakeStream(), candle: fakeCandle(), prices }).attach(keyOf({ sym: 'DAT', tf: '1' }))
    expect(seen, 'NON-VACUITY: the feed subscribed to the prices').toHaveLength(1)
    expect(seen[0], 'the candle\'s tick fallback would wait for the readouts\' input-quiet flush').toEqual({ data: true })
    off()
  })
})
