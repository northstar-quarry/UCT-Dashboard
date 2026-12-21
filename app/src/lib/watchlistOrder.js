// The symbols of the watchlist a member is looking at, in the order drawn (Lane Y5 / continuity analysis X9).
//
// The phone chart's symbol strip swipes through the ACTIVE watchlist: left = next, right = previous (TradingView
// phone). The watchlist widget already knows its drawn order (Watchlists' `orderedSymsFlat`, the sequence its arrow
// keys walk); it publishes it here, and the strip reads it at swipe time. A plain module value, never React state:
// nothing re-renders for it, and a list that is not mounted simply has published nothing (or its last order).

let current = { syms: [], at: 0 }

export function publishWatchlistOrder(syms) {
  if (!Array.isArray(syms) || syms.length === 0) return
  current = { syms: syms.slice(), at: Date.now() }
}

export function watchlistOrder() { return current.syms }

/** The symbol `step` (+1 next, -1 previous) away from `sym` in `order`, wrapping; the first one when `sym` is not in it. */
export function stepThrough(order, sym, step) {
  const list = Array.isArray(order) ? order.filter(Boolean) : []
  if (list.length === 0) return null
  const i = list.findIndex((s) => String(s).toUpperCase() === String(sym || '').toUpperCase())
  if (i < 0) return list[step < 0 ? list.length - 1 : 0]
  if (list.length === 1) return null
  return list[(i + step + list.length) % list.length]
}

export function __resetWatchlistOrderForTest() { current = { syms: [], at: 0 } }
