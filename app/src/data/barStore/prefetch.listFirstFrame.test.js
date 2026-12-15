// ⛔⛔ (2026-12-15, the breadth sweep) AN INTRADAY LIST WARM ASKS THE FIRST FRAME, NEVER THE WHOLE DEPTH.
// The breadth drill warms the rows on screen at its chart's timeframe through `prefetchListDeep`, and it asked
// `fullBarsFor(tf)`: bars=30000 on 5m, bars=20000 on 1m. A click on a row whose warm still waited in the lane joined it and
// raised it to the chart's rank, so the chart's FIRST read was that deep read (WD 5m 1,501 ms, AGYS 5m 2.3 s, MYGN 1m
// 3.7 s on bars-api). Now an intraday list warm asks the view's first-paint count; the depth is read after the paint.
//   LF1 1m / 5m / 15m: every /api/bars ask of the warm is the first-paint count (never fullBarsFor)
//   LF2 CONTROL D keeps its deep warm (a daily chart's first paint is its whole depth)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { firstPaintBarsFor, fullBarsFor } from '../../utils/barsBackfill'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

async function boot() {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const { createPrefetch } = await import('./prefetch')
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  return { server, store, pf }
}
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
const drain = (w) => w.server.drain({ advance: () => tick(1500) })

describe('a list warm of an intraday timeframe asks the first frame (the breadth drill)', () => {
  for (const tf of ['1', '5', '15']) {
    it(`LF1 ${tf}m: the rows on screen are asked at the first-paint count, never the full depth`, async () => {
      expect(fullBarsFor(tf), 'NON-VACUITY: the full depth is not the first frame').toBeGreaterThan(firstPaintBarsFor(tf, false))
      fakeDb._clear()
      const w = await boot()
      w.pf.prefetchListDeep(['WD', 'AGYS', 'MYGN'], { tfs: [tf], cap: 60, priority: true })
      await drain(w)
      const asked = w.server.calls.filter((c) => !c.q.history && c.q.tf === tf)
      expect(asked.map((c) => c.q.sym).sort(), 'NON-VACUITY: every row was asked').toEqual(['AGYS', 'MYGN', 'WD'])
      for (const c of asked) expect(c.q.bars, `${c.q.sym} ${tf}m`).toBe(firstPaintBarsFor(tf, false))
    })
  }

  it('LF2 CONTROL a daily list warm still asks the whole daily depth', async () => {
    const w = await boot()
    w.pf.prefetchListDeep(['WD'], { tfs: ['D'], priority: true })
    await drain(w)
    const asked = w.server.calls.filter((c) => c.q.tf === 'D' && c.q.sym === 'WD')
    expect(asked.length).toBeGreaterThan(0)
    expect(Math.max(...asked.map((c) => c.q.bars))).toBe(fullBarsFor('D'))
  })
})
