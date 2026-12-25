// tools/vendor_harness/history_claim.mjs
//
// ─── ⭐⭐ ONE AUTHORITY: DOES A CAPTURE'S HISTORY START AT THE LISTING? ──────────────────────
//
// A capture states it as `history.startsAtBar0: true` (its loaded history stopped growing AND began on the
// listing day). Every grader that leans on it reads it HERE: the lane context's `historyFromListing`
// (`ourSide.js`), the warm-bars supplier index and the bar-0 shortcut (`ourSide.js`), the no-warm-up rule
// (`compare.mjs`), the paint warm-up (`paintColours.js`) and [B-START] method (a) (`strategyHarness.js`).
//
// ⛔⛔ THE CLAIM IS REFUTED BY THE CAPTURE'S OWN DATA (coordinator ruling 2026-11-19, the GATE-BLIND follow-up).
// A capture whose OWN `plot(bar_index, …)` control row does not read 0, 1, 2 … has NOT started at TradingView's
// bar 0, whatever its metadata says, and the claim is read as FALSE. The receipt is untouched: nothing in the
// capture is edited; the grader declines to believe a statement the capture's own numbers contradict.
// ⚰️ The case: twelve captures of the 2026-09-27 vocabulary wave carried `startsAtBar0: true` with a boilerplate
// `why` naming another symbol ("NYSE:RDDT listed 2024-03-21 …") on charts that start in 2022 and 2025; their own
// bar_index rows read 8172, 7432, 11158 … on the first bar. Believed, the claim made BOTH lanes count from 0, and
// vw-int-cast / vw-nvi-pvi-truncated graded DIVERGE on every lane over an engine that is right (re-graded with the
// claim refuted: 12/12 and 9/9 MATCH). A capture with no control row keeps its claim: there is nothing to refute it.

import { listingWitnessOf } from './listing_witness.mjs'

/** The bar_index control row's title (`I00_bar_index_CONTROL`, `M00_bar_index_CONTROL`, `P00_bar_index`, …). */
export const BAR_INDEX_CONTROL = /^[A-Za-z]\d\d_bar_index(_CONTROL)?$/

/** The capture's own bar_index control row, `{id, values, times}`, or null when it has none (or no plot values). */
export function barIndexControlRow(capture) {
  const plots = (capture && capture.study && capture.study.plots) || []
  const control = plots.find((p) => BAR_INDEX_CONTROL.test(p.title || ''))
  const pv = capture && capture.plotValues
  if (!control || !pv || !Array.isArray(pv.fields) || !Array.isArray(pv.rows) || !pv.rows.length) return null
  const at = pv.fields.indexOf(control.id)
  if (at < 0) return null
  return { id: control.id, values: pv.rows.map((r) => r[at]), times: pv.rows.map((r) => r[0]) }
}

/** Why the capture's `startsAtBar0` claim is refuted by its own bar_index row, or null (no claim, no row, or the
 *  row's FIRST value is its own bar's position in the capture's bars, or 0: where TradingView began counting).
 *  ⛔ BY TIME, NOT BY ROW: a row's value is held to the POSITION of its bar (its time) in `capture.bars`. The plot
 *  values can cover only part of the bars: a capture joined onto the listing's history (`c38Joined.js`) carries
 *  every bar from the listing but the vendor's rows only for its own window, where the control row reads 8172 on
 *  bar 8172, which is exactly right. (First version compared each value to its ROW number and refuted those.) */
export function startsAtBar0Refuted(capture) {
  if (!(capture && capture.history && capture.history.startsAtBar0 === true)) return null
  return contradictedByItsRow(capture) || contradictedByItsWords(capture)
}

function contradictedByItsRow(capture) {
  const row = barIndexControlRow(capture)
  if (!row) return null
  const bars = (capture.bars && Array.isArray(capture.bars.rows)) ? capture.bars.rows : []
  const position = new Map(bars.map((r, i) => [r[0], i]))
  // ⛔ THE FIRST BAR THE ROW SPEAKS FOR, NOT EVERY BAR: where a history starts is one fact, read where the row begins.
  // A later bar that disagrees is a wrong NUMBER, and grading it DIVERGE is the grader's job: C45's control moves one
  // value by one bar and must read DIVERGE, never a refuted claim (`vendorHarness.c45BarIndex.test.js`).
  for (let k = 0; k < row.values.length; k += 1) {
    const i = position.get(row.times[k])
    if (i === undefined) continue
    // ⭐ 0 is TradingView's own start of counting, never evidence against the listing: a `calc_bars_count` script
    // counts bar_index from the first bar it calculates (vw-cs1-calc-bars-rddt-1d: its 100 rows read 0, 1, 2 … on
    // the chart's last 100 bars of a capture that does start at the listing). Only a NON-ZERO count that is not
    // the bar's position says the history began elsewhere (vw-int-cast: 8172 on its bar 0).
    if (row.values[k] === i || row.values[k] === 0) return null
    return `history.startsAtBar0 is REFUTED by the capture's own bar_index control row, which reads `
      + `${JSON.stringify(row.values[k])} on its bar ${i} (it must read ${i}): its history does not start at TradingView's bar 0`
  }
  return null
}

/** ⭐⭐ (2026-12-24) THE CLAIM'S OWN SENTENCE, HELD TO THE CHART. `why` reads "NYSE:RDDT listed 2024-03-21; the first loaded bar is that day": it is
 *  refuted where the chart is another symbol, or where its first bar stands past the listing day (a day's chart: past the next session; a week's or
 *  a month's: past that week or month). ⚰️ Ten captures of December 22 to 24 carried that sentence pasted onto charts that open in 2021, 2025 and
 *  2026 (`hist-check-61-spy-1d`, `hist-check-304-rddt-15`), with no bar_index row to refute it. A sentence that names no day keeps its claim,
 *  and so does a capture whose own row counts from 0 (`vw-nvi-pvi-spy-1d-full` carries RDDT's sentence, and does start at SPY's listing). */
const DAYS_PAST = Object.freeze({ '1W': 8, '1M': 32 })
function contradictedByItsWords(capture) {
  if (barIndexControlRow(capture)) return null
  const m = /^\s*(?:([A-Z0-9_.!]+:[A-Z0-9_.!]+)\s+)?listed (\d{4}-\d{2}-\d{2})\b/.exec(String((capture.history || {}).why || ''))
  if (!m) return null
  const chart = capture.symbol && typeof capture.symbol === 'object' ? capture.symbol.full_name || capture.symbol.pro_name : null
  if (m[1] && chart && m[1] !== chart) return `history.startsAtBar0 is REFUTED by its own words, which are about ${m[1]}: the chart is ${chart}`
  const first = capture.bars && Array.isArray(capture.bars.rows) && capture.bars.rows.length ? capture.bars.rows[0][0] : null
  const listed = Date.parse(`${m[2]}T00:00:00Z`) / 1000
  if (!Number.isFinite(first) || !Number.isFinite(listed) || first - listed <= 86400 * (DAYS_PAST[capture.timeframe] || 5)) return null
  return `history.startsAtBar0 is REFUTED by its own words, "listed ${m[2]}": its first bar is ${new Date(first * 1000).toISOString().slice(0, 10)}`
}

/** ⭐ The claim as every grader must read it: asserted, or proved for this very first bar by another capture of the same
 *  chart (`listing_witness.mjs`); and in either case not contradicted by the capture's own numbers. */
export function startsAtBar0Holds(capture) {
  const asserted = !!(capture && capture.history && capture.history.startsAtBar0 === true)
  return ((asserted && !contradictedByItsWords(capture)) || !!listingWitnessOf(capture)) && !contradictedByItsRow(capture)
}
