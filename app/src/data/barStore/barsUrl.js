// app/src/data/barStore/barsUrl.js — THE /api/bars URL and its bar count: the ONE builder (2026-11-29).
//
// ⭐ A LEAF, so the page's boot can import it STATICALLY: lib/bootChartBars.js builds the board's first chart URL the moment
// the preferences land. Its only imports are utils/barsBackfill.js (a one-module leaf of constants and pure counts) and
// components/chart/barTime.js (already in the entry). network.js `barsUrl` / `barsCountFor` parse the store key and call
// these, so the chart's request and the boot's ask cannot spell the URL two ways. (A dynamic import of network.js, or of
// any module in the /charts graph, resolved only when that whole graph had evaluated: rig 46280179137 / 46281405299.)
import { firstPaintBarsFor, fullBarsFor, dateCoverFor } from '../../utils/barsBackfill'
import { barsSessionQuery } from '../../components/chart/barTime'

/** Bars to ask for a series: the first-paint count (intraday) or the view's date cover (D/W/M), raised to `depth`, capped
 *  at the timeframe's full depth. */
export function barsCountOf({ tf, intraday, eth = false, depth = 0, cover = 0 }) {
  const base = intraday ? firstPaintBarsFor(tf, eth) : dateCoverFor(tf, cover)
  const want = Math.max(base, Math.floor(Number(depth) || 0))
  return Math.min(want, fullBarsFor(tf) || want)
}

/** THE /api/bars URL. `intraday`: the session query applies (`eth`); `toDate`: an ET date the window ends at. */
export function barsUrlOf({ sym, tf, intraday, eth = false, bars, since = null, toDate = null }) {
  const sess = intraday ? barsSessionQuery(tf, eth) : ''
  let u = `/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=${bars}${sess}`
  if (since != null) u += `&since=${since}`
  if (toDate) u += `&to=${encodeURIComponent(toDate)}`
  return u
}
