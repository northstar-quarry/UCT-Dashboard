// app/src/components/popupAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") WHAT A TICKER'S POPUP ASKS FOR BEFORE IT OPENS (components/TickerPopup.jsx).
//
//   hoverTicker   the mouse came onto a ticker. Once it has stayed POPUP_REST_MS its days are asked for, through the store the chart
//                 reads (utils/barsWarm.js). ⚰️ They were asked for at once, and nobody read the answer: the hover sent the older
//                 module's `&warm=1` address, which is no chart's address, so what came back was dropped (utils/prefetchBars.js
//                 `_warmRaw`). One server read for every ticker the pointer crossed, and the popup's chart waited for its rows as if
//                 nobody had pointed at it: the dark pool's chart, built at the click as this one is, shows ~155 ms after its click's
//                 own work on a slow PC, where a popup whose list had warmed the store shows after ~48 (SCREENS1228, SCREENS1228B).
//   hoverRow      the pointer came onto a ROW that shows a ticker (a mover, a catalyst), not yet onto the ticker: its days after the same wait, and never
//                 the chart's code. From the store once a chart has loaded it, until then from the older module, as before (utils/barsWarm.js).
//                 ⚰️ They always went through the older module: saved in this browser, but not in the store, so the click sent the same read again.
//                 leaveRow ends it.
// ⛔ A ROW AND THE TICKER INSIDE IT ARE ONE WAIT for one ticker (review of #6692, F4): the pointer coming onto the ticker does not start the row's wait
// again, and leaving the ticker for the rest of its row does not end it. Each used to: a click soon after found nothing asked ahead.
//   popupOpened   its popup opened: the other timeframes, the same way.
//
//   askPopupChartAhead   a ticker is on screen: the chart's code, once a page load, POPUP_AHEAD_AFTER_MS after the page has loaded and then when the
//                 browser is idle (a page still waiting for its own content is idle too, hooks/useIdleWhen.js); its files first, and run in a later
//                 idle moment (chart/pane/ReadyChartPane.jsx prepareChartPane). A mouse only, and never on a metered or slow line. So the first
//                 popup of a page load draws its chart in the click: it took 300 ms more than the next one (that file says why).
//
// ⛔ THE CHART'S CODE FIRST: it brings the store in. Asked for before that, the rows land where the chart judges them by another rule.
// ⛔ WHAT A REST ASKS THE SERVER FOR: the two reads the popup's chart would send at the click (its newest days, and its deep sealed history, which the
// edge keeps for the day), joined by that chart, not sent twice. None once this browser holds the ticker's whole history (data/barStore/prefetch.js
// `_joinDeepDate`). It is the rest every list's rows get.
// Two switches, localStorage, '0' = off (as is the server's chart speed kill): uct.tickerPopup.warm puts back the calls as they were; uct.tickerPopup.code asks
// for no code ahead and gives the popup's chart back to React's own `lazy`.
import { chartSpeedKilled } from '../lib/chartSpeed'
import * as direct from '../utils/prefetchBars'
import { prefetchAllTimeframes, prefetchBarOnIntent } from '../utils/barsWarm'
import { chartPaneHere, loadChartPane, prepareChartPane } from './chart/pane/ReadyChartPane'

export const POPUP_WARM_KEY = 'uct.tickerPopup.warm'
export const POPUP_CODE_KEY = 'uct.tickerPopup.code'
/** How long the mouse stays on a ticker before its days are asked for (the lists' own wait, prefetchBarOnIntent). */
export const POPUP_REST_MS = 120

let _on = null
function warmOn() {
  if (_on === null) { try { _on = !chartSpeedKilled() && localStorage.getItem(POPUP_WARM_KEY) !== '0' } catch { _on = true } }
  return _on
}
let _code = null
/** Is the popup's chart drawn by the click itself once its code is here? */
export function popupChartReady() {
  if (_code === null) { try { _code = !chartSpeedKilled() && localStorage.getItem(POPUP_CODE_KEY) !== '0' } catch { _code = true } }
  return _code
}
const quiet = () => {}

/** ⛔ A MOUSE ONLY. A finger's tap runs the mouse's events too, all at its end (review of #6692, F2): a tap asked for a ticker's days and history beside
 *  the sheet or the popup it opened, and a finger drawn over a list for those of the rows it touched. What a tap opens asks for its own. */
function mouseHere() {
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches === true } catch { return false }
}
const SLOW_LINE = /^(slow-2g|2g|3g)$/
function mayAskAhead() {
  try {
    const c = navigator.connection
    if (c && (c.saveData === true || c.type === 'cellular' || SLOW_LINE.test(String(c.effectiveType || '')))) return false
    return mouseHere()
  } catch { return false }
}
/** How long after the page has loaded, or after its first ticker where that is later: its own reads come first. */
export const POPUP_AHEAD_AFTER_MS = 3000
let askedAhead = false   // (asked, or found that this page may not: every ticker on it calls this)
export function askPopupChartAhead() {
  if (askedAhead) return
  askedAhead = true
  if (!popupChartReady() || !mayAskAhead()) return
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 2500))
  const loaded = () => setTimeout(() => idle(() => { prepareChartPane().catch(quiet) }), POPUP_AHEAD_AFTER_MS)
  if (document.readyState === 'complete') loaded()
  else window.addEventListener('load', loaded, { once: true })
}

let rest = null   // the wait for the ticker the mouse is on, or in the row of: { sym, code, timer, done, stored }
let row = null    // the ticker of the row the mouse is in
function endRest() { clearTimeout(rest?.timer); rest = null }
function restOn(sym, code) {
  if (rest?.sym === sym && !rest.done) { rest.code ||= code; return }        // (its wait goes on; a ticker brings the chart's code to its row's)
  if (rest?.sym === sym && (rest.stored || !code)) return                    // (asked for already)
  endRest()
  const mine = rest = { sym, code, timer: 0, done: false, stored: false }
  mine.timer = setTimeout(() => {
    mine.done = true
    mine.stored = !!mine.code || chartPaneHere()   // (else the older module took it: a ticker rested on after that asks the store)
    const ask = () => { if (rest === mine) prefetchBarOnIntent(sym, 'D', { delay: 0 }) }
    if (mine.code) mine.code.then(ask).catch(quiet); else ask()
  }, POPUP_REST_MS)
}
export function hoverTicker(sym) {
  if (warmOn() && !mouseHere()) return
  const code = loadChartPane()
  code.catch(quiet)   // (a fetch that fails here says nothing: the popup does, when it opens)
  if (!warmOn()) { direct.prefetchBar(sym, 'D'); return }
  restOn(sym, code)
}
export function hoverRow(sym) {
  if (!warmOn()) { direct.prefetchBarOnIntent(sym, 'D'); return }
  if (!mouseHere()) return
  row = sym
  restOn(sym, null)
}
export function leaveTicker() { if (!rest || rest.sym !== row) endRest() }
export function leaveRow() { row = null; endRest() }

export function popupOpened(sym) {
  if (!warmOn()) { direct.prefetchAllTimeframes(sym); return }
  endRest()   // (the popup's chart asks for its own days)
  loadChartPane().then(() => prefetchAllTimeframes(sym)).catch(quiet)
}
