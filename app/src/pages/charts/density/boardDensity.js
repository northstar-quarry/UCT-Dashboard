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

/** The board look (Widget settings): every setting but the chart ones. Those four live in Chart settings →
 *  Header & legend (owner 12-09: "the chart stuff should be in the chart settings menu"), so a look, a saved
 *  look or a look reset never moves them, and changing them never turns a look into "Your own mix". */
export const LOOK_SETTINGS = SETTINGS.filter(s => s.group !== 'charts')
export const CHART_SETTINGS = SETTINGS.filter(s => s.group === 'charts')
/** Only the look's settings of a density (what a look card, a saved look or a look reset sends). */
export function lookOnly(d) {
  return Object.fromEntries(LOOK_SETTINGS.map(s => [s.id, d?.[s.id] ?? DEFAULT_DENSITY[s.id]]))
}

/** Ready-made looks, roomiest to densest. Each names only what it changes; the rest stay standard.
 *  ⚰️ 14 → 8 (owner audit 12-08): Big screen (Comfortable + large text), Balanced (barely apart from Standard),
 *  Snug (Compact + small text), Focus (Clean on screen), Max rows (Dense again) and Minimal (hid the column
 *  headers, so numbers had no labels) are gone. A board still on one of their mixes keeps every value; it just
 *  reads "Your own mix" now, and can be saved under a name (Your looks, below). No look hides column headers. */
// No ready-made look hides a control for good (owner 12-09: "no buttons missing"), and only Clean folds anything ABOVE the
// rows (its header and search, owner 12-09); the other looks keep their search row, as one folding at the top moves
// every row ~40px under the pointer. Footers fold
// (at the bottom no row moves). Hidden / Show on hover for search stay Customize choices.
export const PRESETS = [
  { id: 'standard', label: 'Standard', blurb: 'The UCT look as it ships.', values: {} },
  { id: 'comfortable', label: 'Comfortable', blurb: 'More air between rows and widgets.',
    values: { header: 'roomy', rows: 'relaxed', gap: 'roomy' } },
  { id: 'presentation', label: 'Presentation', blurb: 'Large and calm. Footers out of the way.',
    values: { header: 'roomy', rows: 'relaxed', text: 'large', search: 'slim', footer: 'hover', gap: 'roomy', borders: 'subtle' } },
  { id: 'compact', label: 'Compact', blurb: 'Every row a little shorter, nothing hidden.',
    values: { header: 'compact', subrow: 'compact', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'compact', gap: 'tight' } },
  { id: 'clean', label: 'Clean', blurb: 'Controls show on hover. No row lines or shadows.',
    values: { header: 'hover', subrow: 'compact', search: 'hover', colhead: 'slim', footer: 'hover', dividers: 'none', borders: 'subtle', shadows: 'none', gap: 'tight' } },
  { id: 'dense', label: 'Dense', blurb: 'Tight rows and small text, nothing hidden.',
    values: { header: 'tight', subrow: 'tight', search: 'slim', colhead: 'slim', footer: 'slim', rows: 'dense', text: 'small', logos: 'small', gap: 'tight' } },
  { id: 'terminal', label: 'Terminal', blurb: 'Dense, square, edge to edge, even-width numbers.',
    values: { header: 'tight', subrow: 'tight', search: 'slim', colhead: 'slim', footer: 'hover', rows: 'dense', text: 'small', numbers: 'mono', logos: 'hidden', dividers: 'none', gap: 'hairline', corners: 'square', borders: 'subtle', shadows: 'none' } },
  { id: 'datawall', label: 'Data wall', blurb: 'Striped dense rows that tile into one surface.',
    values: { header: 'tight', headerIcon: 'hidden', subrow: 'tight', search: 'slim', colhead: 'slim', footer: 'hover', rows: 'dense', numbers: 'mono', dividers: 'none', stripes: 'on', gap: 'hairline', corners: 'square', shadows: 'none' } },
]

export function presetValues(id) {
  const p = PRESETS.find(x => x.id === id)
  return lookOnly(p ? { ...DEFAULT_DENSITY, ...p.values } : DEFAULT_DENSITY)   // the chart settings are never part of a look
}

/** The ready-made look a mix is closest to, and how many settings differ from it (ties go to the earlier look, so
 *  Standard wins a tie). Owner QA 12-09: Clean plus one change read "8 changes from Standard"; it now reads
 *  "Clean + 1 change". */
export function nearestLook(d) {
  let best = null
  for (const p of PRESETS) {
    const v = presetValues(p.id)
    const changes = LOOK_SETTINGS.filter(st => v[st.id] !== (d?.[st.id] ?? DEFAULT_DENSITY[st.id])).length
    if (!best || changes < best.changes) best = { id: p.id, label: p.label, changes }
  }
  return best
}
/** The Custom row's line: "Clean + 1 change". */
export function customBlurb(d) {
  const n = nearestLook(d)
  return `${n.label} + ${n.changes} change${n.changes === 1 ? '' : 's'}`
}

/** Which preset a set of values is exactly (null = the member's own mix). The chart settings are not compared. */
export function matchPreset(d) {
  const hit = PRESETS.find(p => LOOK_SETTINGS.every(s => presetValues(p.id)[s.id] === d[s.id]))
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
 *  laid over what the server holds, so two tabs changing different settings both keep theirs.
 *  The member's saved looks ride along untouched (they live in the same preference, `looks`). */
export function mergeDensity(change) {
  return (stored) => withLooks(densityDiff({ ...resolveDensity(stored), ...validOnly(change) }), savedLooksOf(stored), stored)
}

// ── Your looks (owner audit 12-08: "Save my mix as a look") ─────────────────────────────────────────
// A member's own named mixes, kept in the SAME `charts_density` preference under `looks`, so they need no
// new preference key (the server's allow-list) and sync like the board look itself. `resolveDensity` reads
// settings only, so the extra key never reaches the board.
export const MAX_SAVED_LOOKS = 8
export const SAVED_LOOK_NAME_MAX = 28

function rawOf(stored) {
  if (typeof stored === 'string') { try { return JSON.parse(stored) } catch { return null } }
  return stored && typeof stored === 'object' ? stored : null
}

/** The saved looks in a stored preference: `[{ id, name, values }]`, cleaned, at most MAX_SAVED_LOOKS. Never throws. */
export function savedLooksOf(stored) {
  const list = rawOf(stored)?.looks
  if (!Array.isArray(list)) return []
  const out = []
  for (const l of list) {
    if (!l || typeof l.id !== 'string' || typeof l.name !== 'string') continue
    const name = l.name.trim().slice(0, SAVED_LOOK_NAME_MAX)
    if (!name || out.some(o => o.id === l.id)) continue
    out.push({ id: l.id.slice(0, 40), name, values: densityDiff(lookOnly({ ...DEFAULT_DENSITY, ...validOnly(l.values) })) })
    if (out.length >= MAX_SAVED_LOOKS) break
  }
  return out
}

// The extras that ride in the same preference: the saved looks, and the UCT theme last picked for every widget.
function withLooks(diff, looks, stored) {
  const out = looks.length ? { ...diff, looks } : diff
  const theme = boardThemeOf(stored)
  return theme ? { ...out, theme } : out
}

/** Updater: save the current mix under `name` (a name already used is replaced, so saving again updates it). */
export function saveLook(name, density, id = `look_${Date.now().toString(36)}`) {
  return (stored) => {
    const clean = String(name || '').trim().slice(0, SAVED_LOOK_NAME_MAX)
    const looks = savedLooksOf(stored)
    if (!clean) return withLooks(densityDiff(resolveDensity(stored)), looks, stored)
    const same = looks.find(l => l.name.toLowerCase() === clean.toLowerCase())
    const entry = { id: same?.id || id, name: clean, values: densityDiff(lookOnly(density)) }
    const next = same ? looks.map(l => (l.id === same.id ? entry : l)) : [...looks, entry].slice(-MAX_SAVED_LOOKS)
    return withLooks(densityDiff(resolveDensity(stored)), next, stored)
  }
}

/** Updater: delete one saved look (the board's current look is not changed). */
export function deleteLook(id) {
  return (stored) => withLooks(densityDiff(resolveDensity(stored)), savedLooksOf(stored).filter(l => l.id !== id), stored)
}

/** A saved look's complete values (what applying it sends). */
export function savedLookValues(look) {
  return lookOnly({ ...DEFAULT_DENSITY, ...validOnly(look?.values) })
}

/** The saved look a density is exactly (null = none), checked only when no ready-made look matches. */
export function matchSavedLook(d, looks) {
  return looks.find(l => LOOK_SETTINGS.every(s => savedLookValues(l)[s.id] === d[s.id]))?.id ?? null
}

/** data-dn-* attributes for the board root. Standard settings stamp nothing (the CSS's default). */
export function densityAttrs(d) {
  const attrs = {}
  for (const s of SETTINGS) {
    if (d[s.id] !== DEFAULT_DENSITY[s.id]) attrs[`data-dn-${s.id.toLowerCase()}`] = d[s.id]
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
  for (const [k, v] of Object.entries(resolveWidgetDensity(own))) attrs[`data-dn-${k.toLowerCase()}`] = v
  return attrs
}

// ── Board → Colors: the UCT theme last put on every widget ──────────────────────────────────────────
/** The UCT theme last put on every widget from Board → Colors: `{ id, name }` or null. Never throws. */
export function boardThemeOf(stored) {
  const t = rawOf(stored)?.theme
  if (!t || typeof t.id !== 'string' || typeof t.name !== 'string') return null
  return { id: t.id.slice(0, 60), name: t.name.trim().slice(0, 60) }
}

/** Updater: remember (or, with null, forget) the board's UCT theme; the look and the saved looks stay. */
export function setBoardTheme(theme) {
  return (stored) => {
    const base = withLooks(densityDiff(resolveDensity(stored)), savedLooksOf(stored), null)
    const t = theme && typeof theme.id === 'string' ? { id: theme.id.slice(0, 60), name: String(theme.name || theme.id).slice(0, 60) } : null
    return t ? { ...base, theme: t } : base
  }
}
