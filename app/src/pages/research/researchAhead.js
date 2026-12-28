// app/src/pages/research/researchAhead.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") Does the research page prepare the chart of the ticker being typed
// (ResearchChart.jsx)? Its switch is on (uct.listPress.research), and the line is not a metered or slow one: a typed name's days are read before Enter.
// Read once per page load. No chart code here: the page's first load asks.
import { listPressOn } from '../../components/chart/listPressSwitch'
import { primeSoloCharts, typedSoloCharts } from '../../components/chart/soloPrime'
import { lineToSpare } from '../../lib/spareLine'

let _on = null
export function researchAhead() {
  if (_on === null) _on = listPressOn('research') && lineToSpare()
  return _on
}
export function __resetResearchAheadForTests() { _on = null }

/** The header search's typed doors (components/chart/SymbolSearch.jsx): the ticker the text names, and the likeliest completion's copy on this device. */
export const TYPED_DOORS = Object.freeze({
  onTypedIntent: (sym) => typedSoloCharts(sym),
  onTypedCandidates: (list) => { if (list?.length) primeSoloCharts(list[0]); else if (!list) typedSoloCharts(null) },
})
