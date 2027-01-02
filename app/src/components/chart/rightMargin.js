// ⭐ THE RIGHT-MARGIN POLICY — ONE OWNER (2026-11-11, chart-data consolidation P2).
//
// Where the newest candle sits when a chart is pinned to the present: at LAST_CANDLE_POS
// of the plot width, with a PIXEL minimum gap (so a narrow workspace widget's newest
// candle clears the price-scale tags) capped at MAX_RIGHT_GAP_FRAC (so a thin widget
// does not spend a sixth of its width on blank space).
//
// Consumers: data/barStore/framing.js (imports this today) and StockChart's default
// zoom + W-R's `pinNewestRange` (charts/symbol-switch-pinned), which still carry their
// own copies of these values — `rightMargin.parity.test.js` pins the copies equal until
// StockChart imports from here (W-R / P3-S3). Do not add a third copy.

export const LAST_CANDLE_POS = 0.95
export const MIN_RIGHT_GAP_PX = 34
export const MAX_RIGHT_GAP_FRAC = 0.16

const finite = (x) => typeof x === 'number' && Number.isFinite(x)

/** The newest candle's x as a fraction of the plot width. */
export function lastCandlePos(plotWidthPx) {
  if (!finite(plotWidthPx) || plotWidthPx <= 0) return LAST_CANDLE_POS
  const gap = Math.min(MAX_RIGHT_GAP_FRAC, Math.max(1 - LAST_CANDLE_POS, MIN_RIGHT_GAP_PX / plotWidthPx))
  return 1 - gap
}

/** Empty logical slots right of the newest bar for a visible width W. */
export function rightMarginBars(width, plotWidthPx) {
  return width * (1 - lastCandlePos(plotWidthPx))
}

/** The one "newest candle pinned right" logical range (W-R's signature): the newest REAL
 *  bar at logical `lastIdx`, `width` bars visible, `reserve` seeded future slots (D/W/M
 *  developing-period slot; 0 intraday) kept between it and the margin. */
//
// ⭐ `memberGapBars` (owner 12-01, TC2000 parity): the member's OWN right gap in bars (Chart Settings → Right margin,
// or the drag handle on the time axis). When set it REPLACES the width-fraction policy on every reframe, so a
// symbol / timeframe switch lands the newest candle exactly that many bars from the price axis instead of snapping
// back to LAST_CANDLE_POS. null/undefined = the policy above, byte-identical to before.
export function pinNewestRange(lastIdx, width, plotWidthPx, reserve = 0, memberGapBars = null) {
  const gap = (typeof memberGapBars === 'number' && memberGapBars >= 0) ? memberGapBars : rightMarginBars(width, plotWidthPx)
  const to = lastIdx + (reserve > 0 ? reserve : 0) + gap
  return { from: to - width, to }
}

/** ⭐ (2027-01-02) A view lock that stands IN THE PAST: its newest candle is off the right edge (by more than half a bar). Where every next chart
 *  opens at the present (`keepPresentOnSymbolChange`) such a lock frames none of them, the pin above does, and the member's zoom width stays.
 *  Before, the switch put the default zoom there at every next ticker, and no prepared chart could be shown (`view-locked-past`). */
export function lockInPast(lock) {
  return !!lock && finite(lock.anchorFrac) && lock.width > 0 && (lock.anchorFrac - 1) * lock.width > 0.5
}
