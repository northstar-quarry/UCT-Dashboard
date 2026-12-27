// COINS's pure half (2026-12-05): the crypto market board. No React.
//
// api/routers/crypto.py `GET /api/crypto/markets` over api/services/crypto_board.py (behind CRYPTO_BARS_ENABLED and
// the chart-data gate: 404 off, 401 signed out, 403 unpaid):
//   { rows: [{ rank, pair, symbol, name, image, market_cap, volume_24h, price, change_today_pct, price_source, last_trade_at? }],
//     count, list_as_of, quotes_as_of, sources: { list, price } }
// Which coins, their rank, name, logo, market value and 24h volume: CoinGecko's top list, read once a day
// (`list_as_of`). The price and the move since 00:00 UTC: FMP's crypto quotes, read at most every 10 s
// (`quotes_as_of`); a coin with a live price right now carries it (`price_source: 'fmp_live'`, FMP's own quote feed since
// 2026-12-07, or `'coingecko_live'`, CoinGecko's stream, the fallback).
// Before FMP has answered, a row carries the top list's own price (`price_source: 'coingecko_list'`) and no move: the panel says so rather than show a day-old price as today's.

import { lastTradedText } from '../../../lib/cryptoPairs'
import { formatCompact, formatCurrency, formatPercent } from '../../../lib/presentation/presentationPrimitives'

export const CRYPTO_CODE = 'COINS'
export const CRYPTO_WHAT = 'The crypto market board'
export const CRYPTO_URL = '/api/crypto/markets'
// (2026-12-06) Every 10 s, was 60 s: with the server's 60 s hold a price could be two minutes old.
export const CRYPTO_POLL_MS = 10_000
// (2026-12-08) THE CATCH-UP READ. The server never waits on FMP: a board opened after a quiet spell is answered with
// the prices it holds (minutes or hours old, or the coin list's own before FMP's first answer) and starts a fresh
// read in the background, which lands in about a second. The panel showed those old prices for a whole poll (10 s).
// It now reads once more `CRYPTO_CATCH_UP_MS` after an answer whose prices are older than `CRYPTO_OLD_S`, at most
// `CRYPTO_CATCH_UP_MAX` times in a row (FMP down: the 10 s poll carries on as before).
export const CRYPTO_CATCH_UP_MS = 1500
export const CRYPTO_OLD_S = 25
export const CRYPTO_CATCH_UP_MAX = 2
/** Pure: did this answer carry OLD prices (none from FMP yet, or FMP's from more than `CRYPTO_OLD_S` before the
 *  answer arrived)? `receivedAtMs`: when the answer arrived. A board with no coins has nothing to catch up. */
export function cryptoPricesOld(board, receivedAtMs) {
  if (!board || !Array.isArray(board.rows) || !board.rows.length) return false
  if (board.quotesAsOf == null) return true
  return Number.isFinite(receivedAtMs) && receivedAtMs / 1000 - board.quotesAsOf > CRYPTO_OLD_S
}
export const CRYPTO_MAX_QUERY = 30
export const CRYPTO_SOURCE = 'CoinGecko (which coins, rank, market value, 24h volume) and FMP (price, move since 00:00 UTC)'
export const TODAY_TITLE = 'The move since 00:00 UTC (crypto trades around the clock), from FMP'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** One server row -> a board row (null without a pair). */
export function cryptoRow(raw) {
  if (!isObj(raw)) return null
  const pair = str(raw.pair)?.toUpperCase()
  if (!pair) return null
  const fromList = raw.price_source === 'coingecko_list'
  return {
    pair,
    rank: Number.isInteger(raw.rank) && raw.rank > 0 ? raw.rank : null,
    symbol: str(raw.symbol)?.toUpperCase() || pair.replace(/USD$/, ''),
    name: str(raw.name),
    image: typeof raw.image === 'string' && raw.image.startsWith('https://') ? raw.image : null,
    marketCap: num(raw.market_cap),
    volume: num(raw.volume_24h),
    price: num(raw.price),
    today: fromList ? null : num(raw.change_today_pct),
    priceFromList: fromList,
    ...(num(raw.last_trade_at) ? { lastTraded: lastTradedText(raw.last_trade_at) } : {}),      // absent: it traded within the hour
  }
}

/** The answer -> { rows, listAsOf, quotesAsOf, fromList }, or null when it is not the route's shape. */
export function cryptoBoard(body) {
  if (!isObj(body) || !Array.isArray(body.rows)) return null
  const rows = body.rows.map(cryptoRow).filter(Boolean)
  return {
    rows,
    listAsOf: num(body.list_as_of),
    quotesAsOf: num(body.quotes_as_of),
    fromList: rows.filter((r) => r.priceFromList).length,
  }
}

/** The search: a symbol or pair starting with the text, or a name holding it. Blank is everything. */
export function cryptoFilter(rows, q) {
  const t = String(q || '').trim().toUpperCase()
  if (!t) return rows
  return rows.filter((r) => r.symbol.startsWith(t) || r.pair.startsWith(t) || (r.name || '').toUpperCase().includes(t))
}

export const CRYPTO_COLUMNS = Object.freeze([
  Object.freeze({ key: 'rank', label: '#', firstDir: 'asc', sort: (r) => r.rank, title: 'Rank by market value (CoinGecko)' }),
  Object.freeze({ key: 'coin', label: 'Coin', type: 'text', sort: (r) => r.symbol, required: true, title: 'The coin and the pair its chart opens' }),
  Object.freeze({ key: 'price', label: 'Price', sort: (r) => r.price, title: 'The latest price in US dollars' }),
  Object.freeze({ key: 'today', label: 'Today', sort: (r) => r.today, title: TODAY_TITLE }),
  Object.freeze({ key: 'mcap', label: 'Market value', sort: (r) => r.marketCap, phoneHide: true, title: 'Market value in US dollars (CoinGecko, read daily)' }),
  Object.freeze({ key: 'volume', label: '24h volume', sort: (r) => r.volume, phoneHide: true, title: 'Dollar volume over 24 hours (CoinGecko, read daily)' }),
])

/** The quick orders: biggest first (the list's own order), today's gainers, today's losers. */
export const CRYPTO_ORDERS = Object.freeze([
  Object.freeze({ key: 'size', label: 'Biggest', sort: null }),
  Object.freeze({ key: 'gainers', label: 'Gainers', sort: Object.freeze({ key: 'today', dir: 'desc' }) }),
  Object.freeze({ key: 'losers', label: 'Losers', sort: Object.freeze({ key: 'today', dir: 'asc' }) }),
])
/** Which quick order a table sort is (null: a header sort of the member's own). */
export function orderOf(sort) {
  if (!sort) return 'size'
  const o = CRYPTO_ORDERS.find((x) => x.sort && x.sort.key === sort.key && x.sort.dir === sort.dir)
  return o ? o.key : null
}

/** A price in dollars: cents above $1, more places below so a small coin never reads $0.00. */
export function priceWords(p) {
  if (p == null) return '—'
  if (p >= 1) return formatCurrency(p, { decimals: 2, grouping: true })
  if (p >= 0.01) return formatCurrency(p, { decimals: 4 })
  // three significant figures below a cent ($0.0000123)
  return formatCurrency(p, { decimals: p > 0 ? Math.min(12, 2 - Math.floor(Math.log10(p))) : 2 })
}

/** '+2.41%' / '-0.75%' / '0.00%' / '—'. */
export function pctWords(v) {
  if (v == null) return '—'
  return formatPercent(v, { decimals: 2, signed: v > 0 })
}

/** The board's market-value ladder: T at two places, B and M at one, K whole. */
const MONEY_TIERS = Object.freeze([
  Object.freeze({ at: 1e12, suffix: 'T', decimals: 2 }),
  Object.freeze({ at: 1e9, suffix: 'B', decimals: 1 }),
  Object.freeze({ at: 1e6, suffix: 'M', decimals: 1 }),
  Object.freeze({ at: 1e3, suffix: 'K', decimals: 0 }),
])

/** $1.23T / $456.7B / $12.3M / $950K. */
export function moneyWords(v) {
  if (v == null) return '—'
  return formatCompact(v, { tiers: MONEY_TIERS, prefix: '$' })
}

/** '187 coins' / '4 of 187 coins match "sol"'. */
export function cryptoCountLine({ shown, total, q }) {
  const t = String(q || '').trim()
  return t ? `${shown} of ${total} ${total === 1 ? 'coin matches' : 'coins match'} "${t}"` : `${total} ${total === 1 ? 'coin' : 'coins'}, biggest by market value first`
}
