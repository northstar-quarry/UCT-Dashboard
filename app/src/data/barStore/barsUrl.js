// app/src/data/barStore/barsUrl.js — THE BarStore /api/bars URL and its bar count (moved out of network.js, 2026-11-29).
//
// ⭐ A LEAF: it imports only small pure modules, so lib/bootChartBars.js can load it at the page's boot and build the
// board's first chart URL the moment the preferences land. Loading network.js for that took as long as the whole /charts
// module graph (its chunks sit in the workspace's cycle: A/B 46280179137, the early ask never left before the chart's
// own). network.js re-exports both; every other caller keeps importing them from there.

import { etDateOf } from '../../utils/historyPrepend'
import { firstPaintBarsFor, fullBarsFor, FIRST_PAINT_BARS, dateCoverFor } from '../../utils/barsBackfill'
import { barsSessionQuery } from '../../components/chart/barTime'
import { parseKey, isIntradayTf } from './types'

/** Bars to ask for: the chart's first-paint count, or the depth a caller ensured. `cover` (D/W/M): the rows a view will
 *  draw (review of #2934, B1: barsBackfill dateCoverFor; 0, a warm, asks the default page). */
export function barsCountFor(key, { depth = 0, session = 'rth', cover = 0 } = {}) {
  const p = parseKey(key)
  if (!p) return FIRST_PAINT_BARS
  const eth = p.session ? p.session === 'eth' : session === 'eth'
  const base = isIntradayTf(p.tf) ? firstPaintBarsFor(p.tf, eth) : dateCoverFor(p.tf, cover)
  const want = Math.max(base, Math.floor(Number(depth) || 0))
  return Math.min(want, fullBarsFor(p.tf) || want)
}

/** THE BarStore /api/bars URL. `session` applies to intraday; a 60m key carries its own. */
export function barsUrl(key, { bars, since = null, to = null, session = 'rth' } = {}) {
  const p = parseKey(key)
  if (!p) return null
  const eth = p.session ? p.session === 'eth' : session === 'eth'
  const sess = isIntradayTf(p.tf) ? barsSessionQuery(p.tf, eth) : ''
  const toDate = to ?? (p.window ? etDateOf(p.window.to) : null)
  let u = `/api/bars/${encodeURIComponent(p.sym)}?tf=${p.tf}&bars=${bars ?? barsCountFor(key, { session })}${sess}`
  if (since != null) u += `&since=${since}`
  if (toDate) u += `&to=${encodeURIComponent(toDate)}`
  return u
}
