// (2026-12-26) A coin's chart through a restart, at the store: the stand-in server watched the newest candles from the
// middle, so they move the price and never lose what the page had seen; web's first answer replaces them.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'

const C = Date.UTC(2026, 11, 26, 2, 30) / 1000
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function chart(tf, at) {
  vi.setSystemTime(at)
  const st = {}
  const key = keyOf({ sym: 'BTCUSD', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({
    registry, isHidden: () => false, onVisible: () => () => {},
    request: async () => ({
      ticker: 'BTCUSD', tf, source: 'FMP', refresh_state: 'fresh', newest_bar_is_forming: true,
      contract: 1, grid: 'plain', session: null, series_rev: null, history_rev: null,
      verified_through: null, sealed_through: null, complete_through: null,
      bars: [...st.rows, st.dev], developing: { ...st.dev, rev: Date.now() }, live_price: st.dev.c, live_poll_ms: 1000,
      ...(st.partial ? { partial_from: st.partial } : {}),
    }),
  })
  const shown = (t) => {
    const s = registry.getSnapshot(key)
    const b = s.developing?.t === t ? s.developing : s.bars.find((x) => x.t === t)
    return b && [b.o, b.h, b.l, b.c]
  }
  return { st, key, net, shown }
}

describe('a coin candle that closed', () => {
  it('becomes the vendor candle web sends for it', async () => {
    const { st, key, net, shown } = chart('5', (C + 290) * 1000)
    st.rows = []
    st.dev = { t: C, o: 100, h: 110, l: 95, c: 105, v: 50 }
    net.start(key)
    await vi.advanceTimersByTimeAsync(11_500)
    st.rows = [{ t: C, o: 100, h: 111, l: 94, c: 107.5, v: 70 }]
    st.dev = { t: C + 300, o: 107, h: 108, l: 107, c: 108, v: 1 }
    for (let ms = 0; ms < 5000 && !shown(C + 300); ms += 50) await vi.advanceTimersByTimeAsync(50)
    expect(shown(C)).toEqual([100, 111, 94, 107.5])                 // in the very answer that closed it
    net.stop(key)
  })

  it('also when the answer that opened the next candle did not have it yet', async () => {
    const { st, key, net, shown } = chart('5', (C + 290) * 1000)
    st.rows = []
    st.dev = { t: C, o: 100, h: 110, l: 95, c: 105, v: 50 }
    net.start(key)
    await vi.advanceTimersByTimeAsync(11_500)
    st.dev = { t: C + 300, o: 107, h: 108, l: 107, c: 108, v: 1 }
    await vi.advanceTimersByTimeAsync(3000)
    expect(shown(C)).toEqual([100, 110, 95, 105])
    st.rows = [{ t: C, o: 100, h: 111, l: 94, c: 107.5, v: 70 }]
    await vi.advanceTimersByTimeAsync(3000)
    expect(shown(C)).toEqual([100, 111, 94, 107.5])
    net.stop(key)
  })
})

describe('a coin candle answered by the stand-in', () => {
  it('that closes during the restart keeps its open and range, and gives way to web', async () => {
    const { st, key, net, shown } = chart('5', (C + 290) * 1000)
    const before = { t: C - 300, o: 99, h: 101, l: 98, c: 100, v: 9 }
    st.rows = [before]
    st.dev = { t: C, o: 100, h: 110, l: 95, c: 105, v: 50 }
    net.start(key)
    await vi.advanceTimersByTimeAsync(1500)
    expect(shown(C)).toEqual([100, 110, 95, 105])
    await vi.advanceTimersByTimeAsync(10_000)
    st.partial = C                                                  // web is down: this server saw its last seconds
    st.rows = [before, { t: C, o: 106, h: 107, l: 106, c: 107, v: 1 }]
    st.dev = { t: C + 300, o: 107, h: 108, l: 107, c: 108, v: 1 }
    await vi.advanceTimersByTimeAsync(3000)
    expect(shown(C)).toEqual([100, 110, 95, 107])
    expect(shown(C + 300)).toEqual([107, 108, 107, 108])
    st.partial = null                                               // web is back, with the whole of it
    st.rows = [before, { t: C, o: 100, h: 111, l: 95, c: 107.5, v: 70 }]
    await vi.advanceTimersByTimeAsync(3000)
    expect(shown(C)).toEqual([100, 111, 95, 107.5])
    net.stop(key)
  })

  it('a day under way never takes the last 24 hours as its range', async () => {
    const { st, key, net, shown } = chart('D', (C + 100) * 1000)
    const day = Date.UTC(2026, 11, 26) / 1000
    st.rows = [{ t: '2026-12-25', o: 90, h: 130, l: 80, c: 100, v: 9 }]
    st.dev = { t: '2026-12-26', o: 100, h: 110, l: 95, c: 105, v: 50 }
    net.start(key)
    await vi.advanceTimersByTimeAsync(1500)
    st.partial = '2026-12-26'
    st.dev = { t: '2026-12-26', o: 91, h: 130, l: 80, c: 106, v: 60 }
    await vi.advanceTimersByTimeAsync(12_000)
    expect(shown(day)).toEqual([100, 110, 95, 106])
    net.stop(key)
  })
})
