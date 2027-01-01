// B5/N4: the ONE rule for the price and change a member sees for a stock. The list row, the chart
// pane's header and the why strip all read it, so they can never disagree.
//
// Price and change are ONE pair from ONE moment. With a live price, both are live (a live price
// without a change shows no change). Without one, both are the snapshot's: a live change that
// arrived without a price is never paired with the snapshot price. A stock that did not trade
// (vol_ratio 0) shows no change.
//
// The one exception: outside the session a live price can be the last close while that close's own change is not known
// (`change_pct` null, oneMoment below). When it is the snapshot's own price, the snapshot's change is that price's.
import { rowQuote } from '../../../lib/quoteSession'

const CENT = 0.0051 // the feed writes a close in cents

export function livePriceOf(row, live) {
  const hasLive = Number.isFinite(live?.price)
  const liveChg = Number.isFinite(live?.change_pct) ? live.change_pct : null
  const price = hasLive ? live.price : row?.price
  const snapshots = !hasLive || (live.change_pct === null && Math.abs(live.price - row?.price) < CENT)
  const chg = row?.vol_ratio === 0 ? null : snapshots ? row?.chg_pct_1d : liveChg
  return { price, chg, live: hasLive }
}

/**
 * The list's live quotes ({ ticker: quote }) as one moment each, at any hour. In the evening and at night the stream lays
 * its last after-hours trade over a quote's `price` and leaves the day's change alone (lib/liveQuoteMerge.js), so until
 * 2027-01-01 a row said Oncolytics' 6.48 of the evening beside the -23.91% of its close at 6.11. There the list keeps the
 * last regular close with its own change: what the other columns, the order of the rows and the charts' headers go by. The
 * chart beside the list still shows the after-hours price, named as such. Before the open nothing is touched: the
 * pre-market price and its move already belong together (lib/quoteSession.js rowQuote).
 *   market: useMarketOpen()'s. A quote that names no close at all stays as it is; with nothing to change, `prices` itself.
 */
export function oneMoment(prices, market) {
  if (!prices || !market || market.isOpen) return prices
  let out = prices
  for (const [ticker, q] of Object.entries(prices)) {
    if (!q || !(q.rth_close || q.day_close || q.prev_close)) continue
    const pair = rowQuote(q, market, ticker)
    if (pair === q) continue
    if (out === prices) out = { ...prices }
    out[ticker] = { ...q, price: pair.price, change: pair.change ?? null, change_pct: pair.change_pct ?? null }
  }
  return out
}
