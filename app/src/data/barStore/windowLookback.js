// app/src/data/barStore/windowLookback.js — the date-window trim's use of how far left of a view its studies read (2026-12-26).
//
// ⛔⛔ (review of #6571, F1) A TRIMMED WINDOW KEEPS THE VIEW'S WIDTH PLUS THE LOOKBACK, AND THE LOOKBACK IS THE CHART'S
// OWN. The trim (network `_trimWindow`) lands the newest rows holding a view's drawn rows: its width plus the 400 rows
// `rowsLeftOfDate` leaves for the averages. How far back the chart's drawing reads is ONE authority's answer,
// components/chart/historyLookback `historyLookbackOf` (#6578: shared with the switch's floor, #6576), a raw number or null
// (unknown). This module only applies it to the trim: null is NO_TRIM (the read lands whole, exactly as before the trim),
// and a reach past the 400 rows the drawn rows carry raises them (`drawnWithLookback`, the bound at this call site).
//
// `setChartLookback` keeps the charts mounted now (StockChart, from its own historyLookbackOf answer through
// `trimLookback`): the switch's prepare and the date box's read-ahead (prefetch, ChartWidget) ask before the chart that will
// show the rows has their key, so they use the largest lookback of every chart on the page; none mounted: NO_TRIM.
import { COVER_ROWS } from './coverRows'

/** The lookback the drawn rows already carry (paintLog VIEW_LOOKBACK_ROWS: `rowsLeftOfDate` = width + this). */
export const DRAWN_LOOKBACK_ROWS = COVER_ROWS - 200
/** A chart whose drawing's reach is unknown: its windows land whole. */
export const NO_TRIM = Infinity

/** The trim's lookback for a historyLookbackOf answer: its rows, or NO_TRIM for null (unknown) or anything not a count. */
export function trimLookback(raw) {
  return Number.isFinite(raw) && raw >= 0 ? raw : NO_TRIM
}

/** The drawn rows to ask (`drawn`: coverRows windowDrawnRows of width + DRAWN_LOOKBACK_ROWS) for studies reading `lookback`. */
export function drawnWithLookback(drawn, lookback) {
  if (!(Number.isFinite(lookback) && lookback >= 0)) return NO_TRIM
  if (!(drawn > 0)) return 0
  return drawn + Math.max(0, Math.ceil(lookback) - DRAWN_LOOKBACK_ROWS)
}

// chart id -> its lookback, as a function of the timeframe and session read (the charts mounted now)
// ⛔ (review of #6578, F3) PER CHART, FOR THE KEY BEING READ. A chart's reach depends on the timeframe and the session (a
// session AVWAP is 78 rows on 5m and 390 on 1m), so the page's answer for a read of `tf` asks every chart what IT would
// read at `tf`: a 5m chart's 78 never bounds the 1m read a 1m chart needs 390 of.
const mounted = new Map()
/** A mounted chart's lookback: `lookbackAt(tf, extended)` (trimLookback of its historyLookbackOf answer at that timeframe
 *  and session); returns its removal. */
export function setChartLookback(id, lookbackAt) {
  const entry = { lookbackAt }
  mounted.set(id, entry)
  return () => { if (mounted.get(id) === entry) mounted.delete(id) }
}
/** The largest lookback, at timeframe `tf` and session `extended`, of the charts mounted now; none: NO_TRIM (an ask before
 *  any chart is untrimmed), and so is any chart's that cannot say. */
export function pageWindowLookback(tf, extended = false) {
  if (!mounted.size) return NO_TRIM
  let most = 0
  for (const { lookbackAt } of mounted.values()) {
    let v = NO_TRIM
    try { v = typeof lookbackAt === 'function' ? lookbackAt(tf, !!extended) : NO_TRIM } catch { v = NO_TRIM }
    if (!(Number.isFinite(v) && v >= 0)) return NO_TRIM
    most = Math.max(most, v)
  }
  return most
}
/** (tests) */
export function _resetChartLookbacksForTests() { mounted.clear() }
