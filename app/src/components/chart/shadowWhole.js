// (2026-12-21, moved from ./useDoubleBuffer unchanged) THE FLIP'S "NOTHING MORE IS COMING" RULE (shadowWhole) and the window a
// reported chart read (reportWindow). useDoubleBuffer re-exports both; pane/ChartPane's typed device lane asks shadowWhole
// without loading the double buffer (TickerPopup, ScanResults and the builder panes render ChartPane alone).
import { viewWindowOfDate } from './useBarSnapshotBars'
import { heldRows, lakePending, deepPending, deepUnavailable } from '../../data/barStore/prefetch'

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
