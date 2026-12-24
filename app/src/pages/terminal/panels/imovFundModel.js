// IMOV for a fund: which holdings moved SPY, QQQ or SMH today. Pure, apart from the price read.
//
// ⭐ A HOLDING'S CONTRIBUTION IS ITS RETURN × ITS WEIGHT IN THE FUND. The weights are the ones the app
// already serves (`/api/etf/holdings`), the returns are today's (`/api/live-prices`). Checked against the
// funds themselves on 2026-12-23: SPY +0.77% from its holdings against +0.79%, QQQ +1.22 / +1.21,
// DIA +0.65 / +0.61, SMH +1.76 / +1.76, XLK +1.25 / +1.26.
//
// ⛔ THE FUND'S OWN MOVE IS THE TOTAL, NEVER THE SUM. What the listed holdings do not explain is shown
// as "everything else". ⛔ A fund whose stocks are a small part of it (3x funds hold swaps, a Japan fund
// holds shares with no US price) is not broken down: `MIN_WEIGHT`.
import jsonFetcher from '../../../utils/jsonFetcher'

export const fundHoldingsUrl = (sym) => `/api/etf/holdings/${encodeURIComponent(sym)}`
export const PRICE_POLL_MS = 30_000
/** `/api/live-prices` takes 250 tickers a request (`_MAX_TICKERS`); two requests cover the S&P 500. */
const PER_REQUEST = 250
export const MAX_HOLDINGS = 2 * PER_REQUEST - 1
/** The least share of the fund, in percent, that its listed stocks must make up. */
export const MIN_WEIGHT = 85

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Pure: the holdings with a weight, largest first, at most `MAX_HOLDINGS`, and what they add up to. */
export function fundHoldings(body) {
  const all = (Array.isArray(body?.holdings) ? body.holdings : [])
    .filter((h) => h?.sym && num(h.weight) > 0)
    .map((h) => ({ sym: String(h.sym).toUpperCase(), weight: h.weight }))
    .sort((a, b) => b.weight - a.weight)
  return { list: all.slice(0, MAX_HOLDINGS), count: all.length, weight: all.reduce((s, h) => s + h.weight, 0) }
}

/** Today's quotes for the fund and its holdings, in at most two requests. */
export async function fetchQuotes(joined) {
  const syms = joined.split(',')
  const parts = []
  for (let i = 0; i < syms.length; i += PER_REQUEST) parts.push(syms.slice(i, i + PER_REQUEST))
  const got = await Promise.all(parts.map((p) => jsonFetcher(`/api/live-prices?tickers=${encodeURIComponent(p.join(','))}`)))
  return Object.assign({}, ...got.map((g) => g?.prices || g || {}))
}

/** Pure: the fund's own `move`, a row for every holding with a return today, and the `weight` those rows cover.
 *  A holding with no price today is left out, never counted as flat. */
export function fundRead(sym, list, quotes) {
  const move = num(quotes?.[sym]?.change_pct)
  const rows = []
  for (const h of list) {
    const ret = num(quotes?.[h.sym]?.change_pct)
    if (ret != null) rows.push({ sym: h.sym, weight: h.weight, ret, contrib: (ret * h.weight) / 100 })
  }
  return { move, rows, weight: rows.reduce((s, r) => s + r.weight, 0) }
}
