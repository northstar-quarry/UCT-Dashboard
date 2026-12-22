// app/src/components/chart/engine/tvRunWindow.js
//
// ─── A SCRIPT THAT CARRIES VALUES FROM BAR TO BAR, RUN FROM TRADINGVIEW'S FIRST BAR ───────────────────────────────
//
// A document that must start on TradingView's bar 0 (`meta.runtimeHistory === 'listing'`) is refused by name on every
// chart that does not start at the listing (`runtime:history-start`). On an intraday chart TradingView does not start at
// the listing either (`tvRunStart.js`). Where the chart PROVED TradingView's first bar and holds it
// (`tvRunStartStamp.js` stamps `ctx.tvRunStart`; the PINE_TV_START switch decides whether it may), the run is computed
// from that bar exactly as a run from the listing is, and widened back to the chart: blank before it, because those bars
// do not exist for the script on TradingView.
// ⛔ No stamp (the switch is off, a daily chart, a server run, an alert): nothing here applies and the lane answers as
// before, word for word. ⛔ Everything else stays refused WHOLE; an unproven stamp only says why in plain words.
// Pure, and shared with the runtime worker: it imports no clock, no calendar and no store.

import { calcBarsWindowOf, widenToChart } from './calcBarsWindow.js'
import { RUNTIME_OBJECTS_KEY, RUNTIME_WARMUP_KEY } from './runtime/runtimeObjects.js'
import { RUNTIME_OVERNIGHT_KEY } from './runtime/overnightTail.js'

/** The code the note rides the member's strip under. */
export const TV_RUN_START_CODE = 'chart:tv-first-bar'

/** A bar's time in unix seconds (`{t}` or a number; milliseconds accepted), or NaN. */
export function secondsOfBar(bar) {
  const t = bar && typeof bar === 'object' ? bar.t : bar
  if (typeof t !== 'number' || !Number.isFinite(t)) return NaN
  return t > 1e11 ? t / 1000 : t
}

/** The index of the bar opening at `t` (unix seconds), or -1. */
export function indexOfTime(rows, t) {
  let lo = 0
  let hi = (rows ? rows.length : 0) - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const v = secondsOfBar(rows[mid])
    if (v === t) return mid
    if (v < t) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

/** What of a stamp changes a run: part of every key a run is kept or coalesced under. '' without one. */
export function tvRunStartSignature(stamp) {
  if (!stamp || typeof stamp !== 'object') return ''
  return stamp.proven === true ? `|tv${stamp.t}` : `|tv-${stamp.why}`
}

/** The sentence a member reads on an indicator started this way. */
export function tvRunStartNote(t) {
  const day = new Date(t * 1000).toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' })
  return `Calculated from ${day}, the first bar TradingView uses on this chart.`
}

/** `{t, cut}` of a column record whose run started on TradingView's first bar, or null. */
export function tvRunStartOf(cols) {
  const w = cols && typeof cols === 'object' ? cols[RUNTIME_WARMUP_KEY] : null
  return (w && typeof w === 'object' && w.tvRunStart) || null
}

/**
 * Does this run take TradingView's start? null: no (the lane answers as before). `{cut, t, plain}`: run
 * `rows.slice(cut)` as from the listing. `{why, plain}`: not certain; a refusal of the start says why. `plain` is the
 * context without the stamp.
 */
export function tvRunWindowOf(def, rows, ctx) {
  const stamp = ctx && ctx.tvRunStart
  if (!stamp || typeof stamp !== 'object') return null
  const { tvRunStart: _stamp, ...plain } = ctx
  if (!(def && def.meta && def.meta.runtimeHistory === 'listing') || ctx.historyFromListing === true) return { plain }
  if (stamp.proven !== true) return { why: String(stamp.why || ''), plain }
  const cut = indexOfTime(rows, stamp.t)
  if (cut < 0) return { plain }
  // `calc_bars_count = N`: a window that starts after TradingView's first bar is the script's own start (`calcBarsWindow.js`)
  if (calcBarsWindowOf(def, rows.slice(cut))) return { plain }
  return { cut, t: stamp.t, plain }
}

function reworded(err, message) {
  const out = new Error(message)
  for (const [k, v] of Object.entries(err)) if (k !== 'message' && k !== 'stack') out[k] = v
  return out
}

/** What the run made, in the chart's own bars. (`widenToChart` moves a drawing's x; a polyline keeps its in `points`.) */
function onChart(cols, cut) {
  const out = widenToChart(cols, cut, RUNTIME_OBJECTS_KEY)
  const put = (key, value) => Object.defineProperty(out, key, { value, enumerable: false, configurable: true })
  const drawn = out[RUNTIME_OBJECTS_KEY]
  if (drawn && Array.isArray(drawn.live) && drawn.live.some((o) => o && o.family === 'polyline')) {
    put(RUNTIME_OBJECTS_KEY, { ...drawn, live: drawn.live.map((o) => {
      const p = o && o.family === 'polyline' ? o.props : null
      if (!p || !Array.isArray(p.points) || (p.xloc !== undefined && p.xloc !== 'bar_index')) return o
      return { ...o, props: { ...p, points: p.points.map((q) => (q && typeof q.x === 'number' ? { ...q, x: q.x + cut } : q)) } }
    }) })
  }
  const night = out[RUNTIME_OVERNIGHT_KEY]
  if (night && Number.isInteger(night.from)) put(RUNTIME_OVERNIGHT_KEY, { ...night, from: night.from + cut })
  return out
}

/** What the start said instead of TradingView's own bar, where a series the script reads begins after it. */
export const TV_RUN_DATA_LATER = 'This script depends on the bar it starts from, so it is drawn only from the first bar '
  + 'TradingView uses. Other data this script reads starts later than that bar here.'

/**
 * Run `run(rows, ctx)` as `tvRunWindowOf` decided.
 * @param {object[]} rows
 * @param {object} tv            `tvRunWindowOf`'s answer
 * @param {Function} run         the lane's own run
 * @param {string} historyGuard  the guard of the lane's refusal of a start
 */
export function computeTvRunWindow(rows, tv, run, historyGuard) {
  const asBefore = (why) => {
    try {
      return run(rows, tv.plain)
    } catch (err) {
      if (why && err && err.guard === historyGuard) throw reworded(err, why)
      throw err
    }
  }
  if (!Number.isInteger(tv.cut)) return asBefore(tv.why)
  const { cut, t } = tv
  let cols
  try {
    cols = run(cut ? rows.slice(cut) : rows, { ...tv.plain, historyFromListing: true })
  } catch (err) {
    // the run moved its own start (a series it reads begins later): not TradingView's bar any more
    if (err && err.guard === historyGuard) return asBefore(TV_RUN_DATA_LATER)
    if (err && Number.isInteger(err.bar)) err.bar += cut
    if (err && Number.isInteger(err.cutAt)) err.cutAt += cut
    throw err
  }
  const own = cols && cols[RUNTIME_WARMUP_KEY]
  if (own) return asBefore(TV_RUN_DATA_LATER)              // drawn from a later bar than TradingView's
  const out = onChart(cols, cut)
  // the record crosses the runtime worker's message, and a run half's column rail compares from `withheldBars` on
  Object.defineProperty(out, RUNTIME_WARMUP_KEY, { enumerable: false, configurable: true,
    value: { withheldBars: cut, tvRunStart: { t, cut } } })
  return out
}
