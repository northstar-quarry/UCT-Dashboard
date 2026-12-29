// app/src/components/chart/buildAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") FOR A PAGE WHOSE CHART IS BUILT BY A CLICK (a dark pool row, a journal trade): what
// may be asked for before that click, by the same rules everywhere. Out of pages/darkPool/chartAhead.js, as it was.
//   loadChartCode   the chart's code: its files first, and run in a later idle moment. Never on a metered or slow line: a member who saves data
//                   fetches it with the click, as before
//   askDaily        the row a mouse has stayed on, or presses (./useRowAsk.js has the rules): its days. On such a line it starts no download of the code
import { chartPaneHere, loadChartPane, prepareChartPane } from './pane/ReadyChartPane'
import { listPressOn } from './listPressSwitch'
import { ROW_PRESS_INTENT } from './useRowAsk'
import { prefetchBarOnIntent } from '../../utils/barsWarm'
import { lineToSpare } from '../../lib/spareLine'

/** May this page ask ahead of a click at all: its switch is on (listPressSwitch `name`), and there is a mouse to ask by? */
export function chartAheadHere(name) {
  if (!listPressOn(name)) return false
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches === true } catch { return false }
}

/** The chart's code, for a click that has not come yet. A head start only: a failure is the click's to meet. */
export function loadChartCode() {
  if (lineToSpare()) prepareChartPane().catch(() => {})
}

let wanted = null
/**
 * The days of `sym`, for the click that may come. ⛔ THE CODE FIRST: it brings in the store the chart reads, and what is asked for
 * before that lands somewhere the chart judges by another rule (utils/barsWarm.js says why), so the click would ask again. While
 * the code is on its way only the newest row counts.
 */
export function askDaily(sym) {
  if (!chartPaneHere() && !lineToSpare()) return
  wanted = sym
  loadChartPane().then(() => { if (wanted === sym) prefetchBarOnIntent(sym, 'D', ROW_PRESS_INTENT) }).catch(() => {})
}
