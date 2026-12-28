// (2026-12-28) A live coin's charts read the moment the server says its price changed (lib/coinPush), together.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { PUSH_BACKSTOP_MS } from '../../lib/coinPush'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 6, 14, 0, 0, 0)) })
afterEach(() => { vi.useRealTimers() })

function answer(url, live) {
  const now = Math.floor(Date.now() / 1000)
  const step = /tf=D/.test(url) ? 86400 : 60
  const bars = []
  for (let i = 5; i >= 0; i--) bars.push({ t: Math.floor(now / step) * step - i * step, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return { bars, contract: 1, grid: 'eth-clock', series_rev: null, history_rev: null, verified_through: null,
    sealed_through: null, complete_through: null, developing: null, ...(live ? { live_poll_ms: 1000 } : {}) }
}
function board({ live = true, pushLive = true, wait = 0 } = {}) {
  const asks = [], cbs = new Map(), state = { live, pushLive, hidden: false }
  const net = createNetwork({
    registry: createRegistry({ ctx: () => ({ nowMs: Date.now() }) }), isHidden: () => state.hidden, onVisible: () => () => {},
    request: async (url) => { asks.push({ url, at: Date.now() }); if (wait) await new Promise((r) => setTimeout(r, wait)); return answer(url, state.live) },
    push: { on: (s, cb) => { const k = `${s} ${cbs.size}`; cbs.set(k, cb); return () => cbs.delete(k) }, live: () => state.pushLive },
  })
  return { asks, net, cbs, state, push: () => { for (const cb of cbs.values()) cb() } }
}
const K1 = keyOf({ sym: 'BTCUSD', tf: '1' }), KD = keyOf({ sym: 'BTCUSD', tf: 'D' })

describe('a pushed coin', () => {
  it('the 1-minute and the day chart ask at once, in the same instant, and only once a message', async () => {
    const b = board()
    b.net.start(K1); b.net.start(KD)
    await vi.advanceTimersByTimeAsync(700)
    const n = b.asks.length
    b.push()
    await vi.advanceTimersByTimeAsync(5)
    expect(b.asks.length).toBe(n + 2)
    expect(b.asks[n].at).toBe(b.asks[n + 1].at)
    await vi.advanceTimersByTimeAsync(1500)
    expect(b.asks.length).toBe(n + 2)                          // its own clock waits meanwhile
    b.net.stop(K1); b.net.stop(KD)
    expect(b.cbs.size).toBe(0)
  })
  it('with no message it still asks every few seconds; with no stream, every second as before', async () => {
    const b = board()
    b.net.start(K1)
    await vi.advanceTimersByTimeAsync(100)
    const n = b.asks.length
    await vi.advanceTimersByTimeAsync(4 * PUSH_BACKSTOP_MS)
    expect(b.asks.length - n).toBe(4)
    b.state.pushLive = false
    await vi.advanceTimersByTimeAsync(PUSH_BACKSTOP_MS)
    const m = b.asks.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(b.asks.length - m).toBe(5)
    b.net.stop(K1)
  })
  it('a message while an answer is on its way is asked right behind it, never beside it', async () => {
    const b = board({ wait: 400 })
    b.net.start(K1)
    await vi.advanceTimersByTimeAsync(1000)
    const n = b.asks.length
    b.push()
    await vi.advanceTimersByTimeAsync(100)
    b.push(); b.push()
    expect(b.asks.length).toBe(n + 1)
    await vi.advanceTimersByTimeAsync(320)
    expect(b.asks.length).toBe(n + 2)
    await vi.advanceTimersByTimeAsync(1500)
    expect(b.asks.length).toBe(n + 2)
    b.net.stop(K1)
  })
  it('a burst of messages is one read every so often, not one each', async () => {
    const b = board()
    b.net.start(K1)
    await vi.advanceTimersByTimeAsync(1000)
    const n = b.asks.length
    for (let i = 0; i < 20; i++) { b.push(); await vi.advanceTimersByTimeAsync(50) }
    expect(b.asks.length - n).toBeLessThanOrEqual(4)
    expect(b.asks.length - n).toBeGreaterThanOrEqual(2)
    b.net.stop(K1)
  })
  it('a chart only a hidden layer holds, a hidden page and a coin that is not live are not hurried', async () => {
    for (const [opts, start, hide] of [[{}, { hidden: true }, false], [{}, {}, true], [{ live: false }, {}, false]]) {
      const b = board(opts)
      b.net.start(K1, start)
      await vi.advanceTimersByTimeAsync(1000)
      b.state.hidden = hide
      const n = b.asks.length
      b.push()
      await vi.advanceTimersByTimeAsync(100)
      expect(b.asks.length).toBe(n)
      b.net.stop(K1)
    }
  })
  it('a stock listens to nothing', () => {
    const b = board({ live: false })
    b.net.start(keyOf({ sym: 'AAPL', tf: '1' }))
    expect(b.cbs.size).toBe(0)
  })
})
