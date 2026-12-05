// Research-to-execution, AUDIT-2 L1 (12-01): the PERSISTED provenance of a chart a model-isolated study made.
//
// A chart study.openCharts / widget.addCharts opened FROM a kept study result shows that result's values (its symbol, the
// day it jumped to). The chart persists with the saved workspace (pref `charts_workspace_layout`, an opaque JSON blob the
// server stores as is: api/routers/auth.py _PREF_OPAQUE; and any named layout saved from it), so its provenance persists
// WITH it, in two places of the same blob:
//   • the widget's own `opts.studyTag` = { v, alias, symbol, dates }   (written by the Agent: host.charts.commit)
//   • the layout's top-level ledger `studyCharts: { <widget id>: tag }` (stamped here on every save AND every load)
// FAIL CLOSED: on every save and load the two are reconciled — a widget whose flag was lost gets it back from the ledger,
// and a chart this tab made (rememberStudyChart) is stamped even if its flag write has not landed yet. A ledger entry
// lives as long as its widget. The Agent's model-bound context reads the flag (agent/studyProvenance.js). Pure, no imports:
// pages/charts/ChartsWorkspace.jsx serializeLayout / parseLayout call stampStudyLedger.

export const STUDY_TAG_V = 1
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A well-formed tag (a copy), or null. */
export function validStudyTag(t) {
  if (!t || typeof t !== 'object' || t.v !== STUDY_TAG_V) return null
  const symbol = typeof t.symbol === 'string' && TICKER.test(t.symbol) ? t.symbol : null
  const dates = Array.isArray(t.dates) ? t.dates.filter(d => typeof d === 'string' && DAY.test(d)).slice(0, 64) : []
  return { v: STUDY_TAG_V, alias: typeof t.alias === 'string' ? t.alias.slice(0, 40) : 'study', symbol, dates }
}

const made = new Map()                 // widget id → tag: charts THIS tab's Agent made (until the tab closes)
/** The Agent made this chart from a study: it is stamped on every save, whatever else happened to its opts. */
export function rememberStudyChart(id, tag) { const t = validStudyTag(tag); if (t && id != null) made.set(String(id), t) }
export function _resetStudyLedgerForTest() { made.clear() }

/** The layout with every study-made widget flagged and the ledger reconciled. Unchanged (same object) when none. */
export function stampStudyLedger(layout) {
  if (!layout || typeof layout !== 'object' || !Array.isArray(layout.widgets)) return layout
  const prior = layout.studyCharts && typeof layout.studyCharts === 'object' ? layout.studyCharts : null
  if (!prior && !made.size && !layout.widgets.some(w => w?.opts?.studyTag)) return layout
  const ledger = {}
  let changed = false
  const widgets = layout.widgets.map((w) => {
    const id = String(w?.id)
    const tag = validStudyTag(w?.opts?.studyTag) || validStudyTag(prior?.[id]) || validStudyTag(made.get(id))
    if (!tag) return w
    ledger[id] = tag
    if (validStudyTag(w?.opts?.studyTag)) return w
    changed = true
    return { ...w, opts: { ...(w.opts || {}), studyTag: tag } }   // a LOST flag comes back (fail closed)
  })
  if (!Object.keys(ledger).length) {                                // every study-made widget is gone: the ledger goes too
    if (!prior) return layout
    const { studyCharts: _gone, ...rest } = layout
    return rest
  }
  if (!changed && prior && JSON.stringify(prior) === JSON.stringify(ledger)) return layout
  return { ...layout, widgets, studyCharts: ledger }
}
