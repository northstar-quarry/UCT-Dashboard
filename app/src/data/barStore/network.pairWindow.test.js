// (2026-12-06, production) A live currency pair's 3 s tail poll re-read the 8 h mutable window every time: 482 one-minute
// bars (~45 KB) per open chart every 3 s. While its answers carry `live_poll_ms` it re-reads one hour
// (`PAIR_MUTABLE_WINDOW_S`); a stock, and a pair whose live feed stopped, keep the 8 h window.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, MUTABLE_WINDOW_S, PAIR_MUTABLE_WINDOW_S } from './network'
import { keyOf } from './types'

const T0 = Date.UTC(2026, 11, 6, 14, 0)          // Sunday 09:00 ET: a pair trades, a stock does not
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function server({ live = true } = {}) {
  const st = { live }
  const answer = (url) => {
    const m = /since=(\d+)/.exec(url)
    const since = m ? Number(m[1]) : null
    const now = Math.floor(Date.now() / 1000)
    const bars = []
    for (let t = Math.floor((now - 12 * 3600) / 60) * 60; t < Math.floor(now / 60) * 60; t += 60) {
      if (since == null || t > since) bars.push({ t, o: 100, h: 101, l: 99, c: 100.5, v: 10 })
    }
    return {
      bars, contract: 1, grid: 'eth-clock', series_rev: null, history_rev: null,
      verified_through: null, sealed_through: null, complete_through: null, developing: null,
      ...(st.live ? { live_poll_ms: 3000 } : {}),
    }
  }
  return { st, answer }
}

async function run(sym, srv, ms = 20_000) {
  const key = keyOf({ sym, tf: '1' })
  const calls = []
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({
    registry, isHidden: () => false, onVisible: () => () => {},
    request: async (url) => { calls.push(url); return srv.answer(url) },
  })
  net.start(key)
  await vi.advanceTimersByTimeAsync(ms)
  const tail = registry.getSnapshot(key).bars.at(-1).t
  return { calls, tail, registry, key, net }
}
const sinceOf = (url) => Number(/since=(\d+)/.exec(url)[1])

describe('a live pair re-reads one hour, not eight', () => {
  it('BTCUSD with live_poll_ms: every poll after the first asks since = tail - 1 h', async () => {
    const { calls, tail, net, key } = await run('BTCUSD', server())
    const polls = calls.slice(1)
    expect(polls.length).toBeGreaterThan(2)
    for (const u of polls) expect(tail - sinceOf(u)).toBeLessThanOrEqual(PAIR_MUTABLE_WINDOW_S + 120)
    net.stop(key)
  })
  it('CONTROL: the same pair without live_poll_ms keeps the 8 h window', async () => {
    const { calls, tail, net, key } = await run('BTCUSD', server({ live: false }), 120_000)
    const polls = calls.slice(1)
    expect(polls.length).toBeGreaterThan(0)
    for (const u of polls) expect(tail - sinceOf(u)).toBeGreaterThanOrEqual(MUTABLE_WINDOW_S - 120)
    net.stop(key)
  })
  it('the window widens again once the live feed stops', async () => {
    const srv = server()
    const { calls, net, key, registry } = await run('BTCUSD', srv)
    srv.st.live = false
    const n = calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    const tail = registry.getSnapshot(key).bars.at(-1).t
    const later = calls.slice(n + 1)
    expect(later.length).toBeGreaterThan(0)
    for (const u of later) expect(tail - sinceOf(u)).toBeGreaterThanOrEqual(MUTABLE_WINDOW_S - 300)
    net.stop(key)
  })
})
