// Its own file, imported by the chart alone: `lib/priceDecimals` is on the Notebook's first open, which has no bytes to spare.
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
