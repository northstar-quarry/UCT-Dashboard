// COINS's pure half: the row and answer shapes, the search, the quick orders and the words. Every coin is invented.
import { describe, it, expect } from 'vitest'
import {
  CRYPTO_COLUMNS, CRYPTO_OLD_S, CRYPTO_ORDERS, cryptoBoard, cryptoCountLine, cryptoFilter, cryptoPricesOld, cryptoRow, moneyWords, orderOf,
  pctWords, priceWords,
} from './cryptoBoardModel'

const R = (pair, over = {}) => ({ rank: 1, pair, symbol: pair.replace(/USD$/, ''), name: `${pair} Coin`, image: `https://img.example/${pair}.png`,
  market_cap: 1e9, volume_24h: 1e7, price: 2, change_today_pct: 1.5, price_source: 'fmp', ...over })

describe('rows', () => {
  it('a row keeps its numbers and drops what is not one', () => {
    expect(cryptoRow(R('QZAUSD'))).toEqual({ pair: 'QZAUSD', rank: 1, symbol: 'QZA', name: 'QZAUSD Coin', image: 'https://img.example/QZAUSD.png',
      marketCap: 1e9, volume: 1e7, price: 2, today: 1.5, priceFromList: false })
    const bad = cryptoRow(R('qzbusd', { rank: 0, image: 'http://plain.example/x.png', market_cap: 'big', price: Number.NaN, symbol: null }))
    expect(bad).toMatchObject({ pair: 'QZBUSD', rank: null, symbol: 'QZB', image: null, marketCap: null, price: null })
    expect(cryptoRow({ rank: 1 })).toBeNull()
    expect(cryptoRow('junk')).toBeNull()
  })

  it('a coin that stopped trading says when it last did', () => {
    const at = Math.floor(Date.now() / 1000) - 38 * 86400 - 60
    expect(cryptoRow(R('QZAUSD', { last_trade_at: at, change_today_pct: null }))).toMatchObject({ lastTraded: 'Last traded 38 days ago', today: null })
    expect(cryptoRow(R('QZAUSD'))).not.toHaveProperty('lastTraded')
  })
  it('a list price carries no move: a day-old figure is never shown as today', () => {
    const r = cryptoRow(R('QZAUSD', { price_source: 'coingecko_list', change_today_pct: 3 }))
    expect(r.today).toBeNull()
    expect(r.priceFromList).toBe(true)
  })

  it('the answer, or null when it is not the route\'s shape', () => {
    const b = cryptoBoard({ rows: [R('QZAUSD'), R('QZBUSD', { price_source: 'coingecko_list' }), { junk: 1 }], list_as_of: 100, quotes_as_of: 200 })
    expect(b.rows.map((r) => r.pair)).toEqual(['QZAUSD', 'QZBUSD'])
    expect(b).toMatchObject({ listAsOf: 100, quotesAsOf: 200, fromList: 1 })
    expect(cryptoBoard({ rows: 'x' })).toBeNull()
    expect(cryptoBoard(null)).toBeNull()
  })
})

describe('search and order', () => {
  const rows = cryptoBoard({ rows: [R('QZAUSD', { name: 'Alpha Chain' }), R('QZBUSD', { name: 'Beta Dollar' })] }).rows
  it('matches a symbol or pair start, or words in a name; blank is all', () => {
    expect(cryptoFilter(rows, 'qzb').map((r) => r.pair)).toEqual(['QZBUSD'])
    expect(cryptoFilter(rows, 'chain').map((r) => r.pair)).toEqual(['QZAUSD'])
    expect(cryptoFilter(rows, '  ')).toBe(rows)
    expect(cryptoFilter(rows, 'zzz')).toEqual([])
  })

  it('the quick orders are sorts of the Today column, and a header sort of the member\'s own is none of them', () => {
    expect(CRYPTO_ORDERS.map((o) => o.key)).toEqual(['size', 'gainers', 'losers'])
    expect(orderOf(null)).toBe('size')
    expect(orderOf({ key: 'today', dir: 'desc' })).toBe('gainers')
    expect(orderOf({ key: 'today', dir: 'asc' })).toBe('losers')
    expect(orderOf({ key: 'price', dir: 'desc' })).toBeNull()
    for (const o of CRYPTO_ORDERS) if (o.sort) expect(CRYPTO_COLUMNS.some((c) => c.key === o.sort.key)).toBe(true)
  })
})

describe('words', () => {
  it('prices: cents above a dollar, more places below so a small coin never reads $0.00', () => {
    expect(priceWords(44754.34)).toBe('$44,754.34')
    expect(priceWords(1)).toBe('$1.00')
    expect(priceWords(0.0451)).toBe('$0.0451')
    expect(priceWords(0.00001234)).toBe('$0.0000123')
    expect(priceWords(null)).toBe('—')
  })
  it('percents and money', () => {
    expect(pctWords(2.414)).toBe('+2.41%')
    expect(pctWords(-0.75)).toBe('-0.75%')
    expect(pctWords(0)).toBe('0.00%')
    expect(pctWords(null)).toBe('—')
    expect(moneyWords(1.234e12)).toBe('$1.23T')
    expect(moneyWords(4.567e11)).toBe('$456.7B')
    expect(moneyWords(1.23e7)).toBe('$12.3M')
    expect(moneyWords(950_000)).toBe('$950K')
    expect(moneyWords(null)).toBe('—')
  })
  it('the count line', () => {
    expect(cryptoCountLine({ shown: 187, total: 187, q: '' })).toBe('187 coins, biggest by market value first')
    expect(cryptoCountLine({ shown: 4, total: 187, q: 'sol' })).toBe('4 of 187 coins match "sol"')
  })
})

describe('old prices (the catch-up read)', () => {
  const at = 1_796_490_000
  const board = (quotesAsOf, rows = [R('QZAUSD')]) => cryptoBoard({ rows, quotes_as_of: quotesAsOf, list_as_of: at - 3600 })
  it('prices FMP has not answered yet, or answered long before the board arrived, are old', () => {
    expect(cryptoPricesOld(board(null), at * 1000)).toBe(true)
    expect(cryptoPricesOld(board(at - CRYPTO_OLD_S - 1), at * 1000)).toBe(true)
    expect(cryptoPricesOld(board(at - 3600), at * 1000)).toBe(true)
  })
  it('prices read within the hold are not; neither is a board with no coins, or no answer', () => {
    expect(cryptoPricesOld(board(at - CRYPTO_OLD_S), at * 1000)).toBe(false)
    expect(cryptoPricesOld(board(at - 3), at * 1000)).toBe(false)
    expect(cryptoPricesOld(board(at + 40), at * 1000)).toBe(false)          // the member's clock runs behind
    expect(cryptoPricesOld(board(null, []), at * 1000)).toBe(false)
    expect(cryptoPricesOld(null, at * 1000)).toBe(false)
    expect(cryptoPricesOld(board(at - 3600), NaN)).toBe(false)              // no arrival time: nothing to compare
  })
})
