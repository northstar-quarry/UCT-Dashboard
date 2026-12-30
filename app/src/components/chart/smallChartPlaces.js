// app/src/components/chart/smallChartPlaces.js
//
// (2026-12-30) WHERE A CHART'S OWN WINDOWS GO WHEN THE CHART IS TOO SMALL TO HOLD THEM.
// The indicator editor and the alert form were placed for a chart that fills the page. On one cell of a Multi Chart grid
// the editor ran off the bottom of the screen (its Save with it) and the alert form was cut by the cell's edge.
// A chart with room keeps exactly the place it had; these answer only for one without. No React, no DOM: boxes in, boxes out.

export const INSET = 8
export const EDITOR_W = 360
/** Below this the editor's code and its footer do not both show. */
export const EDITOR_MIN_H = 560
export const FORM_W = 320
export const FORM_MIN_H = 440
/** The form hangs this far under the top of its bell (IndicatorAlertPopover.module.css). */
const FORM_DROP = 40
/** Phones and tablets lay both windows out in CSS. */
const NARROW = 1024

const known = (r) => !!r && Number.isFinite(r.width) && r.width > 0 && r.height > 0
const within = (v, lo, hi) => Math.max(lo, Math.min(v, hi))

/**
 * The floating editor's box. Over the chart's left edge, as tall as the chart, when the chart can hold it. A shorter
 * chart gets it BESIDE the chart (right, then left) at the screen's full height, so the preview it draws stays in view and the
 * code has room; with no side to stand on it is over the chart. Always whole on screen.
 */
export function editorBox(chart, vw, vh) {
  const room = vh - 2 * INSET
  if (!chart) return { top: INSET, left: INSET, height: room }
  const top = Math.max(INSET, chart.top + INSET)
  const span = Math.min(vh - INSET, chart.bottom - INSET) - top
  const over = within(chart.left + INSET, INSET, Math.max(INSET, vw - EDITOR_W - INSET))
  if (span >= EDITOR_MIN_H) return { top, left: over, height: span }
  const right = chart.right + INSET
  const before = chart.left - INSET - EDITOR_W
  const beside = !known(chart) ? null : right + EDITOR_W + INSET <= vw ? right : before >= INSET ? before : null
  if (beside != null) return { top: INSET, left: beside, height: room }
  const height = Math.min(room, EDITOR_MIN_H)
  return { top: within(top, INSET, vh - INSET - height), left: over, height }
}

/**
 * The alert form's box on the screen, or null when its chart holds it where it is.
 * @param {{bell: object, chart: object}} at  their boxes on screen
 */
export function alertFormBox({ bell, chart }, vw, vh) {
  if (!known(bell) || !known(chart) || vw <= NARROW) return null
  const top = bell.top + FORM_DROP
  const left = bell.right - INSET - FORM_W
  if (chart.bottom - top >= FORM_MIN_H && left >= chart.left) return null
  const placed = within(top, INSET, Math.max(INSET, vh - INSET - FORM_MIN_H))
  return { top: placed, left: within(left, INSET, Math.max(INSET, vw - INSET - FORM_W)), maxHeight: vh - INSET - placed }
}
