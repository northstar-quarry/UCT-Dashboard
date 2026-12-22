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
//   the PRICE is the live price row's (api/routers/live_prices.py): `price` stays the regular session's close outside
//     regular hours, `ext_price` is the extended session's last print, `ext_fresh` says that print is from THIS
//     session (not last night's), `overnight` marks an overnight-session print (20:00 to 04:00 ET). The reference close
//     is the Watchlist's RTH · EXT one (pages/Watchlists.jsx sessionQuote): pre-market moves from the previous close,
//     after hours and overnight from the last regular close.
import { isPairShaped } from './cryptoPairs'

const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export const SESSION_LABELS = Object.freeze({
  pre: 'Pre-market',
  post: 'After hours',
  overnight: 'Overnight',
  closed: 'Market closed',
})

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
