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
 * ⭐⭐ (2026-12-10, the ticker sweep: 'Origin' pressed on an intraday chart did nothing for 6 s, FTS 60m, POWI 15m, KR, NWSA,
 * FISV, AOMN) IS AN INTRADAY CHART'S HISTORY ALL HERE, so that Origin frames its first bar now? On the bar store a press
 * asks no depth of an intraday chart (useBarSnapshotBars raises D/W/M's only): its older rows come from the lake's load
 * alone. It was read off the legacy source's fetch, which the store never runs: the press waited for rows nobody had
 * asked for, to its 6 s stall timer. The legacy source keeps its own rule.
 * ⛔ (review of #4567) On the store, never by its rows alone: the lake's load is bounded (1m, 5m), so a chart whose load is
 * done still has older bars, and framing its first loaded bar in the centre left a blank half those bars then filled in. Only
 * the PROOF that nothing is older (`historyComplete`, rangePressPlan) frames at once; else the press asks for the rows the
 * view will show and frames when they are in (StockChart startIntradayOrigin).
 */
export function intradayDeepLoaded({ store = false, barCount = 0, fullTarget = 0, validating = false, rows = 0 } = {}) {
  if (!(rows > 1)) return false
  return !store && barCount === fullTarget && !validating
}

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

/**
 * ⭐ (2026-12-19, the sweep's Origin rows 12-10..12-18: 13 weekly and 2 daily presses moved nothing in 5 s, the view already
 * holding every bar) IS THE STORE'S HISTORY WHOLE, by any of its own proofs? `complete`: barStore historyComplete (a sealed
 * deep join, or a lake load that took every older piece). `wholeSeries`: holdsWholeSeries (the server's stated series start,
 * `wholeFrom`, reached by the rows held). `deviceWhole`: persist.deviceWhole (the device copy IS the whole served series: the
 * network skips the deep join for it, so `complete` never comes). Each is read against the entry as it is now; any one is
 * proof. None (unknown) is not.
 */
export const wholeProof = ({ complete = false, wholeSeries = false, deviceWhole = false } = {}) =>
  complete === true || wholeSeries === true || deviceWhole === true

/** (2026-12-10) The older windows one Origin press on an intraday chart asks for (a lake window is 6,000 rows, a view's left
 *  half and its lookback seldom over 4,000). */
export const ORIGIN_OLDER_READS = 3

/** May a pending press's stall timer apply it? Only while that very press is still the pending one. */
export const stallStillOurs = (pendingNow, nav) => !!nav && pendingNow === nav
