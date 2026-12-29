// app/src/pages/terminal/panels/layerAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint; review of #6682, findings A3 and R4) THE TICKER A PRICE CHART'S HIDDEN CHART IS FIRST BUILT ON.
// Built when a row was first named, the hidden chart was built under the mouse that named it: about 64 ms on a normal PC, 429 on a slow one, in
// front of the member's first click. So it is given a ticker nobody named, the way a list gives a /charts chart its next row.
//
// ⛔ A NAME GIVEN TO A SECURITY REACHES EVERY CHART ON IT, AND AT ONCE: the double buffer waits for a chart's own first pass only when nothing is
// published. So the ticker is given once EVERY chart on the security that still lacks its hidden one has drawn itself (ChartPanel says when),
// and it goes with the last of them, not the first: the double buffer builds one at a time. A chart that never draws (no bars) leaves the others
// as they were before this: built at the first row named.
import { publishScanNeighbors } from '../../../components/chart/neighborFrames'

/** A ticker every browser's own copy holds, and never the one shown. */
export const builtOn = (sym) => (sym === 'SPY' ? 'QQQ' : 'SPY')

const waiting = new Map()   // security -> Map(chart -> has it drawn itself, and the browser been idle since)
const given = new Set()     // the securities whose ticker stands now

function look(sym, came) {
  const charts = waiting.get(sym)
  const all = charts.size > 0 && [...charts.values()].every(Boolean)
  if (!charts.size) waiting.delete(sym)
  if (all ? !came && given.has(sym) : !given.has(sym)) return
  if (all) given.add(sym); else given.delete(sym)
  publishScanNeighbors(sym, all ? [builtOn(sym)] : [])
}

/** `chart` (any object of its own), showing `security`, waits for its hidden chart; `ready`: it may be built. Returns the end of the wait. */
export function awaitLayer(security, chart, ready) {
  const sym = String(security).toUpperCase()
  if (!waiting.has(sym)) waiting.set(sym, new Map())
  const charts = waiting.get(sym)
  charts.set(chart, ready)
  look(sym, true)
  return () => { charts.delete(chart); look(sym, false) }
}
