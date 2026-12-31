// (2026-12-30) getStatus(..., look): the same answer, and nothing kept of the question. The switch report asks once a frame where a chart
// stands with its running candle (data/barStore/liveFeed candleState, lib/switchSpeed `live`). An ordinary question keeps what it found for
// the next one (once delivering, a pair stays so up to BARS_LIVE_DISENGAGE_MS without a bar; else a bar within BARS_LIVE_STALE_MS makes it
// so), so asked in a short break of the connection, or in a long silence, it changes what the pair is afterwards.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as bars from './barsStreamManager'
import { __resetServerClockForTests } from './serverClock'

class MockES {
  static instances = []
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; MockES.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _open() { this.onopen?.() }
  _emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: JSON.stringify(data) })) }
}
const NOW = Date.UTC(2026, 11, 30, 15, 0, 10)
let real
beforeEach(() => {
  MockES.instances = []; real = globalThis.EventSource; globalThis.EventSource = MockES
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  __resetServerClockForTests({ wall: () => Date.now(), mono: () => Date.now() })
  bars._resetForTests()
})
afterEach(() => { bars._resetForTests(); __resetServerClockForTests(); globalThis.EventSource = real; vi.useRealTimers() })

const open = () => MockES.instances.filter((e) => !e.closed)
const say = (es, t = NOW) => es._emit('bar', { sym: 'THIN', tf: '1', bar: { t: Math.floor(t / 60000) * 60000, o: 1, h: 1, l: 1, c: 1, v: 1 } })
const status = (look) => bars.getStatus('THIN', '1', undefined, look)
/** On to `at` ms after NOW, with the server's heartbeats. */
function until(at) {
  while (Date.now() < NOW + at) { vi.advanceTimersByTime(Math.min(10_000, NOW + at - Date.now())); open().forEach((e) => e._emit('heartbeat', {})) }
}
function delivering() {
  bars._resetForTests(); MockES.instances = []; vi.setSystemTime(NOW)
  bars.subscribe('THIN', '1', {})
  bars._flushRebuild()
  const es = open()[0]
  es._open(); say(es)
  expect(status(true)).toMatchObject({ connected: true, delivering: true, liveSince: NOW })
  return es
}
const nobody = () => {}, looking = () => status(true), asking = () => status()

describe('a look at a pair\'s status keeps nothing', () => {
  it('in a short break of the connection', () => {
    const after = (ask) => {
      const es = delivering()
      status()
      es.onerror({})
      ask()
      until(20_000)
      open()[0]._open()
      until(bars.BARS_LIVE_STALE_MS + 10_000)
      return status().delivering
    }
    expect([after(nobody), after(looking)]).toEqual([true, true])
    expect(after(asking), 'CONTROL an ordinary question there does').toBe(false)
  })

  it('in a long silence', () => {
    const after = (ask) => {
      const es = delivering()
      until(bars.BARS_LIVE_DISENGAGE_MS + 5_000)
      ask()
      until(bars.BARS_LIVE_DISENGAGE_MS + 6_000)
      say(es, Date.now())
      return status().liveSince
    }
    expect(after(looking)).toBe(after(nobody))
    expect(after(asking), 'CONTROL an ordinary question there does').not.toBe(after(nobody))
  })

  it('the same answer as the ordinary question', () => {
    expect(status(true)).toEqual(status())
    const es = delivering()
    for (const at of [0, 60_000, bars.BARS_LIVE_STALE_MS + 5_000, bars.BARS_LIVE_DISENGAGE_MS + 5_000]) {
      until(at)
      const seen = status(true)
      expect(seen, `${at} ms`).toEqual(status())
    }
    es.onerror({})
    const seen = status(true)
    expect(seen).toEqual(status())
    expect(seen.connected).toBe(false)
  })
})
