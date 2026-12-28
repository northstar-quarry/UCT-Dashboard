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
//   popupOpened   its popup opened: the other timeframes, the same way.
//
// ⛔ THE CHART'S CODE FIRST: it brings the store in. Asked for before that, the rows land where the chart judges them by another rule.
// ⛔ WHAT A REST ASKS THE SERVER FOR: the two reads the popup's chart would send at the click (its newest days, and its deep sealed history, which the
// edge keeps for the day), joined by that chart, not sent twice. None once this browser holds the ticker's whole history (data/barStore/prefetch.js
// `_joinDeepDate`). It is the rest every list's rows get.
// The switch: localStorage uct.tickerPopup.warm = '0' (or the server's chart speed kill) puts back the calls as they were.
import { chartSpeedKilled } from '../lib/chartSpeed'
import * as direct from '../utils/prefetchBars'
import { prefetchAllTimeframes, prefetchBarOnIntent } from '../utils/barsWarm'
import { loadChartPane } from './chart/pane/ReadyChartPane'

export const POPUP_WARM_KEY = 'uct.tickerPopup.warm'
/** How long the mouse stays on a ticker before its days are asked for (the lists' own wait, prefetchBarOnIntent). */
export const POPUP_REST_MS = 120

let _on = null
function warmOn() {
  if (_on === null) { try { _on = !chartSpeedKilled() && localStorage.getItem(POPUP_WARM_KEY) !== '0' } catch { _on = true } }
  return _on
}
const quiet = () => {}

let resting = 0
let wanted = null   // the ticker the mouse is on
export function hoverTicker(sym) {
  const code = loadChartPane()
  code.catch(quiet)   // (a fetch that fails here says nothing: the popup does, when it opens)
  if (!warmOn()) { direct.prefetchBar(sym, 'D'); return }
  clearTimeout(resting)
  wanted = sym
  resting = setTimeout(() => { code.then(() => { if (wanted === sym) prefetchBarOnIntent(sym, 'D', { delay: 0 }) }).catch(quiet) }, POPUP_REST_MS)
}
export function leaveTicker() { clearTimeout(resting); wanted = null }

export function popupOpened(sym) {
  if (!warmOn()) { direct.prefetchAllTimeframes(sym); return }
  leaveTicker()   // (the popup's chart asks for its own days)
  loadChartPane().then(() => prefetchAllTimeframes(sym)).catch(quiet)
}
