// Board density — the member's choice of how much room the /charts board gives to widget chrome
// (headers, second rows, search, column headers, footers) versus content (rows, charts).
//
// ONE authority: SETTINGS below is what the menu offers, what `resolveDensity` accepts, and what
// `densityAttrs` stamps on the board. The CSS (`boardDensity.css`) reads the stamped
// `data-dn-*` attributes; widgets mark their chrome with `data-chrome="…"` hooks.
// Stored as the `charts_density` preference (a JSON string, like `charts_merged`).
import { MARGIN_Y } from '../rowHeight'

/** Each setting: its options in order (first = the product's standard look). */
export const SETTINGS = [
  { id: 'header', label: 'Widget header', hint: 'The row with the widget’s tabs and window buttons',
    options: [['standard', 'Standard'], ['roomy', 'Roomy'], ['compact', 'Compact'], ['tight', 'Tight'], ['hover', 'Show on hover']] },
  { id: 'subrow', label: 'Second row', hint: 'Periods, Close / Open, a tabbed widget’s controls',
    options: [['standard', 'Standard'], ['compact', 'Compact'], ['tight', 'Tight'], ['hover', 'Show on hover']] },
  { id: 'search', label: 'Search and pickers', hint: 'Search boxes and set pickers inside widgets',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hidden', 'Hidden']] },
  { id: 'colhead', label: 'Column headers', hint: '“Theme … 1D”, list column names',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hidden', 'Hidden']] },
  { id: 'footer', label: 'Footers', hint: 'Counts, “Updated …”, refresh',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hover', 'Show on hover'], ['hidden', 'Hidden']] },
  { id: 'rows', label: 'Row height', hint: 'Rows in lists, themes and scans',
    options: [['standard', 'Standard'], ['relaxed', 'Relaxed'], ['compact', 'Compact'], ['dense', 'Dense']] },
  { id: 'text', label: 'Text size', hint: 'Text inside widgets',
    options: [['standard', 'Standard'], ['small', 'Small'], ['large', 'Large']] },
  { id: 'logos', label: 'Logos', hint: 'Company logos beside tickers',
    options: [['standard', 'Standard'], ['small', 'Small'], ['hidden', 'Hidden']] },
  { id: 'dividers', label: 'Row lines', hint: 'Hairlines between rows',
    options: [['standard', 'Standard'], ['none', 'None']] },
  { id: 'index', label: 'Theme index row', hint: '“Shipping Index · Equal weight” in an open theme',
    options: [['standard', 'Standard'], ['slim', 'Slim'], ['hidden', 'Hidden']] },
  { id: 'gap', label: 'Space between widgets', hint: 'The gutter around each widget',
    options: [['standard', 'Standard'], ['roomy', 'Roomy'], ['tight', 'Tight'], ['hairline', 'Hairline']] },
  { id: 'corners', label: 'Corners', hint: 'Widget corner shape',
    options: [['standard', 'Rounded'], ['soft', 'Soft'], ['square', 'Square']] },
]

const BY_ID = Object.fromEntries(SETTINGS.map(s => [s.id, s]))

/** The product's standard look: every setting at its first option. */
export const DEFAULT_DENSITY = Object.freeze(Object.fromEntries(SETTINGS.map(s => [s.id, s.options[0][0]])))

/** Ready-made looks. Each names only what it changes; the rest stay standard. */
export const PRESETS = [
  { id: 'standard', label: 'Standard', blurb: 'The UCT look as it ships.', values: {} },
  { id: 'comfortable', label: 'Comfortable', blurb: 'More air, larger text. For big screens.',
    values: { header: 'roomy', rows: 'relaxed', text: 'large', gap: 'roomy' } },
  { id: 'compact', label: 'Compact', blurb: 'Every row a little shorter, nothing hidden.',
    values: { header: 'compact', subrow: 'compact', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'compact', index: 'slim', gap: 'tight' } },
  { id: 'focus', label: 'Focus', blurb: 'Controls appear when you point at a widget.',
    values: { header: 'hover', subrow: 'compact', search: 'hover', colhead: 'slim', footer: 'hover', gap: 'tight' } },
  { id: 'maxrows', label: 'Max rows', blurb: 'The most rows in small widgets.',
    values: { header: 'tight', subrow: 'tight', search: 'hover', colhead: 'hidden', footer: 'hover', rows: 'compact', logos: 'small', index: 'hidden', gap: 'tight' } },
  { id: 'terminal', label: 'Terminal', blurb: 'Dense, square, edge to edge.',
    values: { header: 'tight', subrow: 'tight', search: 'hidden', colhead: 'hidden', footer: 'hidden', rows: 'dense', text: 'small', logos: 'hidden', dividers: 'none', index: 'hidden', gap: 'hairline', corners: 'square' } },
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

/** Stored value (JSON string, object, or junk) -> a complete, valid density. Never throws. */
export function resolveDensity(stored) {
  let raw = stored
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { raw = null } }
  const out = { ...DEFAULT_DENSITY }
  if (!raw || typeof raw !== 'object') return out
  for (const s of SETTINGS) {
    const v = raw[s.id]
    if (typeof v === 'string' && s.options.some(([o]) => o === v)) out[s.id] = v
  }
  return out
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
  return (stored) => densityDiff({ ...resolveDensity(stored), ...resolveChange(change) })
}
function resolveChange(change) {
  const out = {}
  for (const s of SETTINGS) {
    const v = change?.[s.id]
    if (typeof v === 'string' && s.options.some(([o]) => o === v)) out[s.id] = v
  }
  return out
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
