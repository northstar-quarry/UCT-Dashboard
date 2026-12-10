// app/src/data/barStore/coverRows.js — how many rows a held intraday copy needs to draw the view whole.
//
// ⭐ (2026-11-20, the owner's cold path; moved here 2026-11-26 so the typed warm reads the same number) A view needs its
// visible bars (~200 at the default zoom) plus the longest lookback the averages use (200 bars) to draw exactly what the
// whole history would draw there; COVER_ROWS is that with a margin, and the chart's render window (newest >= 600 rows)
// holds no more. ONE authority, two readers: the switch paints a held key with this many rows at once and lets the depth
// join behind the view (hooks/useSymbolHandoff `covers`), and the typed warm asks the server before Enter for a local copy
// with fewer (data/barStore/prefetch `_warmTypedIntraday`), so Enter finds a copy that covers. Imports one number, from a module that imports nothing.
import { RTH_VISIBLE_FRACTION } from '../../utils/barsBackfill'

export const COVER_ROWS = 600

/**
 * ⭐ (2026-12-10) THE ROWS A CHART AT A PAST DATE ASKS FOR: what its view draws, rounded UP to the next 1,000. A view's width
 * is each member's own zoom, so the exact count made every member's URL a different one and the edge's copy was hardly ever
 * shared. One rule, three readers asking one URL: the chart's own read (useBarSnapshotBars), the switch's prepare
 * (prefetch) and the date box's read-ahead (ChartWidget). 0 for no rows named.
 *
 * ⛔ (2026-12-10, a popular-names sweep: zoomed-out dated charts drew 2,848 bars of 6,443, 2,874 of 6,446, 3,396 of 7,019,
 * the rest of the view blank for good) `rows` ARE ROWS ON THE SCREEN; A READ COUNTS ROWS OF THE WHOLE DAY. A window answers
 * its newest bars of 04:00-20:00, the lake's as the server's, and a regular-hours chart draws 390 minutes in 960 of them,
 * so it asks that many more. ONLY for a view wider than the first page draws (WINDOW_PAGE_DRAWN): an ordinary jump reads
 * what it always has. `extended`: the chart draws every row.
 */
export const WINDOW_ROWS_STEP = 1000
/** The bars a regular-hours chart draws of the first page (1,152 rows of the whole day). */
export const WINDOW_PAGE_DRAWN = Math.floor(1152 * RTH_VISIBLE_FRACTION)
const _steps = (rows) => Math.ceil(rows / WINDOW_ROWS_STEP) * WINDOW_ROWS_STEP
export function windowReadRows(rows, extended = false) {
  if (!(Number.isFinite(rows) && rows > 0)) return 0
  const onScreen = rows - (COVER_ROWS - 200)   // (the view's own bars, without the averages' lookback: paintLog rowsLeftOfDate)
  return _steps(extended || onScreen <= WINDOW_PAGE_DRAWN ? rows : rows / RTH_VISIBLE_FRACTION)
}
