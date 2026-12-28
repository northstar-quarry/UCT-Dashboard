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
// (the view's own bars, without the averages' lookback: paintLog rowsLeftOfDate)
const _grossed = (rows, extended) => !extended && rows - (COVER_ROWS - 200) > WINDOW_PAGE_DRAWN
export function windowReadRows(rows, extended = false) {
  if (!(Number.isFinite(rows) && rows > 0)) return 0
  return _steps(_grossed(rows, extended) ? rows / RTH_VISIBLE_FRACTION : rows)
}

/**
 * ⚡ (2026-12-26, the cloud A/A rig's date jumps: R4, "lake read + its main-thread merge", 739 late) THE ROWS OF A WIDE
 * READ THE VIEW DRAWS. windowReadRows grosses a wide regular-hours view up by RTH_VISIBLE_FRACTION, the share of a BUSY
 * name's whole day that is regular hours. A thin name's day is mostly regular hours, and so is a 60m regular-session grid
 * (every row of it): the same read held far more drawn rows than the view draws (the rig, median rows a regular-hours
 * chart held for a 7,119-bar view: 1m 18,061 of 19,000, 5m 13,188, 60m 6,000 of 6,000 for 1,849 across), and the page
 * merged and drew every one of them before the paint. This is the drawn rows such a read holds for the BUSY name the
 * gross-up was sized on: at least `rows` (the view's own bars and the averages' lookback, paintLog rowsLeftOfDate), and
 * exactly what a busy name's answer already gives the view today. The read keeps its newest rows holding this many drawn
 * rows and no more (network `_trimWindow`); the URL, the pieces and the origin's ask are unchanged.
 * 0 where windowReadRows does not gross up (a narrow view, an extended-hours view: every row counted is drawn): nothing
 * is trimmed there.
 */
export function windowDrawnRows(rows, extended = false) {
  if (!(Number.isFinite(rows) && rows > 0) || !_grossed(rows, extended)) return 0
  return Math.max(Math.ceil(rows), Math.ceil(windowReadRows(rows, false) * RTH_VISIBLE_FRACTION))
}
