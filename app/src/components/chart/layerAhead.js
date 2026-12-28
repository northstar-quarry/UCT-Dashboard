// app/src/components/chart/layerAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint; review of #6682, findings A3 and R4) THE TICKER A CHART'S HIDDEN CHART IS FIRST BUILT ON (useSoloLayers.jsx).
// Built when a ticker was first named, the hidden chart was built under the mouse that named it: about 64 ms on a normal PC, 429 on a slow one, in
// front of the member's first click. So it is given a ticker nobody named, the way a list gives a /charts chart its next row.
//
// ⛔ A NAME GIVEN TO A SECURITY REACHES EVERY CHART ON IT, AND AT ONCE: the double buffer waits for a chart's own first pass only when nothing is
// published. So the ticker is given once EVERY chart on the security that still lacks its hidden one has drawn itself (useSoloLayers says when),
// and it goes with the last of them, not the first: the double buffer builds one at a time. A chart that has drawn nothing for LAYER_WAIT_MAX_MS (no
// bars, a failed read) is not waited for.
//
// ⛔ A LIST'S ROWS COME FIRST (review of #6682, F4). The names are one per security for the whole page, the Charts board kept behind this screen
// included. Where a list has named the rows around this security nothing is given (the hidden chart is built on the list's row), and only what was
// given here is taken away.
import { publishScanNeighbors, scanNeighborsFor, typedNextFor } from './neighborFrames'

/** How long the other charts on a security wait for one that has drawn nothing. */
export const LAYER_WAIT_MAX_MS = 8000

/** A ticker every browser's own copy holds, and never the one shown. */
export const builtOn = (sym) => (sym === 'SPY' ? 'QQQ' : 'SPY')

const waiting = new Map()   // security -> Map(chart -> has it drawn itself, and the browser been idle since)
const given = new Set()     // the securities whose ticker stands now

// what stands for `sym` besides a typed or rested-on ticker (that one has its own place, and leads)
const listed = (sym) => { const typed = typedNextFor(sym); return scanNeighborsFor(sym).filter((s) => s !== typed) }

function look(sym, came) {
  const charts = waiting.get(sym)
  const all = charts.size > 0 && [...charts.values()].every(Boolean)
  if (!charts.size) waiting.delete(sym)
  if (all ? !came && given.has(sym) : !given.has(sym)) return
  const mine = given.has(sym)
  if (all) given.add(sym); else given.delete(sym)
  if (listed(sym).some((s) => !(mine && s === builtOn(sym)))) return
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
