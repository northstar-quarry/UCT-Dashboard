// ⭐⭐ (2026-11-29, the speed rig's range pass, run 46215464324) A RANGE BUTTON LANDS ON THE SPAN ASKED, OR HOLDS HONESTLY
// WHILE ITS HISTORY LOADS; A NEWER PRESS ALWAYS WINS. Measured on a young listing (910 daily bars, all it has):
//   5Y   asked for "deeper history" that did not exist. A standalone daily chart already holds its full history, so
//        no new fetch ran, nothing grew, and the pending press waited for its 6 s stall timer behind the history pill.
//   Origin  pressed while 5Y was pending, was IGNORED ("already loading").
//   1Y   framed at once; then 5Y's stall timer fired 974 ms later and laid a five-year frame over it: the member's
//        last press was undone by an older one, on the wrong span.
// The decisions below are StockChart's applyRange / startNavLoad, pure:
//   1. history the store has PROVED whole (barStore historyComplete: a sealed deep join, or a lake load that took every
//      older piece) is never "loaded again": the range frames now, its left edge honestly blank before the listing;
//   2. a newer press SUPERSEDES a pending one (it is dropped, never applied later); only a repeat of the SAME pending
//      press is ignored;
//   3. a pending press's stall timer applies only while that press is still the pending one.

/**
 * What a range press does: 'repeat' (the same press is already pending: nothing), 'frame' (frame it now), 'load' (fetch
 * the history first and frame it when it lands). `supersede`: a different press is pending and must be dropped first.
 * val: a month count, 'ytd' or 'origin'. pending: the pending nav ({kind, target}) or null.
 */
export function rangePressPlan({ val, pending = null, historyComplete = false, deepLoaded = false, cutoffMs = null, firstMs = null,
  fetchDepth = 0, fullTarget = 0, intraday = false } = {}) {
  const same = !!pending && (val === 'origin' ? pending.kind === 'origin' : pending.kind === 'range' && pending.target === val)
  if (same) return { action: 'repeat', supersede: false }
  const supersede = !!pending
  if (val === 'origin') return { action: historyComplete || deepLoaded ? 'frame' : 'load', supersede }
  const reachesPast = Number.isFinite(cutoffMs) && Number.isFinite(firstMs) && cutoffMs < firstMs
  const needsLoad = !intraday && reachesPast && !historyComplete && fetchDepth !== fullTarget
  return { action: needsLoad ? 'load' : 'frame', supersede }
}

/**
 * (review of #3168) Is the history proved whole AS THIS CHART DRAWS IT? The store's proof covers the store's rows; a
 * chart that drew fewer (a legacy non-store path, a custom timeframe, a capped slice) would frame a blank left edge over
 * rows that exist. Whole only when the chart's first row IS the store's first row; otherwise not proved (master's path).
 */
export function wholeAsDrawn({ storeComplete = false, storeFirstMs = null, chartFirstMs = null } = {}) {
  return !!storeComplete && Number.isFinite(storeFirstMs) && Number.isFinite(chartFirstMs) && storeFirstMs === chartFirstMs
}

/** May a pending press's stall timer apply it? Only while that very press is still the pending one. */
export const stallStillOurs = (pendingNow, nav) => !!nav && pendingNow === nav
