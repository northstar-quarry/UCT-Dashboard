// ONE PRICE-AXIS WIDTH FOR EVERY CHART (2026-12-02, the speed rig's press trace: ~47 ms per press at 4x CPU was the
// library's follow-up frames after the price axis re-measured and changed width).
//
// lightweight-charts sizes the shared right-axis column (every pane of a chart: price, volume, oscillators) to
// max(rightPriceScale.minimumWidth, the widest label it measured). A column narrower than the labels it holds follows
// them: a $1,234 symbol after a $95 one, a wider last-value tag, a new pane, and the whole plot re-lays out in a
// follow-up frame. A column pinned at least as wide as the widest realistic label never moves, and the library still
// widens it past the pin for a label that does not fit (it never clips its own labels).
//
// The width rule is the library's (`PriceAxisWidget.optimalWidth`, lightweight-charts 5.2): border 1 + tick 5 + two
// paddings of fontSize/12*5 + label offset 5 + the widest label's text, rounded up to an even number. At the 11 px
// axis face ('Instrument Sans Tab', public/fonts/instrument-sans-v4-latin-tab.woff2: digits 0.600 em, '.' and ','
// 0.255 em, '-' 0.506 em, '%' 0.600 em, 'K' 0.692 em, 'M' 0.906 em, 'B' 0.636 em) the widest realistic labels,
// `WIDEST_AXIS_LABELS`, measure at most 51.8 px of text: a 72 px column. 76 (the default chart's floor since the
// live-tick jitter fix: see StockChart's rightPriceScale) holds every one of them with room, so it is THE pin; a larger
// scale text scales it (the overhead grows slower than the text, so a fit at 11 px is a fit at every larger size).
// The /charts widgets used a 60 px floor: a 4-digit price (62 px) already out-grew it, so it re-measured per symbol.

/** The pinned right-axis width at 11 px scale text. */
export const AXIS_PIN_AT_11 = 76

/** The widest labels a chart's axis column holds in practice: a 5-digit price, with a thousands separator, a
 *  percentage scale's negative value, the volume pane's abbreviations. */
export const WIDEST_AXIS_LABELS = Object.freeze(['12345.67', '12,345.67', '-123.45%', '-12.34%', '123.45M', '999.99K', '1.23B'])

/** The axis column width for a chart's scale text size (`cs.textSize`, px). */
export function axisPinWidth(textSize = 11) {
  const fs = Number.isFinite(textSize) && textSize > 0 ? textSize : 11
  return Math.ceil(AXIS_PIN_AT_11 * Math.max(1, fs / 11))
}

/** The library's own column width for a label `textWidth` px wide at `fontSize` (PriceAxisWidget.optimalWidth). */
export function libraryAxisWidthFor(textWidth, fontSize) {
  const pad = (fontSize / 12) * 5
  const w = Math.ceil(1 + 5 + pad + pad + 5 + textWidth)
  return w % 2 ? w + 1 : w
}
