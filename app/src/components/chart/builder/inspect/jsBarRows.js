// app/src/components/chart/builder/inspect/jsBarRows.js
//
// (2026-12-09) The rows `JsInspectBar.jsx` prints for a JavaScript indicator on one bar. Pure.

/** One row per declared output: `{key, label, kind, value|level|null}` on bar `at` of the run's columns. An `hline`
 *  holds no column: its row carries its level. A missing value (`NaN`, out of range) is `null`. */
export function jsBarRows(meta, columns, at) {
  const outs = (meta && meta.outputs) || {}
  return Object.keys(outs).map((key) => {
    const o = outs[key] || {}
    const kind = String(o.type || 'line')
    const label = typeof o.label === 'string' && o.label ? o.label : key
    if (kind === 'hline') return { key, label, kind, level: Number.isFinite(o.price) ? o.price : null, value: null }
    const col = columns && columns[key]
    const v = col && at >= 0 && at < col.length ? col[at] : NaN
    return { key, label, kind, value: Number.isFinite(v) ? v : null }
  })
}
