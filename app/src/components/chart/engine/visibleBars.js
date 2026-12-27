// app/src/components/chart/engine/visibleBars.js
//
// ⭐⭐ ENGINE 153 — A SCRIPT THAT READS WHICH BARS ARE ON THE SCREEN (`chart.left_visible_bar_time`, `chart.right_visible_bar_time`).
//
// TradingView's rule, measured 2026-12-24 (hist-check-550, NYSE:RDDT 1D, beside the chart's own time scale):
//   * left  = the opening time of the bar at floor(first visible position), so a bar cut by the left edge counts;
//   * right = that of the bar at ceil(last visible position), or of the newest bar where the view reaches past it;
//   * both are ONE value on every bar of a run, and the script runs again once the member has stopped moving the chart
//     (between 2.5 and 6.5 seconds after a drag).
// Our time scale counts positions the same way, so the binder joins the two times to such an instance's settings under their own Pine
// names (as `objectTheme.withChartColours` joins the chart's colours): every memo, worker and prepared switch already keys on the
// settings. The chart asks `binder.visibleBarsMoved()` a moment after its view settles and runs its pass again when it did.
// ⛔ A scan or an alert has no view: nothing is joined there, and the names stop by name.

import { computeClock } from '../indicators.js'

export const VISIBLE_LEFT = 'chart.left_visible_bar_time'
export const VISIBLE_RIGHT = 'chart.right_visible_bar_time'
/** How long after the last move of the view a script that reads it is computed again. */
export const VISIBLE_SETTLE_MS = 700

/** (or its library does: `PineCoders/VisibleChart` is the published one whose lines read them) */
const READ = /\bchart\.(?:left|right)_visible_bar_time\b|\bimport\s+PineCoders\s*\/\s*VisibleChart\s*\//
const _reads = new WeakMap()
/** Does this definition's script read the visible bars? */
export function readsVisibleBars(def) {
  if (!def || typeof def !== 'object') return false
  let reads = _reads.get(def)
  if (reads === undefined) {
    const c = def.compute || {}
    reads = [c.source, c.runtimeObjects && c.runtimeObjects.source].some((s) => typeof s === 'string' && READ.test(s))
    _reads.set(def, reads)
  }
  return reads
}

const isMs = (v) => typeof v === 'number' && Number.isFinite(v)
/** The two times among `inputs` (`{[Pine name]: milliseconds}`), or null. */
export const visibleBarsIn = (inputs) => (inputs && isMs(inputs[VISIBLE_LEFT]) && isMs(inputs[VISIBLE_RIGHT])
  ? { [VISIBLE_LEFT]: inputs[VISIBLE_LEFT], [VISIBLE_RIGHT]: inputs[VISIBLE_RIGHT] } : null)

/** The two times for a view over `bars` (`range` = the time scale's visible logical range), or null where there is no view. */
export function visibleTimesOf(range, bars, tf) {
  const n = Array.isArray(bars) ? bars.length : 0
  if (!n || !range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return null
  const at = (i) => bars[Math.min(n - 1, Math.max(0, i))]
  const { time } = computeClock([at(Math.floor(range.from)), at(Math.ceil(range.to))], tf)
  return visibleBarsIn({ [VISIBLE_LEFT]: time[0] * 1000, [VISIBLE_RIGHT]: time[1] * 1000 })
}

const _joined = new WeakMap()
/** The instance as the engine reads it under this view: the SAME object unless its script reads the visible bars. */
export function withVisibleBars(inst, def, times) {
  if (!inst || !times || !readsVisibleBars(def)) return inst
  const hit = _joined.get(inst)
  if (hit && hit.left === times[VISIBLE_LEFT] && hit.right === times[VISIBLE_RIGHT]) return hit.out
  const out = { ...inst, inputs: { ...(inst.inputs || {}), ...times } }
  _joined.set(inst, { left: times[VISIBLE_LEFT], right: times[VISIBLE_RIGHT], out })
  return out
}

/** `inputs` without the two: what a picture on screen is kept by while the run for a moved view is under way. */
export function withoutVisibleBars(inputs) {
  if (!visibleBarsIn(inputs)) return inputs
  const { [VISIBLE_LEFT]: _l, [VISIBLE_RIGHT]: _r, ...rest } = inputs
  return rest
}
