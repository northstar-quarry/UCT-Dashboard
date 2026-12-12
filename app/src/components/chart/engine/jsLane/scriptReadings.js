// A JAVASCRIPT INDICATOR'S LINES ARE READINGS, LIKE EVERY OTHER INDICATOR'S (2026-12-12).
//
// The chart names a line in its pane's corner, prints its value, tags its last value on the axis, and offers hide,
// settings and remove there, for a plot that declares `legend`. The script writer never declared one, so a JavaScript
// indicator drew an anonymous line. The default is given where a definition is INSTALLED, so it reaches the indicators
// members already saved, and no stored document changes.
const READ_AS_VALUES = new Set(['line', 'histogram', 'area', 'stepline'])
const DEFAULT_LEGEND = Object.freeze({ decimals: 2 })
const made = new WeakMap()

const needs = (p) => !!p && p.hidden !== true && p.legend === undefined && READ_AS_VALUES.has(p.style)

/** `def` with every drawn value line readable in the legend: the same object when nothing is missing, and one answer per
 *  definition object, so an unchanged list installs as unchanged. A plot that declares `legend` keeps its own. */
export function withScriptReadings(def) {
  if (!def || !Array.isArray(def.plots) || !def.plots.some(needs)) return def
  if (!made.has(def)) made.set(def, { ...def, plots: def.plots.map((p) => (needs(p) ? { ...p, legend: DEFAULT_LEGEND } : p)) })
  return made.get(def)
}
