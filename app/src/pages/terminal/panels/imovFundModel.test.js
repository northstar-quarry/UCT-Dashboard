import { describe, it, expect, vi, afterEach } from 'vitest'
import { MAX_HOLDINGS, fetchQuotes, fundHoldings, fundRead } from './imovFundModel'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

describe('a fund broken down by its holdings', () => {
  it('keeps the largest holdings, drops the weightless, and totals the whole fund', () => {
    const many = Array.from({ length: 1900 }, (_, i) => ({ sym: `S${i}`, weight: 0.05 }))
    const got = fundHoldings({ holdings: [...many, { sym: 'big', weight: 5 }, { sym: 'NOW', weight: null }] })
    expect(got.list).toHaveLength(MAX_HOLDINGS)
    expect(got.list[0]).toEqual({ sym: 'BIG', weight: 5 })
    expect(got.count).toBe(1901)
    expect(got.weight).toBeCloseTo(100, 6)
    expect(fundHoldings(null)).toEqual({ list: [], count: 0, weight: 0 })
  })

  it('a holding with no price today is left out, never counted as flat', () => {
    const list = [{ sym: 'A', weight: 50 }, { sym: 'B', weight: 50 }]
    const r = fundRead('X', list, { X: { change_pct: 1 }, A: { change_pct: 1 } })
    expect(r).toMatchObject({ move: 1, weight: 50, rows: [{ sym: 'A', weight: 50, ret: 1, contrib: 0.5 }] })
    expect(fundRead('X', list, { A: { change_pct: 1 } }).move).toBeNull()
  })

  it('asks for the fund and its holdings in at most two requests of 250', async () => {
    globalThis.fetch = vi.fn(async (u) => new Response(JSON.stringify({ [new URL(u, 'http://x').searchParams.get('tickers').split(',')[0]]: { change_pct: 1 } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const got = await fetchQuotes(['SPY', ...Array.from({ length: MAX_HOLDINGS }, (_, i) => `S${i}`)].join(','))
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(Object.keys(got)).toEqual(['SPY', 'S249'])
  })
})
