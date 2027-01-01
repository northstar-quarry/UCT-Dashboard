// app/src/components/chart/listPressSwitch.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") WHICH LISTS, BESIDES THE WATCHLIST, NAME THEIR ROWS TO THE
// CHARTS. The watchlist's own naming has no switch here (it has been on for every member since 2026-12-03). Each list that took
// it over has one, so it can be measured, and turned off, alone:
//   'screener'   uct.listPress.screener   the screener board's Results list: the row the mouse rests on or presses, and the rows
//                                         ahead of an arrow key (pages/screener/workspace/ResultsWidget.jsx)
//   'themes'     uct.listPress.themes     the Themes widget's row clicks (pages/charts/widgets/ThemesWidget.jsx)
//   'darkpool'   uct.listPress.darkpool   the dark pool's rows: nothing to name (a click builds the chart), so the chart's code and
//                                         the row's days are asked for ahead (pages/darkPool/chartAhead.js), and the click draws the chart
//                                         itself once its code is here (chart/pane/ReadyChartPane.jsx)
//   'terminal'   uct.listPress.terminal   the Terminal's lists: the ticker a mouse rests on or presses, for the charts its click
//                                         switches (components/terminal/useLoadingRows.js, pages/terminal/panels/ChartPanel.jsx)
//   'review'     uct.listPress.review     the screener's Review charts: the next chart of its arrows (pages/screener/shell/ReviewChart.jsx). It changes two
//                                         things a member sees: the zoom is kept from chart to chart, and a step whose chart was not drawn ahead
//                                         keeps the old chart until the new one is whole, with the "-> TICKER" cue after 250 ms
//   'research'   uct.listPress.research   the research page: the ticker typed in its header (pages/research/ResearchChart.jsx)
//   'trades'     uct.listPress.trades     the Journal's trades and holdings: the chart of the page a row opens (./rowsAheadEars.jsx).
//                                         ⛔ OFF until it has been measured: '1' turns it on
//   'journal'    uct.listPress.journal    the same lists with a chart beside them on a Journal board: the row the mouse rests on or presses is drawn ahead
//                                         by that chart, with the trade's lines (./boardRows.js). ⛔ OFF until it has been measured: '1' turns it on
// The others are ON by default. Per browser: localStorage key = '0' turns one off. The server's chart speed kill (lib/chartSpeed) turns all
// of them off in every browser. Read once per page load. Off, that list names what it named before: the screener nothing, Themes the
// rows ahead only, the others nothing.
// (Each key is read by NAME: the settings census resolves a storage key from the call that names it.)
import { chartSpeedKilled } from '../../lib/chartSpeed'

export const LIST_PRESS_SCREENER_KEY = 'uct.listPress.screener'
export const LIST_PRESS_THEMES_KEY = 'uct.listPress.themes'
export const LIST_PRESS_DARKPOOL_KEY = 'uct.listPress.darkpool'
export const LIST_PRESS_TERMINAL_KEY = 'uct.listPress.terminal'
export const LIST_PRESS_REVIEW_KEY = 'uct.listPress.review'
export const LIST_PRESS_RESEARCH_KEY = 'uct.listPress.research'
export const LIST_PRESS_TRADES_KEY = 'uct.listPress.trades'
export const LIST_PRESS_JOURNAL_KEY = 'uct.listPress.journal'

const READ = {
  screener: () => globalThis.localStorage?.getItem(LIST_PRESS_SCREENER_KEY),
  themes: () => globalThis.localStorage?.getItem(LIST_PRESS_THEMES_KEY),
  darkpool: () => globalThis.localStorage?.getItem(LIST_PRESS_DARKPOOL_KEY),
  terminal: () => globalThis.localStorage?.getItem(LIST_PRESS_TERMINAL_KEY),
  review: () => globalThis.localStorage?.getItem(LIST_PRESS_REVIEW_KEY),
  research: () => globalThis.localStorage?.getItem(LIST_PRESS_RESEARCH_KEY),
  trades: () => globalThis.localStorage?.getItem(LIST_PRESS_TRADES_KEY),
  journal: () => globalThis.localStorage?.getItem(LIST_PRESS_JOURNAL_KEY),
}
const OFF_UNTIL_ASKED = { trades: true, journal: true }
let _on = {}
/** Does this list name its rows to the charts beside it? */
export function listPressOn(name) {
  if (name in _on) return _on[name]
  let on = name in READ && !chartSpeedKilled()
  if (on) { try { const v = READ[name](); on = OFF_UNTIL_ASKED[name] ? v === '1' : v !== '0' } catch { on = !OFF_UNTIL_ASKED[name] /* (storage refused) */ } }
  return (_on[name] = on)
}
/** Tests: force one switch (null: read it again). */
export function __setListPressForTests(name, v) { if (v === null || v === undefined) delete _on[name]; else _on[name] = !!v }
