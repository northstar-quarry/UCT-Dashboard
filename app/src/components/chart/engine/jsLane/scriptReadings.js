// A JAVASCRIPT INDICATOR'S LINES ARE READINGS, LIKE EVERY OTHER INDICATOR'S (2026-12-12).
//
// The chart names a line in its pane's corner, prints its value, tags its last value on the axis, and offers hide,
// settings and remove there, for a plot that declares `legend`. The script writer never declared one, so a JavaScript
// indicator drew an anonymous line. The default is given where a definition is INSTALLED, so it reaches the indicators
// members already saved, and no stored document changes.
import { plotPartOf } from '../paneParts.js'

const READ_AS_VALUES = new Set(['line', 'histogram', 'area', 'stepline'])
const DEFAULT_LEGEND = Object.freeze({ decimals: 2 })
const made = new WeakMap()

// ⭐⭐ (2026-12-17, dev ask K025: "the legend shows no current SAR value, only the indicator name") A LINE DRAWN AS A DOT PER
// BAR IS A VALUE LINE TOO. `scriptDrawings` draws `style: 'circles'` as the chart's markers plot with no glyph block; a
// marker OUTPUT (an event) always carries one, so the glyph block is what tells the two apart.
const dots = (p) => p.style === 'markers' && !p.marker
const reads = (p) => !!p && p.hidden !== true && (READ_AS_VALUES.has(p.style) || dots(p))
const needs = (p) => reads(p) && p.legend === undefined

// ⭐⭐ (2026-12-17, dev asks K002, K005, K007, J009: "the equity pane's legend repeats the indicator's name, so two rows look
// the same with different numbers") A PANE THE INDICATOR ADDED IS NAMED FOR WHAT IS DRAWN THERE. An output may name a pane
// of its own (`pane: 'own'`), and every row printed the indicator's name: a backtest read "RSI pullback 308.96" on the price
// chart and "RSI pullback 1233.21" under it. The pane of the indicator's first value line keeps the indicator's name; each
// other pane's lines print the label of that pane's first line ("Equity"). One name per pane, so each pane is still ONE row
// (`legend/legendRows.js`, the owner's 2026-11-16 ruling). An output the script did not label names nothing.
const named = (p) => typeof p.label === 'string' && !!p.label.trim() && p.label !== p.key
function paneNames(def) {
  const plots = def.plots
  // (the pane a plot draws in is `paneParts`' answer: a plot that names none is in the indicator's own)
  const paneOf = (p) => plotPartOf(p, def)
  const lines = plots.filter((p) => reads(p) && !(p.legend && (p.legend.hide === true || typeof p.legend.label === 'string')))
  if (!lines.length) return null
  const home = paneOf(lines[0])
  const names = new Map()
  for (const p of lines) {
    const pane = paneOf(p)
    if (pane !== home && !names.has(pane)) names.set(pane, named(p) ? p.label.trim() : null)
  }
  for (const [pane, name] of names) if (name === null) names.delete(pane)
  return names.size ? { names, paneOf } : null
}

/** `def` with every drawn value line readable in the legend: the same object when nothing is missing, and one answer per
 *  definition object, so an unchanged list installs as unchanged. A plot that declares `legend` keeps its own. */
export function withScriptReadings(def) {
  if (!def || !Array.isArray(def.plots)) return def
  if (made.has(def)) return made.get(def)
  const panes = paneNames(def)
  if (!panes && !def.plots.some(needs)) return def
  const out = { ...def, plots: def.plots.map((p) => {
    if (!reads(p)) return p
    const legend = p.legend === undefined ? DEFAULT_LEGEND : p.legend
    const name = panes && legend.hide !== true && typeof legend.label !== 'string' ? panes.names.get(panes.paneOf(p)) : undefined
    if (name === undefined) return legend === p.legend ? p : { ...p, legend }
    return { ...p, legend: { ...legend, label: name } }
  }) }
  made.set(def, out)
  return out
}
