import { toMs } from '../../../../lib/presentation/relativeTime'

/** The trades that lost screenshots most likely belong to, likeliest first: the same symbol, then the exit closest to the day the
 *  first of them was added. Without a day the newest trade comes first. */
export function nearestTrades({ symbol, date }, trades) {
  const day = toMs(date)
  const far = (t) => (Number.isFinite(day) ? Math.abs(toMs(t.exitDate) - day) : -toMs(t.exitDate)) || 0
  const other = (t) => (t.symbol === symbol ? 0 : 1)
  return [...trades].sort((a, b) => other(a) - other(b) || far(a) - far(b))
}
