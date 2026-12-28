// What a trade comes to, worked out from what is typed in a form as the server will work it out: fees come off the result, and
// R is on the original stop.
import { positionPnlDollar, tradeRMultiple } from '../../../lib/journal-2-0'

/** { net, r, fees }, or null until there is enough to work it out. `r` is null without a stop. */
export function tradeResult({ side, shares, entryPrice, exitPrice, stop, fees }) {
  const [n, entry, exit, at, cost] = [shares, entryPrice, exitPrice, stop, fees].map(Number)
  if (!(n > 0 && entry > 0 && exit > 0)) return null
  const paid = cost > 0 ? cost : 0
  return {
    net: positionPnlDollar({ side, shares: n, entryPrice: entry }, exit) - paid,
    r: at > 0 ? tradeRMultiple({ side, entryPrice: entry, exitPrice: exit, originalStop: at }) : null,
    fees: paid,
  }
}
