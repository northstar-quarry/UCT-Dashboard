// B5/N4: the ONE rule for the price and change a member sees for a stock. The list row, the chart
// pane's header and the why strip all read it, so they can never disagree.
//
// Price and change are ONE pair from ONE moment. With a live price, both are live (a live price
// without a change shows no change). Without one, both are the snapshot's: a live change that
// arrived without a price is never paired with the snapshot price. A stock that did not trade
// (vol_ratio 0) shows no change.
import { headerQuote } from '../../../lib/quoteSession'

export function livePriceOf(row, live) {
  const hasLive = Number.isFinite(live?.price)
  const liveChg = Number.isFinite(live?.change_pct) ? live.change_pct : null
  const price = hasLive ? live.price : row?.price
  const chg = row?.vol_ratio === 0 ? null : hasLive ? liveChg : row?.chg_pct_1d
  return { price, chg, live: hasLive }
}

/**
 * The list's live quotes ({ ticker: quote }) as one moment each, at any hour. Outside the regular session the stream lays
 * its last after-hours trade over a quote's `price` and leaves the day's change alone (lib/liveQuoteMerge.js), so until
 * 2027-01-01 a row said Oncolytics' 6.48 of the evening beside the -23.91% of its close at 6.11. There the list keeps the
 * last regular close with its own change: what the other columns, the order of the rows and the charts' headers
 * (lib/quoteSession.js headerQuote) go by. The chart beside the list still shows the after-hours price, named as such.
 *   market: useMarketOpen()'s. A quote that names no close at all stays as it is.
 */
export function oneMoment(prices, market) {
  if (!prices || !market || market.isOpen) return prices
  const out = {}
  for (const [ticker, q] of Object.entries(prices)) {
    const knows = q && (q.rth_close || q.day_close || q.prev_close)
    const pair = knows ? headerQuote(q, market, ticker) : q
    out[ticker] = pair === q ? q : { ...q, price: pair.price, change: pair.change ?? null, change_pct: pair.change_pct ?? null }
  }
  return out
}
