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

import { lastCandlePos } from './rightMargin'
import { MIN_BAR_SPACING } from './zoomOutLimit'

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
 * ⛔ (2026-12-27, the cloud A/B's design-6 rows: DG 60m, Origin framed in the click on the 19,639 rows the chart had drawn while
 * the store held 48,212, every one of which the chart then drew: a 2019 bar centred with a blank left half, the 28,573 older
 * rows drawn into it at +825 ms, the view left off the origin) DO THE ROWS DRAWN REACH THE STORE'S FIRST ROW AS THIS VIEW
 * DRAWS IT (StockChart startIntradayOrigin)? `firstMs`: that row (chartDerived.viewRowsOf: ⛔ never the raw first row, which on
 * a regular-hours view of a key holding pre-market rows is one the view never draws: review of #6613, a 6 s wait). Its first
 * drawn row at or before it. No such row (the view draws none of the store's): nothing to wait for. Rows drawn unmeasurable: no.
 */
export function originDrawn({ drawnFirstMs = NaN, firstMs = NaN } = {}) {
  if (!Number.isFinite(firstMs)) return true
  if (!Number.isFinite(drawnFirstMs)) return false
  return drawnFirstMs <= firstMs
}

/**
 * ⭐ (2026-12-19, the sweep's Origin rows 12-10..12-18: 13 weekly and 2 daily presses moved nothing in 5 s, the view already
 * holding every bar) IS THE STORE'S HISTORY WHOLE, by any of its own proofs? `complete`: barStore historyComplete (a sealed
 * deep join, or a lake load that took every older piece). `wholeSeries`: holdsWholeSeries (the server's stated series start,
 * `wholeFrom`, reached by the rows held). `deviceWhole`: persist.deviceWhole (the device copy IS the whole served series: the
 * network skips the deep join for it, so `complete` never comes). Each is read against the entry as it is now; any one is
 * proof. None (unknown) is not.
 * `settled` (2026-12-31, D/W/M: 6M on TSEE monthly, 4 bars, and Origin on VPFF monthly, 6 bars, waited 6 s): network
 * historySettled, the server's own word that the series starts at the first row held. ⛔ Never a row count.
 */
export const wholeProof = ({ complete = false, wholeSeries = false, deviceWhole = false, settled = false } = {}) =>
  complete === true || wholeSeries === true || deviceWhole === true || settled === true

/**
 * (2026-12-31, review of #7029: Origin on an old name framed the first of its 600 newest days and stayed there) MAY A WAITING PRESS BE
 * FRAMED ON THE ROWS DRAWN WITH NO PROOF THAT THEY ARE ALL THERE IS? As ever: they grew since the press (`grew`), or a read was seen in
 * flight and ended with no more (`sawRead`). ⛔ But while the store says older rows are still to come (`coming`: network historyComing), a
 * read that ended was not the history's: only rows that grew serve then, and never Origin (`origin`), whose first bar is not in yet.
 */
export const landsUnproven = ({ grew = false, sawRead = false, coming = false, origin = false } = {}) =>
  (coming === true ? grew && !origin : grew || sawRead)

/** (2026-12-10) The older windows one Origin press on an intraday chart asks for (a lake window is 6,000 rows, a view's left
 *  half and its lookback seldom over 4,000). */
export const ORIGIN_OLDER_READS = 3

/** May a pending press's stall timer apply it? Only while that very press is still the pending one. */
export const stallStillOurs = (pendingNow, nav) => !!nav && pendingNow === nav

/**
 * ⭐ (2026-12-23, 1Y on a 1-minute coin: a blank chart, two candles at the far left edge) THE FRAME A RANGE PRESS SETS, never
 * wider than the axis holds. A year of 1-minute coin bars is 525,600; an axis 1,000 px wide holds 10,000 (MIN_BAR_SPACING).
 * The library narrows such a range by its LEFT edge and keeps the right one, and the right margin is a share of the span
 * asked (5% of 525,600 = 26,000 empty slots): more margin than the whole axis, so every candle was pushed off the left.
 * A span the axis cannot hold is framed as the most it can: the bars held (`lastIdx`) up to the axis's room, the newest
 * candle at its usual margin. A span that fits is framed as before, blank before a young listing's first bar included.
 */
export function rangeFrame({ lastIdx, windowBars, plotWidthPx, gapBars = null, unknownGapBars = 3 } = {}) {
  const pos = lastCandlePos(plotWidthPx)
  const room = axisRoom(plotWidthPx, gapBars)
  const hist = windowBars > room ? Math.max(1, Math.min(room, lastIdx)) : windowBars
  const to = gapBars != null ? lastIdx + gapBars : hist > 0 ? lastIdx - hist + hist / pos : lastIdx + unknownGapBars
  return { from: lastIdx - hist, to }
}

/** The bars left of the newest candle an axis `plotWidthPx` wide holds at the zoom floor, its right margin kept. */
function axisRoom(plotWidthPx, gapBars) {
  const most = plotWidthPx > 0 ? plotWidthPx / MIN_BAR_SPACING - 1 : Infinity
  return gapBars != null ? most - gapBars : most * lastCandlePos(plotWidthPx)
}

/**
 * ⛔ (2026-12-28, review of #6660: MOS 15m 5Y, SNOW 5m 5Y, MDB and NVDA 5m 3M in the stored runs) THE BARS A RANGE PRESS ASKS TO
 * SHOW, back from the newest: the span's own, up to what the axis holds, BEFORE rangeFrame cuts it to the rows held. The wait
 * for older rows (rangeWindowHold) was decided on the frame after that cut, which never reaches past the first row: a
 * 5-minute chart holding 1,050 rows drew them across the plot under "1Y" and kept that view when 6,000 more were drawn.
 * NaN when the plot cannot be measured.
 */
export function rangeAsked({ windowBars, plotWidthPx, gapBars = null } = {}) {
  if (!(plotWidthPx > 0) || !(windowBars > 0)) return NaN
  return Math.min(windowBars, Math.max(1, axisRoom(plotWidthPx, gapBars)))
}

/**
 * ⭐ (2026-12-28, the speed rig: 1Y then 5Y on a 5-minute chart, 5Y on a 60-minute one, "never shown") DOES A RANGE PRESS
 * ASK FOR THE VERY VIEW ON SCREEN BECAUSE THE CHART CAN SHOW NO MORE? rangeFrame cuts a span the axis cannot hold to the
 * most it can (the axis full, or every bar held), so two such presses ask one frame and the second moves nothing: the
 * chart then says so (chart/RangeHint). `frame`: the frame asked; `view`: the visible range before it. Under one pixel is
 * no move. A span the axis holds is never this: its button shows its own range (a young listing's blank left included).
 * ⛔ (review of #6660) EVERY BAR HELD IS NOT THE MOST THERE IS. Right after a ticker click a 5m chart holds ~1,050 rows and
 * 1Y and 5Y frame the same ones, but a second later the backfill's rows are drawn and the same button widens the view
 * sevenfold. With the axis not full it is the widest only when nothing older can come: `whole`, the history proved whole AND
 * drawn (wholeAsDrawn). Not known: no.
 */
export function rangeAlreadyWidest({ frame, view, lastIdx, plotWidthPx, gapBars = null, whole = false } = {}) {
  if (!frame || !view || !(plotWidthPx > 0) || !(frame.to > frame.from)) return false
  const room = axisRoom(plotWidthPx, gapBars)
  if (frame.from < -0.5 || lastIdx - frame.from < Math.min(room, lastIdx) - 0.5) return false
  if (lastIdx < room - 0.5 && whole !== true) return false   // (the axis not full, and older rows may come)
  const px = plotWidthPx / (frame.to - frame.from)
  return Math.abs(view.from - frame.from) * px < 1 && Math.abs(view.to - frame.to) * px < 1
}

/** The widest saved view a real axis can have held (6,000 px at the zoom floor). A wider one was saved by a range press
 *  before rangeFrame clamped it, and opens the chart blank: its time half is not restored (StockChart's view lock). */
export const MAX_LOCK_BARS = 6000 / MIN_BAR_SPACING
export const lockWidthOk = (width) => typeof width === 'number' && width > 0 && width <= MAX_LOCK_BARS

/**
 * ⭐⭐ (2026-12-27, the cloud A/B's design-6 rows: a 3M press on a 5m chart at 3x CPU, a second or two after the ticker
 * click, drew the ~1,050 rows the chart held with ~5,000 empty slots left of them, then "filled ->4000 visible bars"
 * 200-420 ms later when the hook's background window (useBarSnapshotBars, DEEP_ARM_MS then a 6,000-row `scrollBack`)
 * was drawn: every such press painted twice) AN INTRADAY RANGE PRESS WHOSE FRAME REACHES PAST THE ROWS DRAWN HOLDS ITS
 * FRAME UNTIL THE ROWS IT FRAMES ARE DRAWN, for at most RANGE_WINDOW_HOLD_MS, then frames on what is there (as before).
 * An intraday press never fetches the history to its cutoff (rangePressPlan `!intraday`: 3M of 5m is 12,000+ rows); it
 * waits only for rows that are already coming: the store's rows not drawn yet, or the hook's next older window, asked
 * at the press (`ask`: the same read the backfill makes, begun now, never a second one beside it).
 *
 * `from`: the frame's left edge (full index on the rows drawn; < 0 is blank before the first drawn row). `need`: the bars
 * back from the newest the frame reaches (lastIdx - from). `drawnRows` / `drawnFirstMs`: the rows the chart draws.
 * `storeRows` / `storeFirstMs`: the rows the store holds for the chart's key. `whole`: the store proved nothing is older.
 * `canAsk`: an older window can be asked. Returns null (frame now) or { ask } (hold; `ask`: ask the next window too).
 */
export const RANGE_WINDOW_HOLD_MS = 1200
/** (2026-12-28) ...and while the older read it waits for RUNS, for at most this long; RANGE_WINDOW_HOLD_MS then bounds the drawing. */
export const RANGE_READ_WAIT_MS = 3000
/** The older windows one range press asks for at most (a lake window is 6,000 rows, the widest axis ~20,000 bars). */
export const RANGE_OLDER_READS = 3
/** The stall timer of an intraday Origin press whose reads have ended, and how long it waits while they run. */
export const ORIGIN_STALL_MS = 6000
export const ORIGIN_READ_WAIT_MS = 15000
/** Do `rows` bars reach `need` bars back from the newest? */
export const covers = (rows, need) => rows > 0 && rows - 1 >= need - 0.5
export function rangeWindowHold({ from, need, drawnRows = 0, drawnFirstMs = NaN, storeRows = 0, storeFirstMs = NaN,
  whole = false, canAsk = false } = {}) {
  if (!(from < -0.5) || covers(drawnRows, need)) return null   // nothing blank to fill
  const undrawn = Number.isFinite(storeFirstMs) && Number.isFinite(drawnFirstMs) && storeFirstMs < drawnFirstMs && storeRows > drawnRows
  const ask = !whole && canAsk && !covers(storeRows, need)
  return undrawn || ask ? { ask } : null
}
/**
 * Is a held range press's window here (rangeWindowHold)? Yes once the rows drawn cover the frame, or once they are all the
 * store holds and the asked window has settled (`settled`: true when nothing was asked). Never while the store holds rows
 * the chart has not drawn yet.
 */
export function rangeWindowReady({ need, drawnRows = 0, drawnFirstMs = NaN, storeRows = 0, storeFirstMs = NaN, settled = false } = {}) {
  if (covers(drawnRows, need)) return true
  if (Number.isFinite(storeFirstMs) && Number.isFinite(drawnFirstMs) && storeFirstMs < drawnFirstMs && storeRows > drawnRows) return false
  return !!settled
}
