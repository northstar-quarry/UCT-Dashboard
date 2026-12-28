// app/src/components/chart/studyHold.js — the studies a dated chart draws while its rows are short of them (2026-12-26).
//
// ⛔⛔ (review of #6571 R2-1) A STUDY IS NEVER DRAWN ON ROWS SHORT OF ITS LOOKBACK. A dated window lands the rows its view
// and its studies read (network `_trimWindow`); a study added afterwards that reads further (an AVWAP anchored at the
// year, a Pine script) would draw a wrong line on those rows and jump when the deeper rows land. While the hook says the
// rows are short of the chart's studies (useBarSnapshotBars `_studyHold`), the chart draws the studies it drew before
// (`prev`, the last frame's); a chart that first draws under a hold draws none (its candles only) until the rows land.
// The legend and settings read the live settings: only the drawing waits.
const _noStudies = (view) => ({ view: { ...(view || {}), indicatorInstances: [], indicators: {} }, overlays: [] })

/** What to draw this frame: `{ view, overlays }` (the read view `csView`, the overlay list) live, or the held ones. */
export function heldStudies(prev, hold, view, overlays) {
  if (!hold) return { view, overlays }
  return prev || _noStudies(view)
}
