// app/src/components/chart/engine/wholeNumberFormat.js
//
// (2026-12-30: a health score of 18.5 read 19 beside its name and in its table, and 18 on the price scale) A SCALE THAT SHOWS
// WHOLE NUMBERS ROUNDS TO THE NEAREST ONE. lightweight-charts' own `type: 'price'` at precision 0 takes the floor of the value
// (`_formatAsDecimal`: `Math.floor`, then a round of what is already whole), so 18.9 was written 18, and 136.67 on a price
// axis set to no decimals was written 136. Every other precision rounds there. One frozen object, so a re-bind reads no change.
// `precision` is for our own readers: the library reads a custom format's `formatter` and `minMove` only.

/** `18.5` -> `19`, `-0.4` -> `0`, with the library's own minus sign; '' for no number. */
export function wholeText(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ''
  const s = Math.abs(v).toFixed(0)
  return v < 0 && s !== '0' ? `\u2212${s}` : s
}

export const WHOLE_NUMBER_FORMAT = Object.freeze({ type: 'custom', precision: 0, minMove: 1, formatter: wholeText })
