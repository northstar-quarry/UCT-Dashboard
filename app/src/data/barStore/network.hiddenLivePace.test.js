// (2026-12-08 audit) The double buffer's hidden layer held the habitual next timeframe and followed the server's live
// cadence, so every breadth chart polled two timeframes at ~2 s. A key only hidden layers hold keeps the ordinary
// cadence; shown, it asks at once and resumes the live cadence from that answer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { INTRADAY_POLL_MS } from '../../utils/intradayTailPoll'

const T0 = Date.UTC(2026, 11, 8, 15, 0, 0, 0)          // Tuesday 10:00 ET, in session
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function answer() {
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = Math.floor((now - 1800) / 60) * 60; t <= Math.floor(now / 60) * 60; t += 60) bars.push({ t, o: 1, h: 2, l: 0, c: 1, v: 0 })
  return { bars, live: 'live', live_poll_ms: 2000, contract: 1, grid: 'rth', series_rev: null, history_rev: null,
    verified_through: null, sealed_through: null, complete_through: null, developing: null }
}

function board() {
  const asks = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({
    registry, isHidden: () => false, onVisible: () => () => {},
    request: async (url) => { asks.push({ url, at: Date.now() }); return answer() },
  })
  return { asks, net }
}

describe('a live series held only by a hidden layer', () => {
  it('CONTROL: a shown live key follows the server cadence', async () => {
    const b = board()
    const k = keyOf({ sym: 'NYSE:NA', tf: '5' })
    const stop = b.net.start(k)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(b.asks.length).toBeGreaterThan(15)
    stop()
  })

  it('polls at the ordinary cadence while hidden, and asks at once when shown', async () => {
    const b = board()
    const k = keyOf({ sym: 'NYSE:NA', tf: '30' })
    const stop = b.net.start(k, { hidden: true })
    await vi.advanceTimersByTimeAsync(60_000)
    const hiddenAsks = b.asks.length
    expect(hiddenAsks).toBeLessThanOrEqual(1 + Math.ceil(60_000 / INTRADAY_POLL_MS) + 1)
    const shownAt = Date.now()
    stop.setHidden(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(b.asks.length).toBe(hiddenAsks + 1)                    // the switch lands on a fresh tail
    expect(b.asks[b.asks.length - 1].at - shownAt).toBeLessThan(50)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(b.asks.length).toBeGreaterThan(hiddenAsks + 5)          // and the live cadence resumes
    stop()
  })
})
