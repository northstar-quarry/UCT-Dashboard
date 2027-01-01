// The quote header's session line (top-tier audit #8, Robinhood's header): outside the regular session a quote header
// says which session the market is in, calmly, and in pre-market / after hours / overnight carries that session's own
// price and change as a quieter second line under the regular quote.
//
// This is NOT the chart's LIVE/STALE pill (hidden by the owner 2026-11-11, and it stays hidden): it names the market's
// session, never the feed's health.
//
// Two sources, both already in the product; nothing here guesses a session or a holiday:
//   the SESSION is the market clock's (hooks/useMarketOpen -> lib/marketClock, the NYSE calendar in
//     lib/marketClock/market_calendar.json, holidays and early closes included, on the server's clock);
//   the PRICE is the live price row's (api/routers/live_prices.py): `ext_price` is the extended session's last print,
//     `ext_fresh` says that print is from THIS session (not last night's), `overnight` marks an overnight-session print
//     (20:00 to 04:00 ET). The reference close is the Watchlist's RTH · EXT one (pages/Watchlists.jsx sessionQuote):
//     pre-market moves from the previous close, after hours and overnight from the last regular close.
//   ⛔ the row's `price` is the regular close only as the server sends it. The live stream lays its last trade over it
//     (lib/liveQuoteMerge.js) and leaves the day's change alone: a header's big line comes from `headerQuote` below.
import { isPairShaped } from './pairShape'
import { parseRatio } from './ratioSymbol'

const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const known = (v) => fin(v) || null   // (the server writes 0 for a close it does not have)
/** A coin, or a ratio of coins only: no session, and no closing price. */
const aroundTheClock = (sym) => {
  const s = String(sym || '').toUpperCase()
  return isPairShaped(s) || !!parseRatio(s)?.legs.every(isPairShaped)
}

export const SESSION_LABELS = Object.freeze({
  pre: 'Pre-market',
  post: 'After hours',
  overnight: 'Overnight',
  closed: 'Market closed',
})

/**
 * What a header's big line says for one quote row, `{ price, change, change_pct }`: two numbers that belong together at
 * any hour. While the market is open, for a coin and without a market clock it is the row itself. Otherwise it is the
 * last regular close with its own change, as the Watchlist's RTH view has it (pages/Watchlists.jsx sessionQuote); until
 * 2027-01-01 the headers showed the last after-hours price beside the change of the close.
 *   the day has closed: its close (`rth_close`; on a weekend, a holiday and after an early close the row names it
 *     `day_close` only) against the close before it;
 *   it has none yet (before the open, when the vendor's day already carries pre-market trades, or once the vendor has
 *     begun its next day): the previous close, with that session's own change (an exact 0 there is what the server writes
 *     while it does not know the close before: no change, never "0.00%");
 *   no close known: the price without a change, never beside another price's.
 *   market: useMarketOpen()'s { isOpen, isPremarket, isExtended }.
 */
export function headerQuote(row, market, sym = '') {
  if (!row || !market || market.isOpen || row.asset_class === 'crypto' || aroundTheClock(sym)) return row
  const pre = row.market_session === 'pre_market'   // (such a row's `rth_close` is the previous close)
  const own = pre ? (market.isPremarket ? null : known(row.day_close)) : known(row.rth_close) ?? known(row.day_close)
  const prev = known(row.prev_close)
  if (own == null) {
    if (prev == null) return { price: row.price }
    return known(row.prev_change) == null ? { price: prev } : { price: prev, change: row.prev_change, change_pct: row.prev_change_pct }
  }
  return prev == null ? { price: own } : { price: own, change: own - prev, change_pct: ((own - prev) / Math.abs(prev)) * 100 }
}

/**
 * The same for a place with no line of its own for the pre-market: a row of a list, the phone's stock sheet, the ticker
 * popup. Before the open it keeps the pre-market price, so that who looks for the morning's movers finds them there, with
 * the change counted from that very price (the server's own is up to 15 seconds older, as in the session: liveQuoteMerge.js).
 * It was the evening and the night that were mixed up.
 *   Both have to say pre-market, the market clock and the row. The clock alone is not enough: from 04:00:00 until the
 *   server's next row every stock still carries the evening's price. The row alone is not either: on a holiday's morning the
 *   server takes the day for a weekday. Each of those is the last close like any other hour's.
 */
export function rowQuote(row, market, sym = '') {
  if (!market?.isPremarket || row?.market_session !== 'pre_market') return headerQuote(row, market, sym)
  const prev = known(row.prev_close)
  if (!(row.price > 0) || prev == null || row.asset_class === 'crypto' || aroundTheClock(sym)) return row
  return { price: row.price, change: row.price - prev, change_pct: ((row.price - prev) / Math.abs(prev)) * 100 }
}

/**
 * The session line for one quote row, or null when there is none to show (the regular session, a symbol with no
 * session such as a currency pair, or no market clock).
 *   market: useMarketOpen()'s { isOpen, isPremarket, isExtended }.
 * Returns { key: 'pre'|'post'|'overnight'|'closed', label, price, change, changePct } where price/change/changePct are
 * null when the session has no print of its own yet (the label alone is shown then).
 */
export function quoteSessionLine(row, market, sym = '') {
  if (!market || market.isOpen) return null
  if (sym && isPairShaped(String(sym).toUpperCase())) return null   // a pair trades around the clock: no session
  let key
  if (market.isPremarket) key = 'pre'
  else if (market.isExtended) key = 'post'
  else key = row?.overnight === true && fin(row?.ext_price) > 0 ? 'overnight' : 'closed'
  const out = { key, label: SESSION_LABELS[key], price: null, change: null, changePct: null }
  if (key === 'closed' || !row) return out
  const ext = fin(row.ext_price)
  const fresh = ext > 0 && (row.ext_fresh === true || key === 'overnight')
  if (!fresh) return out
  const ref = key === 'pre'
    ? fin(row.prev_close)
    : (fin(row.rth_close) ?? fin(row.day_close) ?? fin(row.price))
  if (!(ref > 0)) return { ...out, price: ext }
  const change = ext - ref
  return { ...out, price: ext, change, changePct: (change / ref) * 100 }
}
