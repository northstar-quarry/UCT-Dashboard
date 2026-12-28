// app/src/pages/darkPool/chartAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") THE DARK POOL'S CHART, ASKED FOR AHEAD OF THE CLICK. A row's
// chart is built by the click that opens it, and until then this page asked for nothing: not the ticker's days, and not the
// chart's code, 2.3 MB of it (compressed) on top of the page's own 90 KB. So the first opening after arriving here took 1.2 to 3.4 s
// with a click handler of 21 to 94 ms: on two of the three the ticker's days were not even asked for until 2.6 and 3.2 s after the
// click, because the code that asks for them was still on its way (SCREENS1228 / SCREENS1228B, live site).
//
//   loadChartCode   once the page has its rows and the browser is idle: its files first, and run in a later idle moment. A mouse only, and
//                   never on a metered or slow line: a phone and a member who saves data fetch it when they open a row, as before
//   askRow          the row a mouse has stayed on, or presses (components/chart/useRowAsk.js has the rules): its days. On a metered or slow line it
//                   starts no download of the code either: only the click that opens a row does
// The switch: components/chart/listPressSwitch.js 'darkpool'.
import { chartPaneHere, loadChartPane, prepareChartPane } from '../../components/chart/pane/ReadyChartPane'
import { prefetchBarOnIntent } from '../../utils/barsWarm'
import { listPressOn } from '../../components/chart/listPressSwitch'
import { ROW_PRESS_INTENT } from '../../components/chart/useRowAsk'

/** Is a row's chart drawn by the click itself once its code is here, and does a row say so when it cannot be fetched
 *  (components/chart/pane/ReadyChartPane.jsx)? Off: React's own `lazy`, as it was. */
export const rowChartReady = () => listPressOn('darkpool')

/** The window of prints a row opens on, and the timeframe of its candles. */
export const OPENS_ON = Object.freeze({ prints: '3M', tf: 'D' })

/** May this page ask ahead of a click at all: its switch is on, and there is a mouse to ask by? */
export function chartAheadHere() {
  if (!listPressOn('darkpool')) return false
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches === true } catch { return false }
}

const SLOW_LINE = /^(slow-2g|2g|3g)$/
function lineToSpare() {
  try {
    const c = navigator.connection
    return !(c && (c.saveData === true || c.type === 'cellular' || SLOW_LINE.test(String(c.effectiveType || ''))))
  } catch { return true }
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
export function askRow(sym) {
  if (!chartPaneHere() && !lineToSpare()) return
  wanted = sym
  loadChartPane().then(() => { if (wanted === sym) prefetchBarOnIntent(sym, OPENS_ON.tf, ROW_PRESS_INTENT) }).catch(() => {})
}
