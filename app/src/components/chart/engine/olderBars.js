// app/src/components/chart/engine/olderBars.js
//
// ─── ⭐⭐ "THIS NEEDS OLDER BARS THAN THIS CHART HAS": WHO SAYS IT, AND WHAT THE CHART DOES ──────────────────────────
//
// A multi-chart cell first paints about 600 daily bars. A script that carries a value from the symbol's first bar, or
// looks back further than that, leaves a plot or a whole family of drawings out there, and until now the member had to
// open the chart alone to see it. `listingDeepen.js` asks for the older bars from the DOCUMENT (one construct, a switched
// recurrence): over the 323 scripts of the corpus that named none of the twelve that lost a plot or every drawing.
//
// So the question is asked of the RUN. Two facts, both required:
//   1. SOMETHING IS MISSING: a plot with no value on the last bar, or a family of drawings withheld;
//   2. THE RUN NAMES A HISTORY REASON FOR IT (`OLDER_BARS_CODES`, "off the listing", "not from the listing"), or the plot
//      is blank on every bar and its own formula reaches back past the first one. A JavaScript indicator has no formula to
//      read: its run says it asked for a window longer than the chart (`prelude.js`, `meta.reach`). ⛔ "Blank on every bar"
//      alone is no reason there either: a setting, or a read with no data, blanks a plot too.
// ⛔ "NOT COMPUTABLE" ALONE IS NEVER A REASON (coordinator ruling 2026-12-22): it also covers a read of another symbol
//    this chart cannot answer (smt-divergence), where no history helps.
// ⛔ A FEATURE THIS CHART DOES NOT DRAW YET (`objects:not-carried`) AND A COLLECTOR CUT (`objects:collector-all`) ARE NOT
//    REASONS EITHER.
import { scriptReachOf } from './jsLane/scriptWindow.js'
import { LISTING_LATER_NOTES, HISTORY_BEFORE_CHART_CODE, maxLookback } from './ast/interpret.js'

/** The sentence (coordinator ruling 2026-12-22): said once older bars were tried, or cannot be asked for here. */
export const OLDER_BARS_SENTENCE = 'Not drawn: this needs older bars than this chart has.'
/** That note's own name on the strip (`pane/plainChartNotes.js`): a chart fact, not a refusal of the script. */
export const OLDER_BARS_NOTE = 'older-bars'
/** The run half's own refusal of a chart that does not start at the symbol's first bar (`objectColumns.js`, `runtime`). */
export const NOT_FROM_LISTING = 'runtime:not-from-listing'
/** The names a run gives a value that is missing because the bars start too late. */
export const OLDER_BARS_CODES = Object.freeze(new Set([...LISTING_LATER_NOTES, HISTORY_BEFORE_CHART_CODE]))

const blankLast = (col) => !!col && col.length > 0 && !Number.isFinite(col[col.length - 1])
const blankAll = (col) => { for (let i = col.length - 1; i >= 0; i--) if (Number.isFinite(col[i])) return false; return true }

/** The formula of one plot, for a document that has one (`compute.trees`, or its only `compute.ast`). */
function treeOf(def, key) {
  const c = def && def.compute
  if (!c || c.kind !== 'ast') return null
  return (c.trees && c.trees[key]) || (c.trees ? null : c.ast) || null
}
function reachesPast(def, key, bars, cols) {
  if (def && def.compute && def.compute.kind === 'script') return scriptReachOf(cols) > bars
  const tree = treeOf(def, key)
  if (!tree) return false
  // a formula whose reach cannot be read (a window a setting decides) claims nothing
  try { return maxLookback(tree) >= bars } catch { return false }
}

/** Does a plot of this instance have no value on the last bar FOR LACK OF OLDER BARS?
 *  `rows`: the run's own withheld list (`chartClockReport(cols).withheld`: `{code, plots}`); `perBar`: the bars each code
 *  withheld (`withheldBarsReport(cols)`), where it was kept. */
export function plotsWantOlderBars(def, cols, rows, perBar) {
  for (const r of rows || []) {
    if (!r || !OLDER_BARS_CODES.has(r.code)) continue
    for (const key of r.plots || []) {
      if (!blankLast(cols[key])) continue
      const at = perBar && perBar[key] && perBar[key][r.code]
      // a reason kept bar by bar must name THE LAST BAR: most of these withhold only the first few
      if (at ? at[at.length - 1] === 1 : r.code !== HISTORY_BEFORE_CHART_CODE) return true
    }
  }
  // ⛔ a plot the run withholds under ANOTHER name (another timeframe's bar, say) has its reason: older bars are not it
  const named = new Set((rows || []).flatMap((r) => (r && !OLDER_BARS_CODES.has(r.code) ? r.plots || [] : [])))
  for (const [key, col] of Object.entries(cols || {})) {
    if (named.has(key)) continue
    if (col && typeof col.length === 'number' && blankLast(col) && blankAll(col) && reachesPast(def, key, col.length, cols)) return true
  }
  return false
}

/** Is a family of this instance's drawings withheld FOR LACK OF OLDER BARS? `host`: `hostObjectRun`'s `{reader, run}`. */
export function drawingsWantOlderBars(host) {
  const run = (host && host.run) || null
  if (!run) return false
  const by = run.withheldBy || {}
  if ((by['objects:off-listing'] || []).length) return true
  // A family drawn as none is `not-computable`, except where the chart's own start is the ONLY cause: that one the run
  // leaves to the clock's sentence (`objectRuntime.js`, `famUnknownOther`), and shows here as a create it withheld with no
  // drawing at all on the chart.
  const none = !!(run.stats && run.stats.withheldUnknown) && !(run.live || []).length
  if (!none && !(by['objects:not-computable'] || []).length) return false
  const reader = host.reader || {}
  return (reader.chartClock || []).some((r) => r && OLDER_BARS_CODES.has(r.code))
    || !!(reader.runtime && reader.runtime.served === false && reader.runtime.reason === NOT_FROM_LISTING)
}

// ─── the store between the binder and its chart (`chartClockNotice.js` says why a store, and why it is scoped) ───────

/** WHICH BARS AN ANSWER IS ABOUT: the symbol, the timeframe and the first bar. ⛔ An answer about the last symbol, or about
 *  the 600 bars held before the older ones came, says nothing about the bars on the chart now: without this a switch from
 *  a script that was short to a symbol where nothing is would ask for that symbol's history too. */
export const olderBarsAt = (symbol, tf, bars) => `${symbol || ''}\u0001${tf || ''}\u0001${(bars && bars[0] && (bars[0].t ?? bars[0].time)) ?? ''}`

const wants = new Map()      // scope -> Map(`${instanceId}\u0000${lane}` -> at)
const spent = new Map()      // scope -> at: the bars that are all this chart will ask for
const listeners = new Set()
const emit = () => { for (const fn of [...listeners]) { try { fn() } catch { /* a listener's */ } } }
const keyOf = (instanceId, lane) => `${instanceId}\u0000${lane}`

/** Record that ONE lane (`'plots'` | `'objects'`) of an instance is short of history on the bars `at` (null: it is not).
 *  Emits only on a change. */
export function setWantsOlderBars(instanceId, lane, at, scope = '') {
  if (!instanceId) return
  const own = wants.get(scope)
  const key = keyOf(instanceId, lane)
  if (((own && own.get(key)) ?? null) === (at ?? null)) return
  if (at == null) { own.delete(key); if (!own.size) wants.delete(scope) }
  else if (own) own.set(key, at)
  else wants.set(scope, new Map([[key, at]]))
  emit()
}
/** Is any script of this chart short of history on the bars it shows now? */
export function olderBarsWanted(scope, at) { for (const v of (wants.get(scope || '') || new Map()).values()) if (v === at) return true; return false }

/** The chart says these bars are all it will ask for: only then is the sentence true. */
export function setOlderBarsSpent(at, scope = '') {
  if ((spent.get(scope) ?? null) === (at ?? null)) return
  if (at == null) spent.delete(scope); else spent.set(scope, at)
  emit()
}
/** Those of `instanceIds` the sentence is true of, on this chart now. */
export function shortOfOlderBars(instanceIds, scope = '') {
  const own = wants.get(scope)
  const at = spent.get(scope)
  if (!own || at === undefined) return []
  return (instanceIds || []).filter((id) => ['plots', 'objects'].some((lane) => own.get(keyOf(id, lane)) === at))
}
export function onOlderBarsChange(fn) { listeners.add(fn); return () => listeners.delete(fn) }
/** ⛔ TEST SEAM. */
export function resetOlderBars() { wants.clear(); spent.clear(); listeners.clear() }

/** ARE THE BARS ON THE CHART ALL IT WILL ASK FOR? Daily only. `pending`: older rows are on their way; `asks`: this chart may
 *  still ask (`wantsListingDeepen`); `depth`: the rows its request names; `target`: the most it asks for; `held`: the rows
 *  it has. An answer shorter than its request is already the symbol's whole history. */
export function olderBarsAreSpent({ tf, pending, asks, depth, target, held } = {}) {
  if (tf !== 'D' || pending || !(held > 0)) return false
  return !(asks && depth < target && held >= depth)
}
