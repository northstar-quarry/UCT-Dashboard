// app/src/pages/darkPool/chartAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") THE DARK POOL'S CHART, ASKED FOR AHEAD OF THE CLICK. A row's
// chart is built by the click that opens it, and until then this page asked for nothing: not the ticker's days, and not the
// chart's code, 2.3 MB of it (compressed) on top of the page's own 90 KB. So the first opening after arriving here took 1.2 to 3.4 s
// with a click handler of 21 to 94 ms: on two of the three the ticker's days were not even asked for until 2.6 and 3.2 s after the
// click, because the code that asks for them was still on its way (SCREENS1228 / SCREENS1228B, live site).
// What is asked for and when: components/chart/buildAhead.js (the code once the page has its rows and the browser is idle; a row's days once a mouse has
// stayed on it, or presses it). The switch: components/chart/listPressSwitch.js 'darkpool'.
import { chartAheadHere as aheadHere } from '../../components/chart/buildAhead'
import { listPressOn } from '../../components/chart/listPressSwitch'

export { askDaily as askRow, loadChartCode } from '../../components/chart/buildAhead'

/** Is a row's chart drawn by the click itself once its code is here, and does a row say so when it cannot be fetched
 *  (components/chart/pane/ReadyChartPane.jsx)? Off: React's own `lazy`, as it was. */
export const rowChartReady = () => listPressOn('darkpool')

/** The window of prints a row opens on, and the timeframe of its candles (askRow's: daily). */
export const OPENS_ON = Object.freeze({ prints: '3M', tf: 'D' })

export const chartAheadHere = () => aheadHere('darkpool')
