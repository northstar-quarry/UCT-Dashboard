// app/src/pages/research/researchAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") Does the research page prepare the chart of the ticker being typed
// (ResearchChart.jsx)? Its switch is on (uct.listPress.research), and the line is not a metered or slow one: a typed name's days are read before Enter.
// ⛔ And there is a mouse (review of #6709, F3): the second chart is never drawn on a touch screen, so a phone does not fetch the code for it either.
// Read once per page load. No chart code here: the page's first load asks.
import { listPressOn } from '../../components/chart/listPressSwitch'
import { primeSoloCharts, typedSoloCharts } from '../../components/chart/soloPrime'
import { chartSpeedKilled } from '../../lib/chartSpeed'
import { lineToSpare } from '../../lib/spareLine'

function mouseHere() {
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches === true } catch { return false }
}
let _on = null
export function researchAhead() {
  if (_on === null) _on = listPressOn('research') && lineToSpare() && mouseHere()
  return _on
}
export function __resetResearchAheadForTests() { _on = null; _onePage = null }

/** Do the page's charts stay up from ticker to ticker (ResearchChart.jsx)? ON for everyone (2026-12-31); '0' turns it off for this browser, the server's
 *  chart speed kill for all. Off, every ticker is a page of its own, as before. */
export const RESEARCH_ONE_PAGE_KEY = 'uct.research.onePage'
let _onePage = null
export function researchOnePageOn() {
  if (chartSpeedKilled()) return false
  if (_onePage === null) { try { _onePage = globalThis.localStorage?.getItem(RESEARCH_ONE_PAGE_KEY) !== '0' } catch { _onePage = true /* (storage refused) */ } }
  return _onePage
}

/** The header search's typed doors (components/chart/SymbolSearch.jsx): the ticker the text names, and the likeliest completion's copy on this device. */
export const TYPED_DOORS = Object.freeze({
  onTypedIntent: (sym) => typedSoloCharts(sym),
  onTypedCandidates: (list) => { if (list?.length) primeSoloCharts(list[0]); else if (!list) typedSoloCharts(null) },
})
