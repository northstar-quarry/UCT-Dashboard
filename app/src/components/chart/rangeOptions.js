// The chart's range bar: label → what applyRange (StockChart) takes. Value = months back from the newest bar; 'ytd' =
// since Jan 1 of the newest bar's year; 'origin' = the first bar. One list, read by the bar and by UCT Agent's
// chartSetup.setRange, so a new button reaches the Agent the day it ships.
export const RANGE_OPTS = [
  ['3M', 3], ['6M', 6], ['YTD', 'ytd'], ['1Y', 12], ['5Y', 60], ['Origin', 'origin'],
]
/** A mouse resting this long on a range button names its range: the chart widens its render window to it before the
 *  press (StockChart prepareRange). A pass over the bar names nothing. Same rest as a timeframe button (ChartTfBar). */
export const RANGE_REST_MS = 80

/** The bars a range button frames, counted back from the newest bar (applyRange's own arithmetic: the lookback's span
 *  over the series' bar density): `{ from, span }` in full-history indices, `from` never left of the first bar. null
 *  for 'origin' and for rows that cannot be measured. `firstMs` / `lastMs`: the first and newest bar's time. */
export function rangeWindow(firstMs, lastMs, lastIdx, val) {
  if (val === 'origin' || !(lastIdx >= 1) || !Number.isFinite(firstMs) || !Number.isFinite(lastMs) || lastMs <= firstMs) return null
  const d = new Date(lastMs)
  const cutoffMs = val === 'ytd' ? Date.UTC(d.getUTCFullYear(), 0, 1)
    : Number.isFinite(val) ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - val, d.getUTCDate()) : NaN
  if (!Number.isFinite(cutoffMs)) return null
  const span = (lastMs - cutoffMs) / ((lastMs - firstMs) / lastIdx)
  if (!(span >= 1)) return null
  return { from: Math.max(0, lastIdx - span), span }
}
