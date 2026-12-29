// app/src/pages/charts/widgets/indicatorTableDom.js
//
// (2026-12-28) A saved JavaScript indicator's table as DOM, outside a chart (`IndicatorTablePanel.jsx` mounts it).
//
// ⛔ ONE RENDERER. The records are the run's own (`api/services/indicator_tables.py`), and they take the chart's path:
// `scriptObjectsPayload` -> `toRenderState` -> `layoutTables` -> `buildTable` (`objectTableDom.js`). The one thing changed
// is WHERE the element sits: on a chart it is pinned to a corner of the pane and lets the pointer through to the
// candles; here it is in the widget's flow, and its text can be selected.
import { scriptObjectsPayload } from '../../../components/chart/engine/jsLane/scriptDrawings.js'
import { toRenderState } from '../../../components/chart/engine/objectRenderState'
import { layoutTables } from '../../../components/chart/engine/objectCanvas'
import { buildTable } from '../../../components/chart/engine/objectTableDom.js'
import { colourOf } from '../../../components/chart/engine/objectTextContrast.js'

const hexOf = (c) => {
  const k = colourOf(c)
  return k && k.a > 0 ? `#${[k.r, k.g, k.b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`.toUpperCase() : null
}

/** The two colours the table is drawn against, read where it will sit: the nearest painted background behind `el`
 *  and its text colour (`objectTheme.js`'s `{fg, bg}`; null where the page gives none). */
export function themeAt(el) {
  const view = el && el.ownerDocument && el.ownerDocument.defaultView
  if (!view) return { fg: null, bg: null, reason: null }
  let bg = null
  for (let n = el; n && n.nodeType === 1 && !bg; n = n.parentElement) bg = hexOf(view.getComputedStyle(n).backgroundColor)
  return { fg: hexOf(view.getComputedStyle(el).color), bg, reason: null }
}

/** What the chart's corner placement sets on the element, cleared here. */
const PINNED = ['left', 'right', 'top', 'bottom', 'transform']

/** The chart's table elements for these records, placed in the flow. `[]` when nothing is drawn. */
export function tableElements(records, barCount, theme, doc) {
  const payload = scriptObjectsPayload(records, { barCount, forming: false })
  if (!payload) return []
  const state = toRenderState(payload.live, { bars: [], tf: 'D', theme, readableText: payload.readableText, tablePanel: true })
  const out = []
  for (const tb of layoutTables(state)) {
    const made = buildTable(tb, doc)
    if (!made) continue
    const s = made.el.style
    s.position = 'static'
    for (const k of PINNED) s[k] = ''
    s.pointerEvents = 'auto'
    out.push(made.el)
  }
  return out
}
