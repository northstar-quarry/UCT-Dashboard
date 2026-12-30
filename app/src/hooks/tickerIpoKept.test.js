// keptTickerIpo: the bar store's synchronous read of the listing useTickerIpo persists (2026-12-26, network `_listingWhole`).
import { describe, it, expect, beforeEach } from 'vitest'
import { keptTickerIpo } from './tickerIpoKept'
import { TICKER_IPO_PREFIX, TICKER_IPO_TTL_MS } from '../lib/persistence/tickerCaches'

const NOW = 1_800_000_000_000
const put = (sym, d, t = NOW - 1000) => localStorage.setItem(TICKER_IPO_PREFIX + sym, JSON.stringify({ t, d }))
const FINAL = { list_date: '2023-01-26', first_trade_date: '2023-01-26', first_trade_final: true, history_from_first_trade: true }

describe('keptTickerIpo', () => {
  beforeEach(() => localStorage.clear())
  it('a kept FINAL answer, as kept', () => {
    put('FTBD', FINAL)
    expect(keptTickerIpo('FTBD', NOW)).toEqual(FINAL)
  })
  it('the upper-cased symbol when the asked spelling is not kept', () => {
    put('FTBD', FINAL)
    expect(keptTickerIpo('ftbd', NOW)).toEqual(FINAL)
  })
  it('⛔ null: nothing kept, not final, expired, unreadable, no symbol', () => {
    expect(keptTickerIpo('FTBD', NOW)).toBe(null)
    put('A', { ...FINAL, first_trade_final: false })
    expect(keptTickerIpo('A', NOW)).toBe(null)
    put('B', FINAL, NOW - TICKER_IPO_TTL_MS - 1)
    expect(keptTickerIpo('B', NOW)).toBe(null)
    put('C', FINAL, NOW - TICKER_IPO_TTL_MS + 1)
    expect(keptTickerIpo('C', NOW), 'CONTROL just inside the TTL').toEqual(FINAL)
    localStorage.setItem(TICKER_IPO_PREFIX + 'D', '{not json')
    expect(keptTickerIpo('D', NOW)).toBe(null)
    expect(keptTickerIpo('', NOW)).toBe(null)
    expect(keptTickerIpo(null, NOW)).toBe(null)
  })
})
