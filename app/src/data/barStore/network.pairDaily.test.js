// (2026-12-06, production) BTCUSD's day candle froze at the price it opened with (46,113.59) while every 5 s poll answered
// the moving live price (46,060.01) in `developing` with a newer `rev`.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'

const T0 = Date.UTC(2026, 11, 6, 19, 32)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

function server() {
  const st = { c: 46113.59, n: 0 }
  const answer = () => {
    st.n++
    const dev = { t: '2026-12-06', o: 43019.67, h: 47126.227, l: 42935.332, c: st.c, v: 15167507658, rev: Date.now() }
    return {
      ticker: 'BTCUSD', tf: 'D', source: 'FMP', refresh_state: 'fresh', newest_bar_is_forming: true,
      contract: 1, grid: 'plain', session: null, series_rev: null, history_rev: null,
      verified_through: null, sealed_through: null, complete_through: null, developing: dev,
      bars: [
        { t: '2026-12-04', o: 44000, h: 46000, l: 43000, c: 45410.38, v: 1 },
        { t: '2026-12-05', o: 45410.38, h: 45840.53, l: 40869.49, c: 43031.58, v: 35401590002 },
        { ...dev },
      ],
      live_price: st.c, live_poll_ms: 5000, provisional_from: '2026-12-06',
    }
  }
  return { st, answer }
}

describe('a pair day candle follows the live price', () => {
  it('the developing close moves with each 5 s answer', async () => {
    const srv = server()
    const key = keyOf({ sym: 'BTCUSD', tf: 'D' })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const calls = []
    const net = createNetwork({
      registry, isHidden: () => false, onVisible: () => () => {},
      request: async (url) => { calls.push(url); return srv.answer(url) },
    })
    net.start(key)
    await vi.advanceTimersByTimeAsync(1000)
    const first = registry.getSnapshot(key)
    expect(first.developing?.c ?? first.bars.at(-1).c).toBeCloseTo(46113.59, 2)
    srv.st.c = 46060.01
    await vi.advanceTimersByTimeAsync(12_000)
    const s = registry.getSnapshot(key)
    const shown = s.developing ? s.developing.c : s.bars.at(-1).c
    expect({ calls: calls.length, shown, devSrc: s.developing?.src, devRev: s.developing?.rev }).toMatchObject({ shown: 46060.01 })
    net.stop(key)
  })
})
