// (2026-12-26) A coin's rows go on while web restarts: the list poll is web's alone, so its coins are asked at their own
// door when it fails or hangs. A list without a coin, and a poll that answers, ask nothing more than before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { registerTickers, __resetForTest, getSnapshot, PAIR_ROWS_URL, PAIR_ROWS_AFTER_MS } from './livePriceStore'

const ok = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(body) })
const bad = (status) => ({ ok: false, status, headers: { get: () => null }, json: () => Promise.resolve({}) })
const hang = (init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
let web, asked

describe('the coins of a list while web restarts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 6, 19, 0))
    __resetForTest()
    asked = []
    globalThis.fetch = vi.fn((u, init) => {
      const url = String(u)
      if (url.startsWith(PAIR_ROWS_URL)) { asked.push(url); return Promise.resolve(ok({ BTCUSD: { price: 100 + asked.length } })) }
      return Promise.resolve(web(init))
    })
  })
  afterEach(() => { __resetForTest(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('a poll that fails: the coins are asked at once, the stocks keep their last price', async () => {
    web = () => ok({ AAPL: { price: 5 }, BTCUSD: { price: 99 } })
    registerTickers(['AAPL', 'BTCUSD'])
    await vi.advanceTimersByTimeAsync(300)
    expect(asked).toEqual([])
    web = () => bad(502)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(asked.length).toBeGreaterThanOrEqual(2)
    expect(asked.length).toBeLessThanOrEqual(4)
    expect(asked[0]).toBe(PAIR_ROWS_URL + 'BTCUSD')
    expect(getSnapshot().BTCUSD.price).toBe(100 + asked.length)
    expect(getSnapshot().AAPL.price).toBe(5)
  })

  it('a poll that hangs: asked after a moment, and again while it hangs', async () => {
    web = hang
    registerTickers(['BTCUSD'])
    await vi.advanceTimersByTimeAsync(PAIR_ROWS_AFTER_MS - 200)
    expect(asked).toEqual([])
    await vi.advanceTimersByTimeAsync(700)
    expect(asked.length).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(asked.length).toBe(2)
    expect(getSnapshot().BTCUSD.price).toBe(102)
  })

  it('web is back: the coins go on at their own pace, never faster', async () => {
    web = () => bad(503)
    registerTickers(['BTCUSD'])
    await vi.advanceTimersByTimeAsync(300)
    web = () => ok({ BTCUSD: { price: 7 } })
    await vi.advanceTimersByTimeAsync(6000)
    const n = asked.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(asked.length - n).toBeGreaterThanOrEqual(7)          // one every COIN_ROWS_MS, less the instants of a poll
    expect(asked.length - n).toBeLessThanOrEqual(10)
  })

  it('a list without a coin, or a refusal by web, asks nobody', async () => {
    web = () => bad(502)
    registerTickers(['AAPL', 'MSFT'])
    await vi.advanceTimersByTimeAsync(31_000)
    __resetForTest()
    web = () => bad(401)
    registerTickers(['BTCUSD'])
    await vi.advanceTimersByTimeAsync(11_000)
    expect(asked).toEqual([])
  })
})
