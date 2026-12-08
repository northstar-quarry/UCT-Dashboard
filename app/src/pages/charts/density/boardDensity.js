// Widget settings for the /charts board — how much room widget chrome takes (headers, second rows,
// search, column headers, footers) versus content, and how the widgets look (rows, frame).
// Chosen in Chart settings → Widgets (also reached from a chart's right-click "Widget settings").
//
// ONE authority: SETTINGS below is what the section offers, what `resolveDensity` accepts, and what
// `densityAttrs` stamps on the board. The CSS (`boardDensity.css`) reads the stamped `data-dn-*`
// attributes; widgets mark their chrome with `data-chrome="…"` hooks.
// Stored as the `charts_density` preference (JSON), written with the merge writer.
import { MARGIN_Y } from '../rowHeight'

/** Groups, in the order the section shows them. */
export const GROUPS = [
  { id: 'headers', label: 'Headers and controls' },
  { id: 'rows', label: 'Rows and text' },
  { id: 'charts', label: 'Charts' },
  { id: 'frame', label: 'Frame' },
]

/** Each setting: its group and its options in order (first = the product's standard look). */
export const SETTINGS = [
  { id: 'header', group: 'headers', label: 'Widget header', hint: 'The row with the widget’s tabs and window buttons',
    options: [['standard', 'Standard'], ['roomy', 'Roomy'], ['compact', 'Compact'], ['tight', 'Tight'], ['hover', 'Show on hover']] },
  { id: 'headerIcon', group: 'headers', label: 'Widget icon', hint: 'The small icon at the left of the header',
    options: [['standard', 'Show'], ['hidden', 'Hide']] },
  { id: 'subrow', group: 'headers', label: 'Second row', hint: 'Periods, Close / Open, a tabbed widget’s controls',
    options: [['standard', 'Standard'], ['compact', 'Compact'], ['tight', 'Tight'], ['hover', 'Show on hover']] },
  { id: 'search', group: 'headers', label: 'Search and pickers', hint: 'Search boxes and set pickers inside widgets',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hidden', 'Hidden']] },
  { id: 'colhead', group: 'headers', label: 'Column headers', hint: '“Theme … 1D”, list column names',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hidden', 'Hidden']] },
  { id: 'footer', group: 'headers', label: 'Footers', hint: 'Counts, “Updated …”, refresh',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hidden', 'Hidden']] },

  { id: 'rows', group: 'rows', label: 'Row height', hint: 'Rows in lists, themes and scans',
    options: [['standard', 'Standard'], ['relaxed', 'Relaxed'], ['compact', 'Compact'], ['dense', 'Dense']] },
  { id: 'text', group: 'rows', label: 'Text size', hint: 'Text inside widgets (charts keep theirs)',
    options: [['standard', 'Standard'], ['small', 'Small'], ['large', 'Large']] },
  { id: 'numbers', group: 'rows', label: 'Numbers', hint: 'Even-width digits line prices up in columns',
    options: [['standard', 'Standard'], ['mono', 'Even width']] },
  { id: 'logos', group: 'rows', label: 'Logos', hint: 'Company logos beside tickers',
    options: [['standard', 'Standard'], ['small', 'Small'], ['hidden', 'Hidden']] },
  { id: 'dividers', group: 'rows', label: 'Row lines', hint: 'Hairlines between rows',
    options: [['standard', 'Show'], ['none', 'Hide']] },
  { id: 'stripes', group: 'rows', label: 'Row stripes', hint: 'Every other row a shade lighter',
    options: [['standard', 'Off'], ['on', 'On']] },

  { id: 'chartHead', group: 'charts', label: 'Chart header', hint: 'Ticker, timeframe and session row on top of each chart',
    options: [['standard', 'Standard'], ['compact', 'Compact'], ['hover', 'Show on hover']] },
  { id: 'chartTools', group: 'charts', label: 'Drawing tools', hint: 'The tool row drawn over the top of the candles',
    options: [['standard', 'Show'], ['hover', 'Show on hover'], ['hidden', 'Hide']] },
  { id: 'legend', group: 'charts', label: 'Legend', hint: 'Price line plus each moving average and study',
    options: [['standard', 'Full'], ['price', 'Price only'], ['hidden', 'Hide']] },
  { id: 'rangeBar', group: 'charts', label: 'Range buttons', hint: '3M · 6M · YTD · 1Y · 5Y at the bottom of a chart',
    options: [['standard', 'Show'], ['hover', 'Show on hover'], ['hidden', 'Hide']] },

  { id: 'gap', group: 'frame', label: 'Space between widgets', hint: 'The gutter around each widget',
    options: [['standard', 'Standard'], ['roomy', 'Roomy'], ['tight', 'Tight'], ['hairline', 'Hairline']] },
  { id: 'corners', group: 'frame', label: 'Corners', hint: 'Widget corner shape',
    options: [['standard', 'Rounded'], ['soft', 'Soft'], ['square', 'Square']] },
  { id: 'borders', group: 'frame', label: 'Borders', hint: 'The outline around each widget',
    options: [['standard', 'Standard'], ['subtle', 'Subtle'], ['none', 'None']] },
  { id: 'shadows', group: 'frame', label: 'Shadows', hint: 'The soft shadow under each widget',
    options: [['standard', 'On'], ['none', 'Off']] },
]

const BY_ID = Object.fromEntries(SETTINGS.map(s => [s.id, s]))

/** The product's standard look: every setting at its first option. */
export const DEFAULT_DENSITY = Object.freeze(Object.fromEntries(SETTINGS.map(s => [s.id, s.options[0][0]])))

/** Ready-made looks, roomiest to densest. Each names only what it changes; the rest stay standard. */
export const PRESETS = [
  { id: 'standard', label: 'Standard', blurb: 'The UCT look as it ships.', values: {} },
  { id: 'presentation', label: 'Presentation', blurb: 'Large and calm. Search and footers out of the way.',
    values: { header: 'roomy', rows: 'relaxed', text: 'large', search: 'hidden', footer: 'hidden', gap: 'roomy', borders: 'subtle', chartTools: 'hover', rangeBar: 'hover' } },
  { id: 'bigscreen', label: 'Big screen', blurb: 'Larger text and roomy rows for big monitors.',
    values: { header: 'roomy', rows: 'relaxed', text: 'large', gap: 'roomy' } },
  { id: 'comfortable', label: 'Comfortable', blurb: 'More air between rows and widgets.',
    values: { header: 'roomy', rows: 'relaxed', gap: 'roomy' } },
  { id: 'balanced', label: 'Balanced', blurb: 'Slimmer headers and footers, rows untouched.',
    values: { header: 'compact', search: 'slim', footer: 'slim' } },
  { id: 'compact', label: 'Compact', blurb: 'Every row a little shorter, nothing hidden.',
    values: { header: 'compact', subrow: 'compact', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'compact', gap: 'tight', chartHead: 'compact' } },
  { id: 'snug', label: 'Snug', blurb: 'Compact, with smaller text and logos.',
    values: { header: 'compact', subrow: 'compact', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'compact', text: 'small', logos: 'small', gap: 'tight', chartHead: 'compact' } },
  { id: 'focus', label: 'Focus', blurb: 'Controls appear when you point at a widget.',
    values: { header: 'hover', subrow: 'compact', search: 'hover', colhead: 'slim', footer: 'hover', gap: 'tight', chartTools: 'hover', rangeBar: 'hover' } },
  { id: 'clean', label: 'Clean', blurb: 'Focus, without row lines, shadows or heavy borders.',
    values: { header: 'hover', subrow: 'compact', search: 'hover', colhead: 'slim', footer: 'hover', dividers: 'none', borders: 'subtle', shadows: 'none', gap: 'tight', chartTools: 'hover', legend: 'price', rangeBar: 'hover' } },
  { id: 'minimal', label: 'Minimal', blurb: 'Just the data. The rest shows on hover.',
    values: { header: 'hover', headerIcon: 'hidden', subrow: 'hover', search: 'hidden', colhead: 'hidden', footer: 'hidden', logos: 'hidden', dividers: 'none', borders: 'none', shadows: 'none', corners: 'soft', gap: 'tight', chartHead: 'compact', chartTools: 'hover', legend: 'price', rangeBar: 'hidden' } },
  { id: 'maxrows', label: 'Max rows', blurb: 'The most rows in small widgets, controls on hover.',
    values: { header: 'tight', subrow: 'tight', search: 'hover', colhead: 'hidden', footer: 'hover', rows: 'compact', logos: 'small', gap: 'tight', chartHead: 'compact', chartTools: 'hover', rangeBar: 'hover' } },
  { id: 'dense', label: 'Dense', blurb: 'Tight rows and small text, nothing hidden.',
    values: { header: 'tight', subrow: 'tight', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'dense', text: 'small', logos: 'small', gap: 'tight', chartHead: 'compact' } },
  { id: 'terminal', label: 'Terminal', blurb: 'Dense, square, edge to edge, even-width numbers.',
    values: { header: 'tight', subrow: 'tight', search: 'hidden', colhead: 'hidden', footer: 'hidden', rows: 'dense', text: 'small', numbers: 'mono', logos: 'hidden', dividers: 'none', gap: 'hairline', corners: 'square', borders: 'subtle', shadows: 'none', chartHead: 'compact', chartTools: 'hover', legend: 'price', rangeBar: 'hidden' } },
  { id: 'datawall', label: 'Data wall', blurb: 'Striped dense rows that tile into one surface.',
    values: { header: 'tight', headerIcon: 'hidden', subrow: 'tight', search: 'hidden', colhead: 'slim', footer: 'hidden', rows: 'dense', numbers: 'mono', dividers: 'none', stripes: 'on', gap: 'hairline', corners: 'square', shadows: 'none', chartHead: 'compact', chartTools: 'hover', rangeBar: 'hover' } },
]

export function presetValues(id) {
  const p = PRESETS.find(x => x.id === id)
  return p ? { ...DEFAULT_DENSITY, ...p.values } : { ...DEFAULT_DENSITY }
}

/** Which preset a set of values is exactly (null = the member's own mix). */
export function matchPreset(d) {
  const hit = PRESETS.find(p => SETTINGS.every(s => presetValues(p.id)[s.id] === d[s.id]))
  return hit ? hit.id : null
}

function validOnly(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const s of SETTINGS) {
    const v = raw[s.id]
    if (typeof v === 'string' && s.options.some(([o]) => o === v)) out[s.id] = v
  }
  return out
}

/** Stored value (JSON string, object, or junk) -> a complete, valid density. Never throws. */
export function resolveDensity(stored) {
  let raw = stored
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { raw = null } }
  return { ...DEFAULT_DENSITY, ...validOnly(raw) }
}

/** What to store: only the settings that differ from standard ({} = standard). */
export function densityDiff(d) {
  const diff = {}
  for (const s of SETTINGS) if (d[s.id] && d[s.id] !== DEFAULT_DENSITY[s.id]) diff[s.id] = d[s.id]
  return diff
}

/** The merge updater for `setPrefMerged('charts_density', …)`: `change` (some or all settings)
 *  laid over what the server holds, so two tabs changing different settings both keep theirs. */
export function mergeDensity(change) {
  return (stored) => densityDiff({ ...resolveDensity(stored), ...validOnly(change) })
}

/** data-dn-* attributes for the board root. Standard settings stamp nothing (the CSS's default). */
export function densityAttrs(d) {
  const attrs = {}
  for (const s of SETTINGS) {
    if (d[s.id] !== DEFAULT_DENSITY[s.id]) attrs[`data-dn-${s.id}`] = d[s.id]
  }
  return attrs
}

/** The board's gutter in px for a density (merged boards stay 0 — merge owns that look). */
export const GAP_PX = { standard: MARGIN_Y, roomy: 10, tight: 3, hairline: 1 }
export function gapFor(d, merged) {
  if (merged) return 0
  return GAP_PX[d?.gap] ?? GAP_PX.standard
}

export function optionLabel(id, value) {
  const s = BY_ID[id]
  return s?.options.find(([v]) => v === value)?.[1] ?? value
}

/** Groups a single widget can override (Widget settings → a widget → Layout). Frame and Charts stay board-wide. */
export const WIDGET_OVERRIDE_GROUPS = ['headers', 'rows']
export const WIDGET_OVERRIDE_SETTINGS = SETTINGS.filter(s => WIDGET_OVERRIDE_GROUPS.includes(s.group))

/** A widget's own overrides, cleaned: only known keys with a known value ("Follow board" = absent). */
export function resolveWidgetDensity(own) {
  if (!own || typeof own !== 'object') return {}
  const out = {}
  for (const s of WIDGET_OVERRIDE_SETTINGS) {
    const v = own[s.id]
    if (v != null && s.options.some(([o]) => o === v)) out[s.id] = v
  }
  return out
}

/** data-dn-* attributes for one widget's frame. Unlike the board's, a standard value IS stamped:
 *  it is how a widget says "standard here" on a board that is not. */
export function widgetDensityAttrs(own) {
  const attrs = {}
  for (const [k, v] of Object.entries(resolveWidgetDensity(own))) attrs[`data-dn-${k}`] = v
  return attrs
}
