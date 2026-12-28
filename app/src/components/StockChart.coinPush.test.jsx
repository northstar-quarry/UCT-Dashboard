// (2026-12-28) A coin's chart reads its bars, and its header its quote, the moment the server says the price changed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { SWRConfig } from 'swr'
import { __resetCoinPush } from '../lib/coinPush'
import { useCryptoQuote } from '../lib/cryptoPairs'

const open = []
class FakeES {
  constructor(url) { this.url = url; this.on = {}; open.push(this) }
  addEventListener(n, f) { this.on[n] = f }
  close() { this.closed = true }
}
const wrapper = ({ children }) => createElement(SWRConfig, { value: { provider: () => new Map() } }, children)
let price
beforeEach(() => {
  open.length = 0; price = 100
  vi.stubGlobal('EventSource', FakeES)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ symbol: 'BTCUSD', price, live_poll_ms: 1000 }) })))
})
afterEach(() => { cleanup(); __resetCoinPush(); vi.unstubAllGlobals() })

describe('the header price', () => {
  it('five of them share one read a message, and show the new price at once', async () => {
    const { result } = renderHook(() => [0, 1, 2, 3, 4].map(() => useCryptoQuote('BTCUSD')), { wrapper })
    await vi.waitFor(() => expect(result.current[0].quote?.price).toBe(100))
    await vi.waitFor(() => expect(open.length).toBe(1))
    act(() => open[0].on.hello({ data: '{"live":true}' }))
    await new Promise((r) => setTimeout(r, 1700))            // its own clock now waits
    const n = fetch.mock.calls.length
    price = 101
    act(() => open[0].onmessage({ data: '["BTCUSD"]' }))
    await vi.waitFor(() => expect(result.current.every((q) => q.quote?.price === 101)).toBe(true), { timeout: 400 })
    expect(fetch.mock.calls.length).toBe(n + 1)
  })
})
