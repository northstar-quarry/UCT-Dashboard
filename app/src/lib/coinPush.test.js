// The page hears the moment a coin's price changes (/api/stream/coins), and falls back to its own clock without it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { coinPushLive, onCoinPush, readForPush, pushedPollMs, PUSH_BACKSTOP_MS, __resetCoinPush } from './coinPush'
import { setDeskHidden, __resetDeskVisibility } from './deskVisibility'

const open = []
class FakeES {
  constructor(url) { this.url = url; this.on = {}; open.push(this) }
  addEventListener(n, f) { this.on[n] = f }
  close() { this.closed = true }
  say(n, d) { this.on[n]({ data: JSON.stringify(d) }) }
  push(...syms) { this.onmessage({ data: JSON.stringify(syms) }) }
}
const now = () => open.filter((e) => !e.closed)
beforeEach(() => { vi.useFakeTimers(); open.length = 0; vi.stubGlobal('EventSource', FakeES); __resetCoinPush() })
afterEach(() => { __resetCoinPush(); __resetDeskVisibility(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('one stream for the page', () => {
  it('a board of charts opens ONE, for its coins, and each surface hears of its own coin', () => {
    const btc = vi.fn(), btc2 = vi.fn(), eth = vi.fn()
    onCoinPush('BTCUSD', btc); onCoinPush('btcusd', btc2); onCoinPush('ETHUSD', eth)
    vi.advanceTimersByTime(250)
    expect(open.map((e) => decodeURIComponent(e.url))).toEqual(['/api/stream/coins?pairs=BTCUSD,ETHUSD'])
    expect(coinPushLive('BTCUSD')).toBe(false)            // not before the server says it is live
    open[0].say('hello', { pairs: ['BTCUSD', 'ETHUSD'], live: true })
    expect(coinPushLive('BTCUSD')).toBe(true)
    expect(coinPushLive('SOLUSD')).toBe(false)
    open[0].push('BTCUSD')
    expect([btc, btc2, eth].map((f) => f.mock.calls.length)).toEqual([1, 1, 0])
  })
  it('a new coin joins; a coin left costs no new stream; no coin at all ends it', () => {
    const offA = onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(250)
    const offB = onCoinPush('ETHUSD', () => {})
    vi.advanceTimersByTime(250)
    expect(open.length).toBe(2)
    expect(now().length).toBe(1)
    offB()
    vi.advanceTimersByTime(10_000)
    expect([open.length, now().length]).toEqual([2, 1])
    offA()
    vi.advanceTimersByTime(10_000)
    expect(now().length).toBe(0)
  })
  it('left and opened again within a moment: the same stream', () => {
    onCoinPush('BTCUSD', () => {})()
    onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(250)
    onCoinPush('ETHUSD', () => {})()
    onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(10_000)
    expect([open.length, now().length]).toEqual([1, 1])
  })
  it('a page that opens hidden asks for none until it is shown', () => {
    setDeskHidden(true)
    onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(1000)
    expect(open.length).toBe(0)
    setDeskHidden(false)
    vi.advanceTimersByTime(10)
    expect(now().length).toBe(1)
  })
  it('a hidden page holds none', () => {
    onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(250)
    setDeskHidden(true)
    expect(now().length).toBe(0)
    setDeskHidden(false)
    vi.advanceTimersByTime(10)
    expect(now().length).toBe(1)
  })
})

describe('early, never needed', () => {
  it('a live coin slows its own clock only while the stream is live', () => {
    const latest = { live_poll_ms: 1000 }
    onCoinPush('BTCUSD', () => {})
    vi.advanceTimersByTime(250)
    expect(pushedPollMs('BTCUSD', latest, 900)).toBe(900)
    open[0].say('hello', { live: true })
    expect(pushedPollMs('BTCUSD', latest, 900)).toBe(PUSH_BACKSTOP_MS)
    expect(pushedPollMs('BTCUSD', {}, 900)).toBe(900)     // an answer that is not live keeps its own
    expect(pushedPollMs('BTCUSD', latest, 30_000)).toBe(30_000)
  })
  it('the stream lost: every surface is told once, asks on its own clock, and the stream is tried again, ever slower', () => {
    const cb = vi.fn()
    onCoinPush('BTCUSD', cb)
    vi.advanceTimersByTime(250)
    open[0].say('hello', { live: true })
    open[0].onerror()
    expect(cb).toHaveBeenCalledTimes(1)
    expect(coinPushLive('BTCUSD')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(open.length).toBe(2)
    open[1].onerror()
    vi.advanceTimersByTime(4900)
    expect(open.length).toBe(2)
    vi.advanceTimersByTime(200)
    expect(open.length).toBe(3)
    expect(cb).toHaveBeenCalledTimes(1)
  })
  it('the feed falls behind: told, and back when it is', () => {
    const cb = vi.fn()
    onCoinPush('BTCUSD', cb)
    vi.advanceTimersByTime(250)
    open[0].say('hello', { live: true })
    open[0].say('status', { live: false })
    expect([cb.mock.calls.length, coinPushLive('BTCUSD')]).toEqual([1, false])
    open[0].say('status', { live: true })
    expect(coinPushLive('BTCUSD')).toBe(true)
  })
  it('surfaces that share a read make it once a message', async () => {
    const read = vi.fn(async () => {})
    for (let i = 0; i < 3; i++) onCoinPush('BTCUSD', () => readForPush('quote BTCUSD', read))
    await vi.advanceTimersByTimeAsync(250)
    open[0].push('BTCUSD')
    await vi.advanceTimersByTimeAsync(10)
    expect(read).toHaveBeenCalledTimes(1)
    open[0].push('BTCUSD')
    await vi.advanceTimersByTimeAsync(10)
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('an answer slower than the prices still lands: never two reads at once, the last message read right behind', async () => {
    let now = 0, most = 0, landed = 0
    const read = vi.fn(async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1500)); now--; landed++ })
    onCoinPush('BTCUSD', () => readForPush('quote BTCUSD', read))
    await vi.advanceTimersByTimeAsync(250)
    for (let i = 0; i < 6; i++) { open[0].push('BTCUSD'); await vi.advanceTimersByTimeAsync(500) }
    await vi.advanceTimersByTimeAsync(5000)
    expect([most, landed]).toEqual([1, read.mock.calls.length])
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(read.mock.calls.length).toBeLessThanOrEqual(4)
  })
  it('a read that fails or never ends does not stop the next', async () => {
    const read = vi.fn(() => Promise.reject(new Error('x')))
    onCoinPush('BTCUSD', () => readForPush('quote BTCUSD', read))
    await vi.advanceTimersByTimeAsync(250)
    open[0].push('BTCUSD'); await vi.advanceTimersByTimeAsync(10)
    read.mockImplementation(() => new Promise(() => {}))
    open[0].push('BTCUSD'); await vi.advanceTimersByTimeAsync(11_000)
    open[0].push('BTCUSD'); await vi.advanceTimersByTimeAsync(10)
    expect(read).toHaveBeenCalledTimes(3)
  })
  it('no EventSource here: nothing happens', () => {
    vi.stubGlobal('EventSource', undefined)
    expect(() => onCoinPush('BTCUSD', () => {})()).not.toThrow()
  })
})
