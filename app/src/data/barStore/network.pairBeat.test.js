// (2026-12-06) Owner: "get the charts to match and flow properly with each other". A live pair's 1-minute chart and its
// day chart each polled on their own timer from whenever they mounted, so one board showed two prices for up to a poll.
// A live pair now asks on the shared wall-clock beat (`onBeat`): both charts read the server's one live price together.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { onBeat } from '../../utils/intradayTailPoll'

const T0 = Date.UTC(2026, 11, 6, 14, 0, 0, 0)          // Sunday: a pair trades, a stock does not
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function answer(url, { live }) {
  const daily = /tf=D/.test(url) || /_D\b/.test(url)
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  if (daily) {
    for (let d = 5; d >= 0; d--) bars.push({ t: Math.floor(now / 86400) * 86400 - d * 86400, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  } else {
    for (let t = Math.floor((now - 3600) / 60) * 60; t <= Math.floor(now / 60) * 60; t += 60) bars.push({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  }
  return { bars, contract: 1, grid: 'eth-clock', series_rev: null, history_rev: null, verified_through: null,
    sealed_through: null, complete_through: null, developing: null, ...(live ? { live_poll_ms: 3000 } : {}) }
}

function board({ sym = 'BTCUSD', live = true } = {}) {
  const asks = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({
    registry, isHidden: () => false, onVisible: () => () => {},
    request: async (url) => { asks.push({ url, at: Date.now() }); return answer(url, { live }) },
  })
  return { asks, net, registry, sym }
}

describe('onBeat', () => {
  it('lands on the next multiple of the period, at least half a period away', () => {
    expect(onBeat(3000, 10_000)).toBe(2000)        // -> 12,000
    expect(onBeat(3000, 10_600)).toBe(4400)        // 12,000 is 1.4 s away (< 1.5 s): -> 15,000
    expect(onBeat(3000, 12_000)).toBe(3000)
    for (let n = 0; n < 6000; n += 137) {
      const d = onBeat(3000, n)
      expect((n + d) % 3000).toBe(0)
      expect(d).toBeGreaterThanOrEqual(1500)
      expect(d).toBeLessThanOrEqual(4500)
    }
  })
  it('a bad period is handed back unchanged', () => {
    expect(onBeat(0, 5)).toBe(0)
    expect(onBeat(NaN, 5)).toBeNaN()
  })
})

describe("a live pair's charts ask in the same instant", () => {
  it('the 1-minute chart and the day chart, mounted 1.3 s apart, poll on the same 3 s beat', async () => {
    const b = board()
    const k1 = keyOf({ sym: 'BTCUSD', tf: '1' })
    const kd = keyOf({ sym: 'BTCUSD', tf: 'D' })
    b.net.start(k1)
    await vi.advanceTimersByTimeAsync(1300)
    b.net.start(kd)
    await vi.advanceTimersByTimeAsync(30_000)
    const urls = [...new Set(b.asks.map((a) => a.url.replace(/[?&]since=.*$/, '')))]
    expect(urls.length).toBeGreaterThanOrEqual(2)
    const all = b.asks.slice(2).map((a) => a.at)
    expect(all.length).toBeGreaterThan(10)
    for (const at of all) expect(at % 3000).toBe(0)                 // every poll after the first answers is on the beat
    b.net.stop(k1); b.net.stop(kd)
  })
  it('CONTROL: a stock keeps its own cadence (no beat)', async () => {
    const b = board({ sym: 'AAPL', live: false })
    const k = keyOf({ sym: 'AAPL', tf: '1' })
    vi.setSystemTime(Date.UTC(2026, 11, 7, 15, 0, 0, 700))   // Monday in session
    b.net.start(k)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(b.asks.length).toBeGreaterThan(1)
    expect(b.asks.slice(1).some((a) => a.at % 3000 !== 0)).toBe(true)
    b.net.stop(k)
  })
})
