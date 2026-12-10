// app/src/data/barStore/coverRows.js — how many rows a held intraday copy needs to draw the view whole.
//
// ⭐ (2026-11-20, the owner's cold path; moved here 2026-11-26 so the typed warm reads the same number) A view needs its
// visible bars (~200 at the default zoom) plus the longest lookback the averages use (200 bars) to draw exactly what the
// whole history would draw there; COVER_ROWS is that with a margin, and the chart's render window (newest >= 600 rows)
// holds no more. ONE authority, two readers: the switch paints a held key with this many rows at once and lets the depth
// join behind the view (hooks/useSymbolHandoff `covers`), and the typed warm asks the server before Enter for a local copy
// with fewer (data/barStore/prefetch `_warmTypedIntraday`), so Enter finds a copy that covers. A leaf: imports nothing.
export const COVER_ROWS = 600

/**
 * ⭐ (2026-12-10) THE ROWS A CHART AT A PAST DATE ASKS FOR: what its view draws, rounded UP to the next 1,000. A view's width
 * is each member's own zoom, so the exact count made every member's URL a different one and the edge's copy was hardly ever
 * shared. One rule, three readers asking one URL: the chart's own read (useBarSnapshotBars), the switch's prepare
 * (prefetch) and the date box's read-ahead (ChartWidget). 0 for no rows named.
 */
export const WINDOW_ROWS_STEP = 1000
export function windowReadRows(rows) {
  return Number.isFinite(rows) && rows > 0 ? Math.ceil(rows / WINDOW_ROWS_STEP) * WINDOW_ROWS_STEP : 0
}
