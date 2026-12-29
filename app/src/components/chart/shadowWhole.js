// (2026-12-21, moved from ./useDoubleBuffer unchanged) THE FLIP'S "NOTHING MORE IS COMING" RULE (shadowWhole) and the window a
// reported chart read (reportWindow). useDoubleBuffer re-exports both; pane/ChartPane's typed device lane asks shadowWhole
// without loading the double buffer (TickerPopup, ScanResults and the builder panes render ChartPane alone).
import { viewWindowOfDate } from './useBarSnapshotBars'
import { heldRows, lakePending, deepPending, deepUnavailable, historyComplete, deviceWhole, holdsWholeSeries } from '../../data/barStore/prefetch'
import { barsHistorySplitEnabled } from '../../utils/barsHistorySplit'
import { dateCoverMaxFor } from '../../utils/barsBackfill'

/** The window the reported chart read ({to}): an INTRADAY chart under a replay cutoff, or anchored at a date by the date
 *  box, reads the window ending at that date (chartKeyFor, the replay's own first); null on D/W/M, a custom timeframe, or
 *  at the present. */
export function reportWindow(report) {
  if (!report) return null
  if (report.cutoff) return viewWindowOfDate(report.cutoff, report.tf)
  return report.anchor ? viewWindowOfDate(String(report.anchor).split('|')[0], report.tf) : null
}

/** ⭐ (review of #2934, L3) Is NOTHING MORE COMING for the reported key: D/W/M with no deep history due, intraday with no
 *  lake depth due and the server's answer of this life held? The switch's exemption for a set shorter than the view
 *  (useSymbolHandoff paintsWholeNow / dailyHoldNeeded): such a set is the whole chart. Unknown reads as false. */
export function shadowWhole(report) {
  try {
    if (!report || !report.sym) return false
    const tf = String(report.tf)
    const sess = { showExtended: !!report.ext }
    // ⛔ (re-review of #3381) a deep history that failed, was shed or answered partial is not whole: a short shadow on it is
    // refused ('shadow-short'), and the normal switch commits it at once with the chart's unavailable note
    if (tf === 'D' || tf === 'W' || tf === 'M') {
      if (deepPending(report.sym, tf, sess)) return false
      let gone = false
      try { gone = !!deepUnavailable(report.sym, tf, sess) } catch { gone = false }   // (a source without the read: unknown)
      return !gone
    }
    // (owner, 2026-11-27: charts at any date) an intraday chart at a past date drew the WINDOW ending there: the lake
    // never joins a window (historyFeed lakeSeriesOfKey), so it is whole once the server answered it in this life
    const viewWindow = reportWindow(report)
    if (viewWindow) return (heldRows(report.sym, tf, { ...sess, viewWindow, answered: true, upTo: 1 }) || 0) > 0
    return !lakePending(report.sym, tf, sess) && (heldRows(report.sym, tf, { ...sess, answered: true, upTo: 1 }) || 0) > 0
  } catch { return false }
}

const DATED = new Set(['D', 'W', 'M'])
const INTRADAY = new Set(['1', '5', '15', '30', '60'])   // (the native ones: a 4h or 2h chart keeps historyComplete alone)

/** (2026-12-29) A native INTRADAY chart at the present whose held rows reach the oldest row its series has: the proof the normal
 *  switch paints a short intraday set on, lake due or not (useSymbolHandoff paintsWholeWhy). Never `shadowWhole` for this: a lake
 *  load that FAILED is not due either. */
export function intradayWhole(report) {
  try {
    if (!report || !report.sym || report.cutoff || report.anchor || !INTRADAY.has(String(report.tf))) return false
    return !!holdsWholeSeries(report.sym, String(report.tf), { showExtended: !!report.ext })
  } catch { return false }
}

/** ⭐ (2026-12-29, the chart-speed sprint: a finished hidden chart was refused 'view-short' in 30-47% of the monthly presses and
 *  6-25% of the weekly ones of three stored runs, every one of them a young stock: 35 candles drawn, the median, under a view of
 *  76) IS THE REPORTED CHART, SHORT OF ITS VIEW, THE SYMBOL'S WHOLE CHART, PROVED? The normal switch paints such rows at once,
 *  on these proofs:
 *    D / W / M: the deep history joined (historyComplete); the device's copy IS the whole series (deviceWhole); or nothing is due
 *      and nothing failed (shadowWhole), which is where a server answer that states the series' first row lands. Only the first
 *      was asked, and a whole copy or such an answer makes the join it waits for unnecessary: it never came, for any of them.
 *    intraday: the rows held reach the oldest row the series has (intradayWhole).
 *  ⛔ STRICTER THAN THE SWITCH in one case: more rows than one cover page (`dateCoverMaxFor`) are never "due", so a saved copy that
 *  deep reads as settled while its older rows can still join after the paint. Only the first two proofs speak for it. The same
 *  where the store holds no rows of the key itself (a ratio, a week made from days), or the history split is off.
 *  Never a date or a replay (those are framed by their own rules). Unknown reads as false. */
export function shadowProvedWhole(report) {
  try {
    if (!report || !report.sym || report.cutoff || report.anchor) return false
    const tf = String(report.tf)
    const sess = { showExtended: !!report.ext }
    if (historyComplete(report.sym, report.tf, sess)) return true
    if (!DATED.has(tf)) return intradayWhole(report)
    if (!shadowWhole(report)) return false
    if (deviceWhole(report.sym, tf)) return true
    return barsHistorySplitEnabled() && report.bars.length <= dateCoverMaxFor(tf) && (heldRows(report.sym, tf, { ...sess, upTo: 1 }) || 0) > 0
  } catch { return false }
}
