// app/src/components/chart/engine/markerValueText.js
//
// ─── THE NUMBER A MARKER WRITES IS READ IN ITS OUTPUT'S OWN UNIT ─────────────────────────────────────────────
//
// A marker may write another output's value beside it (`plots[].marker.textFrom`: a trade's result on its exit).
// That value was written as a bare compact number whatever the output is, so an output the chart already knows
// is a PERCENT (its legend and axis read "0.48%": `plots[].valueFormat === 'percent'`, declared by the script or
// read off its label, `scriptDrawings.withPercentOf`) printed "0.48", "0.1" and "0" on the markers: no unit, and
// uneven decimals.
//
// The rule, with nothing guessed:
//   · the source output is a percent  ->  the marker's text is a percent, at the output's own decimals (else two);
//   · and it is SIGNED ("+0.48%") only when the output's name says it is a result or a change, the house format of
//     a trade's result (`prelude.js` `signedPct`). A level read in percent ("Range %") is never given a plus;
//   · a value that rounds to zero is "0.00%": no minus, no plus.
// ⛔ Any other output keeps the compact number it always had (`markerPrimitive.compactValue`).

import { formatPercent } from '../../../lib/presentation/presentationPrimitives'

/** A name that says its number is a result or a change: gained or lost against a start. */
const SIGNED_NAME = /\b(results?|returns?|gains?|loss(?:es)?|profits?|p&l|pnl|p\/l|changes?|chg)\b/i

/**
 * How a marker's value text is written, from the output it reads: `{percent: true, signed, decimals}`, or null for
 * the compact number.
 * @param {object} def     the definition the marker belongs to
 * @param {object} marker  the marker plot's `marker` block
 */
export function markerTextFormatOf(def, marker) {
  const key = marker && typeof marker.textFrom === 'string' ? marker.textFrom : null
  if (!key || !def || !Array.isArray(def.plots)) return null
  const src = def.plots.find((p) => p && p.key === key)
  if (!src || src.valueFormat !== 'percent') return null
  const decimals = src.legend && Number.isInteger(src.legend.decimals) ? src.legend.decimals : 2
  return { percent: true, signed: typeof src.label === 'string' && SIGNED_NAME.test(src.label), decimals }
}

/** One value in that format. A value that rounds to zero carries no sign at all. */
export function markerPercentText(v, format) {
  if (!Number.isFinite(v)) return ''
  const decimals = format && Number.isInteger(format.decimals) ? format.decimals : 2
  const body = formatPercent(v, { decimals, absent: '' })
  return format && format.signed === true && v > 0 && Number(v.toFixed(decimals)) !== 0 ? `+${body}` : body
}
