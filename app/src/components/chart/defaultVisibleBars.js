// app/src/components/chart/defaultVisibleBars.js — how many bars a chart's default view shows, per timeframe.
//
// One owner: StockChart frames its first view with it (computeDefaultLogicalRange), and the early-paint rule
// (data/barStore/earlyPaint.js) asks a saved copy to cover at least that many rows before it may be a first frame.
// (Daily on the workspace is overridden to ~126 ≈ 6 months via StockChart's `dailyDefaultBars`.)
export const DEFAULT_VISIBLE_BARS = Object.freeze({
  '1': 390,   // ~1 trading day of 1min bars
  '5': 78,    // ~1 trading day of 5min bars
  '15': 78,   // ~3 trading days of 15min bars
  '30': 65,   // ~5 trading days of 30min bars
  '60': 65,   // ~10 trading days of 1hr bars
  'D': 65,    // ~3 months of daily bars
  'W': 52,    // ~1 year of weekly bars
  'M': 36,    // ~3 years of monthly bars
})
