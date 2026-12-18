// app/src/components/chart/engine/drawnEntries.js
//
// ─── ONE ENTRY PER THING AN INDICATOR DRAWS (owner's pick, 2026-12-12: layout A) ─────────────────
//
// The settings panel showed every output's controls in one flat list, sorted by kind of control: four lines made 35 rows,
// "MACD 12,26 colour" far from "MACD 12,26 style". Here each control is asked WHOSE it is, so the panel can hold one row per
// line, marker or table with that thing's settings behind it.
//
// ⛔ A CONTROL WITH NO SINGLE OWNER IS SHARED, NEVER DROPPED: an input two lines use, or one this module does not know, is
// `null` here and the panel lists it below the entries. Nothing a member could change before can go missing this way.
// Pure: names and ownership only; the controls and their writers stay the panel's.

const KEYED = /^__([A-Za-z]+)__:(.+)$/
const TABLE = /^__table[A-Z]/

/** Which plots read each input, by `$refs` (the one record of it): input key -> [[plot key, the plot's own field], …]. */
export function inputOwners(def) {
  const out = new Map()
  for (const p of (def && Array.isArray(def.plots) ? def.plots : [])) {
    if (!p || p.hidden === true || !p.$refs) continue
    for (const [field, key] of Object.entries(p.$refs)) {
      if (typeof key !== 'string') continue
      if (!out.has(key)) out.set(key, [])
      out.get(key).push([p.key, field])
    }
  }
  return out
}

/** What each kind of control is called INSIDE its own entry, where the line's name already stands above it. */
const WORDS = Object.freeze({ style: 'Style', lineStyle: 'Line style', lineWidth: 'Width', opacity: 'Opacity', precision: 'Decimals',
  valueFormat: 'Number format', markerShape: 'Shape', markerPosition: 'Where', markerText: 'Text', sign: 'Above zero',
  signdn: 'Below zero', tableShown: 'Shown', tablePlace: 'Position' })
const REF_WORDS = Object.freeze({ color: 'Color', width: 'Width', lineWidth: 'Width', lineStyle: 'Line style', opacity: 'Opacity',
  upColor: 'Up color', downColor: 'Down color', bodyUp: 'Up color', bodyDown: 'Down color' })
/** Rarely changed: behind "More" in the entry. */
const MORE = new Set(['precision', 'valueFormat'])

/**
 * Whose the control `field` (a row's `data-field`) is: `{entry, label, more, shown}` or null when it is shared.
 * `entry` is a plot key or `table:<where its author put it>`; `shown` marks the entry's own eye.
 */
export function ownerOf(field, def, owners = inputOwners(def)) {
  const name = String(field || '')
  const m = KEYED.exec(name)
  if (m) {
    if (m[1] === 'plotVisible') return { entry: m[2], shown: true }
    if (TABLE.test(name)) return { entry: `table:${m[2]}`, ...(m[1] === 'tableShown' ? { shown: true } : { label: WORDS[m[1]] }) }
    return WORDS[m[1]] ? { entry: m[2], label: WORDS[m[1]], more: MORE.has(m[1]) } : null
  }
  // the one set of lines across the pane: its eye is the "Guide lines" switch
  if (name === '__guideLines__') {
    const guides = (def && Array.isArray(def.plots) ? def.plots : []).filter((p) => p && p.style === 'hlines')
    return guides.length === 1 ? { entry: guides[0].key, shown: true } : null
  }
  const drawn = (def && Array.isArray(def.plots) ? def.plots : []).filter((p) => p && p.hidden !== true && p.style !== 'hlines')
  // an appearance the definition declares for its one line (the moving average's stroke, width and overlap)
  if (['lineStyle', 'lineWidth', 'overlap'].includes(name) && !owners.has(name)) {
    return drawn.length === 1 ? { entry: drawn[0].key, label: name === 'overlap' ? undefined : WORDS[name] } : null
  }
  const reads = owners.get(name)
  if (!reads) return null
  const plots = new Set(reads.map(([k]) => k))
  if (plots.size !== 1) return null
  const fields = [...new Set(reads.map(([, f]) => f))]
  // a line coloured by a rule wears its own colour only on the bars the rule says nothing about
  const at = drawn.find((p) => p.key === reads[0][0])
  if (fields.length === 1 && fields[0] === 'color' && at && String(at.colorMode || '').startsWith('column:')) return { entry: at.key, label: 'Color on other bars' }
  return { entry: reads[0][0], label: fields.length === 1 ? REF_WORDS[fields[0]] : undefined }
}

/** "4 lines", "1 line, 2 markers and a table": what the indicator draws, for the panel's subtitle. */
export function drawnSummary(kinds) {
  const count = (k) => kinds.filter((x) => x === k).length
  // (2026-12-17) a value read in the legend and never drawn (`readingOnly`) is a legend value, not a line
  const parts = [['line', count('line') + count('step') + count('area')], ['histogram', count('histogram')], ['marker', count('marker')], ['candle series', count('candles')], ['table', count('table')], ['legend value', count('reading')]]
    .filter(([, n]) => n).map(([w, n]) => (n === 1 ? `1 ${w}` : `${n} ${w === 'candle series' ? w : `${w}s`}`))
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] || ''
}

/** What the lines drawn across a pane are called: their own label, or, where that is only their numbers ("70 / 30"), "Level 50". */
export function guideName(plot) {
  const own = String((plot && plot.label) || '').trim()
  const levels = plot && Array.isArray(plot.levels) ? plot.levels : []
  return /[a-z]/i.test(own) ? own : `${levels.length > 1 ? 'Levels' : 'Level'} ${own || levels.join(' / ')}`.trim()
}

/** The kind of sample an output's row shows. `style` is the member's word (`resolvePlotStyle`), else the author's. */
export function sampleKind(style, plot) {
  // (2026-12-17, dev asks K013, K015, K017: "legend-only values are listed as drawable lines") a number the member reads
  // beside the name and the chart draws nowhere (`scriptDrawings.js`, `readingOnly`) is shown as a number
  if (plot && plot.readingOnly === true) return 'reading'
  const s = style || (plot && plot.style) || 'line'
  if (['candles', 'bars', 'ohlcBars'].includes(s)) return 'candles'
  if (['histogram', 'columns'].includes(s)) return 'histogram'
  if (['dots', 'markers'].includes(s)) return 'marker'
  if (s === 'area' || s === 'baseline' || s === 'band') return 'area'
  if (s === 'step' || s === 'stepline') return 'step'
  return 'line'
}
