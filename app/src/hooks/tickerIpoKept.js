// (2026-12-26) The symbol's listing as this browser KEEPS it, read synchronously with no request: the bar store calls a
// date window whose rows begin on the first trade day whole however short (data/barStore/network.js `_listingWhole`).
// Its own leaf (not useTickerIpo.js): many suites replace that hook's module with a default-only double, and the bar store
// is built in them too. The record is the one useTickerIpo persists (`lsPut`: FINAL answers with a list date only, kept
// TICKER_IPO_TTL_MS); this reader never writes. ⛔ It hands back only a FINAL answer, and the bar store takes only one that
// says `history_from_first_trade: true` (which no outdated answer can: useTickerIpo `outdatedTickerIpo` needs `false`).
import { TICKER_IPO_PREFIX, TICKER_IPO_TTL_MS } from '../lib/persistence/tickerCaches'

function read(sym, now) {
  try {
    const raw = localStorage.getItem(TICKER_IPO_PREFIX + sym)
    if (!raw) return null
    const { t, d } = JSON.parse(raw)
    if (!t || now - t > TICKER_IPO_TTL_MS || !d) return null
    return d
  } catch {
    return null
  }
}

/** The kept FINAL listing of `sym` (`{ list_date, first_trade_date?, first_trade_final, history_from_first_trade?, ... }`),
 *  or null: none kept, expired, not final, no storage. Never throws. */
export function keptTickerIpo(sym, now = Date.now()) {
  if (!sym || typeof sym !== 'string') return null
  const up = sym.toUpperCase()
  const d = read(sym, now) ?? (up !== sym ? read(up, now) : null)
  return d && typeof d === 'object' && d.first_trade_final === true ? d : null
}
