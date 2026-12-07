// (2026-12-06, production) A list holding a currency pair keeps a live cadence while the stock market is closed: the
// pair trades every hour (api/routers/live_prices.py `_pair_rows`), and BTCUSD's row moved only every 30 s all weekend.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerTickers, __resetForTest, PAIR_LIST_POLL_MS, CLOSED_INTERVAL_MS } from './livePriceStore'

const SUNDAY_2PM_ET = Date.UTC(2026, 11, 6, 19, 0)   // the stock market fully closed
const urls = () => globalThis.fetch.mock.calls.map((c) => String(c[0]))

describe('a list with a pair polls every 5 s while stocks are closed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(SUNDAY_2PM_ET)
    __resetForTest()
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, headers: { get: () => null }, json: () => Promise.resolve({ BTCUSD: { price: Math.random() + 1 } }) }))
  })
  afterEach(() => { __resetForTest(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('BTCUSD beside stocks: about one poll every 5 s', async () => {
    registerTickers(['AAPL', 'BTCUSD'])
    await vi.advanceTimersByTimeAsync(31_000)
    const n = urls().filter((u) => u.includes('BTCUSD')).length
    expect(PAIR_LIST_POLL_MS).toBe(5000)
    expect(n).toBeGreaterThanOrEqual(5)
    expect(n).toBeLessThanOrEqual(8)
  })

  it('CONTROL: a stock-only list keeps the closed-market 30 s cadence', async () => {
    registerTickers(['AAPL', 'MSFT'])
    await vi.advanceTimersByTimeAsync(31_000)
    expect(CLOSED_INTERVAL_MS).toBe(30000)
    expect(urls().length).toBeLessThanOrEqual(2)
  })
})
