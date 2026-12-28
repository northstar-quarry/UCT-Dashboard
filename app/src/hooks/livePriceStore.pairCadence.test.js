// (2026-12-06, production) A list holding a currency pair keeps a live cadence while the stock market is closed: the
// pair trades every hour (api/routers/live_prices.py `_pair_rows`), and BTCUSD's row moved only every 30 s all weekend.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerTickers, getSnapshot, __resetForTest, COIN_ROWS_MS, PAIR_LIST_POLL_MS, PAIR_ROWS_URL, CLOSED_INTERVAL_MS } from './livePriceStore'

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
    const n = urls().filter((u) => u.includes('AAPL')).length
    expect(PAIR_LIST_POLL_MS).toBe(5000)
    expect(n).toBeGreaterThanOrEqual(5)
    expect(n).toBeLessThanOrEqual(8)
  })

  it('between two polls its coins alone are asked, every 2 s, and the row moves (2026-12-28)', async () => {
    registerTickers(['AAPL', 'BTCUSD'])
    await vi.advanceTimersByTimeAsync(31_000)
    const coins = urls().filter((u) => u.startsWith(PAIR_ROWS_URL))
    expect(COIN_ROWS_MS).toBe(2000)
    expect(coins.length).toBeGreaterThanOrEqual(13)
    expect(coins.length).toBeLessThanOrEqual(16)
    expect(new Set(coins)).toEqual(new Set([PAIR_ROWS_URL + 'BTCUSD']))
  })

  it('one ask at a time, however slow; none while hidden, and none once the coin has left', async () => {
    let out = 0, most = 0
    const quick = globalThis.fetch
    globalThis.fetch = vi.fn(async (u) => {
      if (!String(u).startsWith(PAIR_ROWS_URL)) return quick(u)
      most = Math.max(most, ++out)
      await new Promise((r) => setTimeout(r, 7000))
      out--
      return quick(u)
    })
    const leave = registerTickers(['BTCUSD'])
    await vi.advanceTimersByTimeAsync(4000)
    registerTickers(['MSFT'])()                          // the list changes while an ask is out
    await vi.advanceTimersByTimeAsync(26_000)
    expect(most).toBe(1)
    const count = () => urls().filter((u) => u.startsWith(PAIR_ROWS_URL)).length
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    const n = count()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(count()).toBe(n)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(count()).toBeGreaterThan(n)                   // shown again: it goes on
    leave()
    await vi.advanceTimersByTimeAsync(10_000)
    const m = count()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(count()).toBe(m)
  })

  it('a slow poll sent before the coins\' own rows landed does not put the older price back', async () => {
    let price = 1, slow = false
    globalThis.fetch = vi.fn(async (u) => {
      const said = String(u).startsWith(PAIR_ROWS_URL) ? 50 : price
      if (slow && !String(u).startsWith(PAIR_ROWS_URL)) await new Promise((r) => setTimeout(r, 1900))
      return { ok: true, headers: { get: () => null }, json: async () => ({ BTCUSD: { price: said }, AAPL: { price: said } }) }
    })
    registerTickers(['AAPL', 'BTCUSD'])
    await vi.advanceTimersByTimeAsync(4500)
    expect(getSnapshot().BTCUSD.price).toBe(50)
    slow = true; price = 2
    await vi.advanceTimersByTimeAsync(2450)              // the poll of 5 s has hung past PAIR_ROWS_AFTER_MS: the rows came, then its answer
    expect(getSnapshot().AAPL.price).toBe(2)
    expect(getSnapshot().BTCUSD.price).toBe(50)
  })

  it('CONTROL: a stock-only list keeps the closed-market 30 s cadence', async () => {
    registerTickers(['AAPL', 'MSFT'])
    await vi.advanceTimersByTimeAsync(31_000)
    expect(CLOSED_INTERVAL_MS).toBe(30000)
    expect(urls().length).toBeLessThanOrEqual(2)
  })
})
