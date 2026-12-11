// app/src/pages/charts/boardCharts.js
//
// HOW MANY CHARTS A BOARD SHOWS (2026-12-11): the double buffer's budget (components/chart/doubleBuffer.js boardShadowCap).
// The workspace renders each board's grid inside BoardChartsContext with that board's own count (ChartsWorkspace
// renderGrid), so a kept board reads its own widgets, never the board in front's, and a board whose charts change tells
// its widgets at once (useDoubleBuffer takes and gives back hidden charts on the new count).
import { createContext } from 'react'
import { sanitizeWidgetTabs } from './widgetTabs'

/** The charts of the board around a widget, or null off a workspace board (the budget is then MAX_SHADOWS). */
export const BoardChartsContext = createContext(null)

/** The charts on screen in `widgets`: a chart widget once (its extra chart tabs share its one pane), and a widget whose
 *  ACTIVE tab is a chart. A chart in a tab that is not shown is not counted. */
export function boardChartCount(widgets) {
  let n = 0
  for (const w of Array.isArray(widgets) ? widgets : []) {
    if (!w || typeof w !== 'object' || w.id == null) continue
    const { tabs, active } = sanitizeWidgetTabs(w)
    const shown = active === 0 ? w.type : tabs[active - 1]?.type
    if (shown === 'chart') n++
  }
  return n
}
