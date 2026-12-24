// app/src/components/chart/chartMoment.js
//
// THE MOMENT A CHART IS COMPUTED (Pine's `timenow`), taken here and nowhere else.
//
// ⭐ ONE MOMENT PER BARS ARRAY: the first time a chart asks about an array of bars, the clock is read and the answer kept with
// that array. New data and a new tick each hand the chart a new array, so the moment moves exactly when the values are computed
// again anyway. A repaint (a scroll, a setting, a theme) asks about the same array and gets the same moment, so no memo is
// missed and no run is repeated between ticks; every pane of one chart, and a check made beside it, is told the same moment.
// ⚰️ The two alternatives: read at each paint, every repaint of a script that reads `timenow` would be a new computation; read
// once per page, the moment would be stale after the first tick.
//
// The clock is the server's (`lib/serverClock.js`), as every other decision on this chart is, so a member's PC that runs a few
// minutes off does not move a script's lines.
import { serverNow } from '../../lib/serverClock'

const _moments = new WeakMap()

/** The moment `bars` was first computed at, UNIX milliseconds (whole, as Pine counts them), or null when the chart shows a
 *  past view (`past`: a replay, a fixed range, bars handed in): what TradingView's `timenow` reads in a replay is not
 *  captured, so such a chart keeps the answer it had, its newest bar's own time. */
export function momentOfBars(bars, past = false, now = serverNow) {
  if (past || !Array.isArray(bars)) return null
  let at = _moments.get(bars)
  if (at === undefined) { at = Math.floor(now()); _moments.set(bars, at) }
  return at
}
