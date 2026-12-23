// How many decimals a price needs before it can be read at all.
//
// (2026-12-07) Measured on the pair chart: PEPEUSD trades at 0.0000036 and every number on its chart read "0.00"
// (the price scale, the O/H/L/C legend, the moving averages), because a chart's default is cents. A stock never
// needed more; a coin worth a fraction of a cent does. One rule, shared by the chart's scale and every place a
// pair's price is written, so the header, the legend and the axis always agree:
//
//     10 and up      2 decimals      47,180.78
//     1 to 10        4 decimals      2.1436
//     under 1        four significant digits      0.04812 · 0.000003612
//
// Pure, no imports: `StockChart` and `lib/cryptoPairs` both read it.

/** The most decimals this rule ever asks for (a price under a trillionth reads as its last 12 places). */
export const MAX_PRICE_DECIMALS = 12

/** Decimals for `price` (2 for a missing or non-positive price: the plain default). */
export function priceDecimalsFor(price) {
  const p = Math.abs(Number(price))
  if (!Number.isFinite(p) || p <= 0) return 2
  if (p >= 10) return 2
  if (p >= 1) return 4
  return Math.min(MAX_PRICE_DECIMALS, 3 - Math.floor(Math.log10(p)))
}

/** Did a chart legend's day go UP (or nowhere)? `change` and `changePct` are the readout's own printed strings.
 *  (2026-12-22) The sign was read from `change` alone, so a coin that fell 3.38% by 0.0000001 printed "-0.00", which is
 *  not below zero, and read "+3.37%" in green. When the change prints as zero the percent decides; when both do, the
 *  bar is flat and reads as it always has. */
export function readoutIsUp(readout) {
  const change = parseFloat(readout?.change)
  if (change > 0) return true
  if (change < 0) return false
  const pct = parseFloat(readout?.changePct)
  return !(pct < 0)
}

/** The same answer, held steady while a price hovers on a step of the rule: `was` stays while a price 5% higher or
 *  lower would still ask for it, so a coin sitting at 10.00 or 0.1000 does not flip its scale on every tick. */
export function steadyPriceDecimals(price, was) {
  const d = priceDecimalsFor(price)
  if (was == null || d === was) return d
  const p = Math.abs(Number(price))
  if (!Number.isFinite(p) || p <= 0) return was
  return (priceDecimalsFor(p * 1.05) === was || priceDecimalsFor(p / 1.05) === was) ? was : d
}
