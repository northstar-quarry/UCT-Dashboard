// app/src/components/chart/builder/memberPane/declaredFormat.js
//
// A Pine script that says its number is a percent (`indicator(..., format = format.percent)`, or one plot's own
// `plot(..., format = format.percent)`) reads as one here: `12.40%` on the legend, the scale and the crosshair.
// `pine.js` reads what the script wrote (`presentation.format`); this stamps the built plots with the two fields the
// chart already reads for a member's own "Number format: percent" (`valueFormat`, `legend.percent`), so a member's later
// choice in the settings still wins (`presentation.plotValueFormatOverride`).

/** Is this translated output's number a percent: its own `format =` when it names one, else the declaration's.
 *  A `plot` only: a marker, a candle or an alert condition has no number to format. */
export function readsAsPercent(o, t) {
  if (!o || o.kind !== 'plot') return false
  const own = o.presentation && o.presentation.format
  if (own !== undefined) return own === 'percent'
  return !!(t && t.presentation && t.presentation.format === 'percent')
}

/** `plots` with each one named in `keys` read as a percent; the same array when there is none. */
export function withPercentRead(plots, keys) {
  if (!Array.isArray(plots) || !keys || !keys.size) return plots
  return plots.map((pl) => (pl && keys.has(pl.key) && pl.style !== 'hlines' ? {
    ...pl, valueFormat: 'percent',
    // (a plot with no legend block has no chip, and is not given one here)
    ...(pl.legend && typeof pl.legend === 'object' ? { legend: { ...pl.legend, percent: true } } : {}),
  } : pl))
}
