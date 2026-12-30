// ⭐⭐ (2026-12-30, a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
// price") THE HEADER'S QUOTE OF A TYPED TICKER IS THERE AT ENTER (livePriceStore.quoteAhead). On production the day change of a
// typed ticker came 249 ms after Enter at p75, 415 at p90: the header asked only once the switch had drawn, in one request with
// every list of the page, behind the poll already on its way.
//   Q1 (red first) asked alone and at once, beside a poll that hangs; the header that opens shows it before any other answer
//   Q2 CONTROL without it, the same header waits for the poll in flight and for its own
//   Q3 it joins no list: the poll's request, its pace and the header's own ask at the switch are as they were
//   Q4 a row that came meanwhile (the header's own poll) is newer and is kept
//   Q5 the same ticker is asked again QUOTE_AHEAD_MS after at the earliest, another at once
//   Q6 nothing for a ticker the poll carries, for none, or on a page that shows no quote; a ratio asks its legs
//   Q7 a refused, failed or empty answer changes nothing and throws nowhere
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { registerTickers, getSnapshot, quoteAhead, QUOTE_AHEAD_MS, __resetForTest } from './livePriceStore'
import useLivePrices from './useLivePrices'
import { __setQuotePushDefaultForTest } from '../lib/quotePushGate'

const OPEN_AT = Date.parse('2026-12-29T16:00:00Z')   // Tue 11:00 ET, mid-session: the poll's normal pace, 2 s
const row = (price, change_pct = 1) => ({ price, change_pct, prev_close: 100 })
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
let asks
const urls = () => asks.map((a) => a.url.replace('/api/live-prices?tickers=', ''))
const answer = async (url, body, o = {}) => {
  const a = asks.find((x) => x.url.endsWith(`=${url}`) && !x.done)
  if (!a) throw new Error(`no open request for ${url}: ${urls()}`)
  a.done = true
  await act(async () => { if (o.fail) a.reject(new Error('down')); else a.resolve({ ok: !o.status, status: o.status || 200, headers: null, json: async () => body }); await flush() })
}
beforeEach(() => {
  vi.useFakeTimers({ now: OPEN_AT })
  __setQuotePushDefaultForTest(false)
  __resetForTest()
  asks = []
  global.fetch = vi.fn((url) => new Promise((resolve, reject) => { asks.push({ url: String(url), resolve, reject }) }))
})
afterEach(() => { __resetForTest(); __setQuotePushDefaultForTest(true); vi.useRealTimers(); vi.restoreAllMocks() })

/** a page: a list of two on the poll, and a header on the first of them */
async function page() {
  registerTickers(['AAPL', 'MSFT'])
  await answer('AAPL,MSFT', { AAPL: row(10), MSFT: row(20) })
  const h = renderHook(({ s }) => useLivePrices([s]).prices[s] ?? null, { initialProps: { s: 'AAPL' } })
  expect(h.result.current).toEqual(row(10))
  const poll = async () => {                                     // the page's next own poll (2 s; 4 where the test page counts as a phone)
    const n = asks.length
    for (let i = 0; i < 20 && asks.length === n; i++) await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(asks).toHaveLength(n + 1)
  }
  const enter = async (s) => { await act(async () => { h.rerender({ s }); await flush() }) }
  return { h, poll, enter }
}

describe('the quote of the ticker being typed', () => {
  it('Q1 (red first) asked alone and at once; the header that opens shows it before any other answer', async () => {
    const w = await page()
    await w.poll()                                               // the page's own poll is on its way, and hangs
    expect(urls()).toEqual(['AAPL,MSFT', 'AAPL,MSFT'])
    quoteAhead('NVDA')
    expect(urls()).toEqual(['AAPL,MSFT', 'AAPL,MSFT', 'NVDA'])
    await answer('NVDA', { NVDA: row(30, 3) })
    expect(w.h.result.current, 'nothing on the page moves').toEqual(row(10))
    await w.enter('NVDA')
    expect(w.h.result.current).toEqual(row(30, 3))
  })

  it('Q2 CONTROL without it the same header waits for the poll in flight and for its own', async () => {
    const w = await page()
    await w.poll()
    await w.enter('NVDA')
    expect(w.h.result.current).toBe(null)
    await answer('AAPL,MSFT', { AAPL: row(11), MSFT: row(21) })
    expect(w.h.result.current).toBe(null)
    await answer('AAPL,MSFT,NVDA', { AAPL: row(11), MSFT: row(21), NVDA: row(30, 3) })
    expect(w.h.result.current).toEqual(row(30, 3))
  })

  it('Q3 it joins no list: the poll, its pace and the ask at the switch are as they were', async () => {
    const w = await page()
    quoteAhead('NVDA')
    await answer('NVDA', { NVDA: row(30) })
    await w.poll()
    expect(urls().slice(2), 'the next poll, without it').toEqual(['AAPL,MSFT'])
    await answer('AAPL,MSFT', { AAPL: row(11), MSFT: row(21) })
    expect(getSnapshot().NVDA, 'what no list asks for stays as it came').toEqual(row(30))
    await w.enter('NVDA')
    expect(urls().slice(3), 'the header asks at the switch all the same').toEqual(['AAPL,MSFT,NVDA'])
    await answer('AAPL,MSFT,NVDA', { AAPL: row(11), MSFT: row(21), NVDA: row(31) })
    expect(w.h.result.current).toEqual(row(31))
  })

  it('Q4 a row that came meanwhile is newer than the answer, and is kept', async () => {
    const w = await page()
    quoteAhead('NVDA')
    await w.enter('NVDA')
    await answer('AAPL,MSFT,NVDA', { AAPL: row(11), MSFT: row(21), NVDA: row(32) })
    await answer('NVDA', { NVDA: row(30) })
    expect(w.h.result.current).toEqual(row(32))
    // ...and an older row of a ticker seen before is no such row
    await w.enter('AAPL')
    await vi.advanceTimersByTimeAsync(QUOTE_AHEAD_MS)
    quoteAhead('NVDA')
    await answer('NVDA', { NVDA: row(35) })
    expect(getSnapshot().NVDA).toEqual(row(35))
  })

  it('Q5 the same ticker again QUOTE_AHEAD_MS after at the earliest, another at once', async () => {
    await page()
    quoteAhead('NVDA'); quoteAhead('NVDA')
    await vi.advanceTimersByTimeAsync(QUOTE_AHEAD_MS - 1)
    quoteAhead('NVDA')
    expect(urls().filter((u) => u === 'NVDA')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    quoteAhead('NVDA')
    expect(urls().filter((u) => u === 'NVDA')).toHaveLength(2)
    quoteAhead('AMD')
    expect(urls().filter((u) => u === 'AMD')).toHaveLength(1)
  })

  it('Q6 nothing for a ticker the poll carries, for none, or on a page without a quote; a ratio asks its legs', async () => {
    quoteAhead('NVDA')
    expect(urls(), 'no list, no header').toEqual([])
    await page()
    const n = asks.length
    quoteAhead('AAPL'); quoteAhead(''); quoteAhead(null); quoteAhead(undefined)
    expect(asks).toHaveLength(n)
    quoteAhead('NVDA/AAPL')
    expect(urls().slice(n)).toEqual(['NVDA'])
  })

  it('Q7 a refused, failed or empty answer changes nothing and throws nowhere', async () => {
    await page()
    const was = getSnapshot()
    for (const [s, body, o] of [['NVDA', { NVDA: row(99) }, { status: 503 }], ['COST', {}, { status: 401 }], ['AMD', null, { fail: true }], ['TSLA', {}], ['META', null], ['GOOG', { GOOG: { price: 0 } }]]) {
      quoteAhead(s)
      await answer(s, body, o)
      expect(getSnapshot(), s).toBe(was)
    }
  })
})
