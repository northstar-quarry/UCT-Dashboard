// The chart's range bar: label → what applyRange (StockChart) takes. Value = months back from the newest bar; 'ytd' =
// since the first trading day of its year (./rangeSpan counts the bars); 'origin' = the first bar. One list, read by the bar and by UCT Agent's
// chartSetup.setRange, so a new button reaches the Agent the day it ships.
export const RANGE_OPTS = [
  ['3M', 3], ['6M', 6], ['YTD', 'ytd'], ['1Y', 12], ['5Y', 60], ['Origin', 'origin'],
]
/** A mouse resting this long on a range button names its range: the chart widens its render window to it before the
 *  press (StockChart prepareRange). A pass over the bar names nothing. Same rest as a timeframe button (ChartTfBar). */
export const RANGE_REST_MS = 80
