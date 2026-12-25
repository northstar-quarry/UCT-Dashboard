// ⭐⭐ (2026-12-15, the low-end rig in a live session) THE LIVE READOUTS' GATE ON A MEASURED SLOW DEVICE (liveUiQueue.js, through
// the entry chunk's slot lib/liveUiGate).
//   U1 a fast device: the gate takes nothing (every store tells at once, in the caller's task: unchanged)
//   U2 a slow device: a held tell never runs in the caller's task, never while input is recent, once it is quiet; a listener
//      held twice runs once; every held tell in ONE flush
//   U3 a slow device: at most one flush per LIVE_UI_CADENCE_MS
//   U4 (2026-12-17) a slow device: no flush while a ticker is typed (LIVE_UI_TYPED_HOLD_MS after the text's last change), however
//      quiet the keys look; once the typing stopped, the flush; bounded by LIVE_UI_TYPED_MAX_MS. CONTROL: no text typed, U2.
//   P1 the price stream, slow device: the price is in the snapshot at once and a DATA listener (`liveData`) is told at once;
//      a readout is not told in the message's task, and is told once input is quiet
//   P2 the price stream, fast device: every listener told at once, in the message's task, as before
//   P3 pushed quotes, slow device: every readout whose symbol moved in ANY batch is told, a readout whose symbol did not is not
//   R1 the REST poll, slow device: its prices are in the store at once; its readers are told in the input-quiet flush
//   B1 the chart header's bar price, slow device: shown after the input-quiet flush, with the newest tick
//   D1 the bar store's live feed listens to the price stream as a DATA listener (its candle is never held back)
// Mutation proofs (remote runs): priceStreamManager `_tell` ignoring the gate -> P1, P3 red; livePriceStore `_emit` ignoring
// it -> R1 red; the bar hook always on rAF -> B1 red; the `liveData` exemption removed -> P1 red; liveFeed's `liveData` mark
// removed -> D1 red; the flush's input-quiet wait removed -> U2 red; the cadence gap removed -> U3 red; the gate taking every
// tell on any device -> U1, P2 red; the typed hold removed (`_flushUntyped` flushing at once) -> U4 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// (R2b) a new ticker's first poll leaves after the paint (livePriceStore `_pollSoon`); R1 tests what that poll does
// on the slow device, so its frame comes at once there (`paintAtOnce`); every other test keeps the real afterPaint
const paintAtOnce = vi.hoisted(() => ({ on: false }))
vi.mock('../../utils/afterPaint', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, afterPaint: (fn) => { if (paintAtOnce.on) { fn(); return () => false } return real.afterPaint(fn) } }
})
vi.mock('../../lib/realtimeCandle', () => ({ applyTick: vi.fn(), applyBarClose: vi.fn(), applyCorrection: vi.fn() }))
const barSubs = vi.hoisted(() => [])
vi.mock('../../lib/barsStreamManager', () => ({
  subscribe: (sym, tf, cbs) => { barSubs.push({ sym, tf, ...cbs }); return () => {} },
}))

import * as mgr from '../../lib/priceStreamManager'
import { installLiveUiQueue, liveUiGateTake, liveUiQueueStats, __resetLiveUiQueueForTests, LIVE_UI_TYPED_HOLD_MS, LIVE_UI_TYPED_MAX_MS } from './liveUiQueue'
import { noteTypedText, __resetTypedPaceForTests } from './typedPace'
import { setLiveUiGate } from '../../lib/liveUiGate'
import { noteBoardInput, HIDDEN_QUIET_MS, __resetKeptCatchUpForTests } from './boardVisibility'
import { LIVE_UI_CADENCE_MS } from '../../utils/streamStatus'
import { registerTickers, getSnapshot as restSnapshot, subscribe as restSubscribe, __resetForTest as resetRest } from '../../hooks/livePriceStore'
import useRealtimeBarPrices from '../../hooks/useRealtimeBarPrices'
import { createLiveFeed } from '../../data/barStore/liveFeed'
import { createRegistry } from '../../data/barStore/registry'
import { fakeStream, fakeCandle } from '../../data/barStore/testing/fakeFeeds'
import { keyOf } from '../../data/barStore/types'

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
const SLOW = { on: false }
const slow = (on) => { SLOW.on = on }
/** The pool connected and its first tell done (fast); the throttle window behind it. */
function connected() {
  vi.advanceTimersByTime(mgr.REBUILD_DEBOUNCE_MS + 10)
  const es = open()[0]
  es.emitOpen()
  vi.advanceTimersByTime(LIVE_UI_CADENCE_MS + QUIET + 50)
  return es
}
const dataListener = (fn) => { fn.liveData = true; return fn }

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  globalThis.EventSource = FakeEventSource
  mgr._resetForTests()
  __resetLiveUiQueueForTests()
  __resetKeptCatchUpForTests()
  barSubs.length = 0
  SLOW.on = false
  installLiveUiQueue(() => SLOW.on)
})
afterEach(() => {
  mgr._resetForTests()
  __resetLiveUiQueueForTests()
  setLiveUiGate(null)
  vi.useRealTimers()
})

describe('the gate', () => {
  it('U1 a fast device: the gate takes nothing', () => {
    const fn = vi.fn()
    expect(liveUiGateTake(fn)).toBe(false)
    expect(liveUiQueueStats()).toMatchObject({ slow: false, held: 0, flushes: 0 })
  })

  it('U2 a slow device: not in the caller\'s task, not while input is recent; once quiet, each listener once, all in one flush', () => {
    slow(true)
    const a = vi.fn(), b = vi.fn()
    noteBoardInput()                                     // a key, now
    expect(liveUiGateTake(a)).toBe(true)
    liveUiGateTake(b)
    liveUiGateTake(a)                                    // the same listener again: told once
    expect(a, 'told in the caller\'s task').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET - 20)
    expect(a, 'told while the member was still pressing').not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(a, 'NON-VACUITY: told once input is quiet').toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(liveUiQueueStats()).toMatchObject({ slow: true, flushes: 1, held: 2, coalesced: 1 })
  })

  it('U3 a slow device: at most one flush per LIVE_UI_CADENCE_MS', () => {
    slow(true)
    const fn = vi.fn()
    liveUiGateTake(fn)
    vi.advanceTimersByTime(1)
    expect(fn, 'NON-VACUITY: the first flush (no input)').toHaveBeenCalledTimes(1)
    liveUiGateTake(fn)
    vi.advanceTimersByTime(LIVE_UI_CADENCE_MS - 100)
    expect(fn, 'a second flush within the cadence').toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(150)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})

describe('the gate while a ticker is typed', () => {
  afterEach(() => { __resetTypedPaceForTests() })
  it('U4 no flush while the text is being typed; once it stopped, the flush; never past the cap', () => {
    __resetTypedPaceForTests({ now: () => Date.now() })
    slow(true)
    const fn = vi.fn()
    noteTypedText('G'); noteBoardInput()
    liveUiGateTake(fn)
    vi.advanceTimersByTime(QUIET + 30)
    expect(fn, 'flushed between two letters: the keys were quiet, the typist was not done').not.toHaveBeenCalled()
    noteTypedText('GL'); noteBoardInput()
    vi.advanceTimersByTime(LIVE_UI_TYPED_HOLD_MS - 50)
    expect(fn, 'flushed before Enter could come').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET + 100)
    expect(fn, 'NON-VACUITY: told once the typing stopped').toHaveBeenCalledTimes(1)
    // the cap: a text changing for longer than LIVE_UI_TYPED_MAX_MS no longer holds the flush
    liveUiGateTake(fn)
    for (let t = 0; t < LIVE_UI_TYPED_MAX_MS + LIVE_UI_CADENCE_MS + 1400; t += 200) { noteTypedText(`X${t}`); vi.advanceTimersByTime(200) }
    expect(fn, 'held past the cap').toHaveBeenCalledTimes(2)
  })
})

describe('the price stream through the gate', () => {
  it('P1 slow device: the snapshot and the DATA listener at once; a readout not in the message task, once input is quiet', () => {
    const ui = vi.fn(), data = dataListener(vi.fn())
    mgr.subscribe(['AAPL'], ui)
    mgr.subscribe(['AAPL'], data)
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

  it('P2 fast device: every listener is told at once, in the message\'s task, as before', () => {
    const ui = vi.fn(), data = dataListener(vi.fn())
    mgr.subscribe(['AAPL'], ui)
    mgr.subscribe(['AAPL'], data)
    const es = connected()
    ui.mockClear(); data.mockClear()
    noteBoardInput()
    es.emitMessage({ AAPL: { price: 3 } })
    expect(ui).toHaveBeenCalledTimes(1)
    expect(data).toHaveBeenCalledTimes(1)
  })

  it('P3 pushed quotes, slow device: every readout whose symbol moved in any batch is told, none other', () => {
    const a = vi.fn(), m = vi.fn(), t = vi.fn()
    mgr.subscribe(['AAPL'], a)
    mgr.subscribe(['MSFT'], m)
    mgr.subscribe(['TSLA'], t)
    connected()
    for (const f of [a, m, t]) f.mockClear()
    slow(true)
    noteBoardInput()
    mgr.applyPushedQuotes({ AAPL: { price: 5, volume: 1, trade_ts: Date.now() } })
    mgr.applyPushedQuotes({ MSFT: { price: 6, volume: 1, trade_ts: Date.now() } })
    expect(a, 'told in the push\'s task').not.toHaveBeenCalled()
    vi.advanceTimersByTime(QUIET + 50)
    expect(a, 'a symbol of the first batch was lost').toHaveBeenCalledTimes(1)
    expect(m).toHaveBeenCalledTimes(1)
    expect(t, 'a symbol that did not move re-rendered').not.toHaveBeenCalled()
  })
})

describe('the REST poll and the bar price through the gate', () => {
  afterEach(() => { resetRest() })

  it('R1 slow device: the poll\'s prices are in the store at once; its readers are told in the input-quiet flush', async () => {
    resetRest()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ AAPL: { price: 7 } }) }))
    slow(true)
    noteBoardInput()
    const seen = vi.fn()
    restSubscribe(seen)
    paintAtOnce.on = true
    try { registerTickers(['AAPL']) } finally { paintAtOnce.on = false }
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
  it('D1 the bar store\'s live feed listens to the price stream as a DATA listener', () => {
    const seen = []
    const prices = { subscribe: (tickers, cb) => { seen.push(cb); return () => {} }, getSnapshot: () => ({ prices: {} }) }
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const off = createLiveFeed({ registry, stream: fakeStream(), candle: fakeCandle(), prices }).attach(keyOf({ sym: 'DAT', tf: '1' }))
    expect(seen, 'NON-VACUITY: the feed listened to the prices').toHaveLength(1)
    expect(seen[0].liveData, 'the candle\'s tick fallback would wait for the readouts\' input-quiet flush').toBe(true)
    slow(true)
    expect(liveUiGateTake(seen[0]), 'the gate held a data listener').toBe(false)
    off()
  })
})
