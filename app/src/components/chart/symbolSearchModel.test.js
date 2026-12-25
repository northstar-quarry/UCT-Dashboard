// @vitest-environment jsdom
/* What a row SAYS it is — the shared answer, and the order it answers in.
 *
 * ⛔ THE BRANCH ORDER IS THE SAFETY PROPERTY. "Delisted" is the one label that
 * changes whether a member should tap the row at all; hidden behind a type badge
 * it is worth nothing, and the tap produces a dead chart with no warning.
 */
import { describe, it, expect } from 'vitest'
import { rowIdentity, CHIPS, INDICES_PRESET, CRYPTO_PRESET, coinRows, TYPE_LABEL, POPULAR_RESULTS, matchQ } from './symbolSearchModel'

describe('rowIdentity', () => {
  it('⛔ DELISTED wins over everything, and carries the year', () => {
    const r = { ticker: 'YHOO', type: 'stock', exchange: 'NASDAQ', delisted: true, delisted_date: '2017-06-13' }
    expect(rowIdentity(r).badge).toEqual({ text: 'Delisted 2017', kind: 'delisted' })
    // and it does NOT also claim an exchange it no longer trades on
    expect(rowIdentity(r).exchange).toBeNull()
  })

  it('a delisted row with no date still says delisted', () => {
    expect(rowIdentity({ ticker: 'X', delisted: true }).badge.text).toBe('Delisted')
  })

  it('a UCT breadth pseudo-ticker is not an instrument and says so', () => {
    const r = { ticker: 'UCTA50', type: 'breadth', breadth: true, group_label: 'MA breadth' }
    expect(rowIdentity(r).badge).toEqual({ text: 'BREADTH', kind: 'breadth' })
  })

  it('an ETF is distinguishable from the operating company', () => {
    expect(rowIdentity({ ticker: 'SPY', type: 'etf', exchange: 'ARCA' }))
      .toEqual({ exchange: 'ARCA', badge: { text: 'ETF', kind: 'etf' } })
  })

  it('an index too', () => {
    expect(rowIdentity({ ticker: 'SPX', type: 'index' }).badge.text).toBe('index')
  })

  it('⭐ a plain STOCK is unbadged on the phone — its EXCHANGE is the disambiguator', () => {
    expect(rowIdentity({ ticker: 'AAPL', type: 'stock', exchange: 'NASDAQ' }))
      .toEqual({ exchange: 'NASDAQ', badge: null })
  })

  it('…and the desktop, which has the width, still labels it — one parameter, not a second copy', () => {
    expect(rowIdentity({ ticker: 'AAPL', type: 'stock', exchange: 'NASDAQ' }, { badgeStock: true }).badge)
      .toEqual({ text: 'stock', kind: 'stock' })
  })

  it('degrades to nothing rather than guessing', () => {
    expect(rowIdentity(null)).toEqual({ exchange: null, badge: null })
    expect(rowIdentity({ ticker: 'ZZZ' })).toEqual({ exchange: null, badge: null })
  })
})

it('a coin is labelled Crypto once, not by its exchange and its type', () => {
  expect(rowIdentity({ ticker: 'BTCUSD', type: 'crypto', exchange: 'Crypto' }, { badgeStock: true })).toEqual({ exchange: null, badge: { text: TYPE_LABEL.crypto, kind: 'crypto' } })
})

describe('the Crypto chip: row 0 is what Enter opens, and it is a coin', () => {
  const coin = (ticker, name) => ({ ticker, name, type: 'crypto' })
  it('opens on the known coins, each a pair', () => {
    expect(coinRows(null, '')).toEqual(CRYPTO_PRESET)
    expect(CRYPTO_PRESET[0]).toMatchObject({ ticker: 'BTCUSD', name: 'Bitcoin', type: 'crypto' })
    for (const r of CRYPTO_PRESET) expect(r.ticker).toMatch(/^[A-Z0-9]{2,}USD$/)
  })
  it('"BTC" is Bitcoin, never the fund, before and after the server answers', () => {
    expect(coinRows(null, 'btc')[0].ticker).toBe('BTCUSD')
    expect(coinRows([coin('BTCBUSD', 'Bitcoin BEP2'), coin('BTCUSD', 'Bitcoin')], 'BTC')[0].ticker).toBe('BTCUSD')
    expect(coinRows([], 'BTC').some((r) => r.ticker === 'BTC')).toBe(false)
  })
  it('a whole name beats a coin whose symbol is that word', () => {
    expect(coinRows([coin('BITCOINUSD', 'HarryPotterObamaSonic10Inu')], 'bitcoin')[0].ticker).toBe('BTCUSD')
  })
  it('a coin this list does not know: its pair at once, then only what the server lists', () => {
    expect(coinRows(null, 'trump')).toEqual([{ ticker: 'TRUMPUSD', name: null, _typed: true }])
    expect(coinRows(null, 'TRUMPUSD')[0].ticker).toBe('TRUMPUSD')
    expect(coinRows([], 'TRUMP')).toEqual([])
  })
  it('no coin twice, and no other kind of row', () => {
    const rows = coinRows([coin('BTCUSD', 'Bitcoin'), { ticker: 'BTC', type: 'etf' }], 'BTC')
    expect(rows.filter((r) => r.ticker === 'BTCUSD')).toHaveLength(1)
    expect(rows.every((r) => r.type === 'crypto')).toBe(true)
  })
})

describe('the shared vocabulary both surfaces read', () => {
  it('every chip maps to a real backend type, or to the explicit all', () => {
    expect(CHIPS.map((c) => c.key)).toEqual(['all', 'stock', 'etf', 'index', 'crypto', 'breadth', 'ratio'])
    expect(CHIPS.find((c) => c.key === 'all').type).toBe('')
    for (const c of CHIPS.filter((c) => c.key !== 'all')) {
      expect(TYPE_LABEL[c.type], `chip "${c.key}" has no label`).toBeTruthy()
    }
  })

  it('the indices preset is a closed list, so the chip never needs a round trip', () => {
    expect(INDICES_PRESET.length).toBeGreaterThan(4)
    for (const r of INDICES_PRESET) expect(r.type).toBe('index')
  })

  it('the popular list carries types, so a chip can filter it offline', () => {
    expect(POPULAR_RESULTS.some((r) => r.type === 'etf')).toBe(true)
    expect(POPULAR_RESULTS.some((r) => r.type === 'stock')).toBe(true)
  })

  it('matchQ matches ticker OR name, case-insensitively', () => {
    const r = { ticker: 'SPX', name: 'S&P 500 Index' }
    expect(matchQ(r, 'spx')).toBe(true)
    expect(matchQ(r, 'index')).toBe(true)
    expect(matchQ(r, 'zzz')).toBe(false)
    expect(matchQ(r, '')).toBe(true)
  })
})

// 2026-12-04: /api/ticker-search answers a currency pair as `{ ticker: 'BTCUSD', name: 'Bitcoin', type: 'crypto',
// exchange: 'Crypto', crypto: true }` (api/crypto_bars.search_pairs). The row reads "BTCUSD · Bitcoin · Crypto" on BOTH
// surfaces (the phone row badges every non-stock type), and the fund BTC beside it stays a plain stock-shaped row.
describe('a currency pair row', () => {
  const pair = { ticker: 'BTCUSD', name: 'Bitcoin', type: 'crypto', exchange: 'Crypto', entity_id: null, crypto: true }
  it('is labelled Crypto, desktop and phone alike', () => {
    expect(TYPE_LABEL.crypto).toBe('Crypto')
    expect(rowIdentity(pair, { badgeStock: true }).badge).toEqual({ text: 'Crypto', kind: 'crypto' })
    expect(rowIdentity(pair).badge).toEqual({ text: 'Crypto', kind: 'crypto' })
  })
  it('the BTC fund beside it is not labelled crypto', () => {
    const fund = { ticker: 'BTC', name: 'Grayscale Bitcoin Mini Trust', type: 'etf', exchange: 'NYSE Arca' }
    expect(rowIdentity(fund).badge).toEqual({ text: 'ETF', kind: 'etf' })
  })
})
