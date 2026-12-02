// app/src/components/chart/indicatorPaletteModel.js
//
// ─── ⭐ THE SEARCH PALETTE'S ROWS (Ctrl/Cmd+K, 2026-12-02, Create Indicator UI part 2) ───────────────────
//
// Pure: everything the chart can find, as sections of rows, and the filter a keystroke applies. The palette component
// renders these; the WRITES stay where they always were (`toggledRow` for a catalogue row, `removeInstance` for a row
// on the chart, the house and members' tabs for their own adds), so this file owns no second door.
//
//   On this chart       every live instance, grouped by the pane it draws in (price chart, volume pane, its own pane)
//   My indicators       the member's own definitions: name and a one-line plain description
//   Shared by members   the members' library (when it answered)
//   UCT indicators      the house set
//   Standard            the shipped catalogue, by category in the Technical order
//
// A dot marks a row that is already on the chart. Typing filters every section at once, and a non-empty query also
// offers "Build '<query>' with Create Indicator".

import { catalogRows, userCatalogRows, BUILT_IN_ROWS, anyLabelFor } from './indicatorCatalog'
import { matches, rowVisibility } from './IndicatorLibraryDialog'
import { orderCategories } from './technicalCategories'
import { isInstanceTombstone } from './instanceShape'
import { hiddenLibraryIds, libraryRowFor } from './discoveryCatalog'
import { isCatalogRowOffered } from './engine/serverCompute'

export const PALETTE_TABS = Object.freeze([
  ['all', 'All'], ['indicators', 'Indicators'], ['templates', 'Templates'], ['drawings', 'Drawings'], ['actions', 'Actions'],
])

const norm = (s) => String(s || '').trim().toLowerCase()
const hit = (q, ...fields) => !q || fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q))

/** One sentence, short: the first sentence of a description, at most ~90 characters. */
export function oneLine(text, fallback = '') {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (!t) return fallback
  const first = (t.match(/^.*?[.!?](?=\s|$)/) || [t])[0]
  return first.length > 92 ? `${first.slice(0, 89).replace(/\s+\S*$/, '')}…` : first
}

const PANE_WORDS = Object.freeze({ price: 'Price chart', volume: 'Volume pane' })

/** A readable name for one instance: its indicator's name and its numbers ("Moving Average 9", "RSI 14"). */
export function instanceName(inst, registry) {
  const base = anyLabelFor(inst.defId, registry) || inst.defId
  const shown = inst.display && typeof inst.display.name === 'string' && inst.display.name.trim()
  if (shown) return shown
  const nums = Object.values(inst.inputs || {}).filter((v) => typeof v === 'number' && Number.isFinite(v)).slice(0, 2)
  return nums.length ? `${base} ${nums.join(' ')}` : base
}

/** The instances on this chart, grouped by pane, in the order panes stack: price, volume, then each own pane. */
export function onChartGroups(settings, registry) {
  const list = (settings && Array.isArray(settings.indicatorInstances) ? settings.indicatorInstances : [])
    .filter((i) => i && i.instanceId && !isInstanceTombstone(i))
  const getDef = (id) => (registry && typeof registry.getDefinition === 'function' ? registry.getDefinition(id) : null)
  const groups = new Map()
  for (const inst of list) {
    const def = getDef(inst.defId)
    const target = (inst.placement && inst.placement.target) || (def && def.placement && def.placement.target) || 'pane'
    const name = instanceName(inst, registry)
    const key = target === 'pane' ? `pane:${inst.instanceId}` : target
    const label = PANE_WORDS[target] || `${name}, own pane`
    if (!groups.has(key)) groups.set(key, { key, label, rows: [] })
    groups.get(key).rows.push({
      kind: 'instance', id: `inst:${inst.instanceId}`, instanceId: inst.instanceId, defId: inst.defId, name,
      line: inst.hidden ? 'Hidden' : oneLine(def && def.meta && def.meta.description, ''), hidden: inst.hidden === true, on: true,
    })
  }
  const order = (k) => (k === 'price' ? 0 : k === 'volume' ? 1 : 2)
  return [...groups.values()].sort((a, b) => order(a.key) - order(b.key))
}

/** The shipped catalogue (plus the built-in rows), offered on this chart, as palette rows by category. */
export function standardGroups(settings, registry) {
  const hidden = hiddenLibraryIds(settings)
  const rows = [
    ...BUILT_IN_ROWS.filter((r) => !hidden.includes(r.id)).map((r) => libraryRowFor(r, settings)),
    ...catalogRows(registry).filter((r) => !hidden.includes(r.id) && isCatalogRowOffered(r, registry)),
  ]
  const by = new Map()
  for (const r of rows) {
    if (!by.has(r.category)) by.set(r.category, [])
    by.get(r.category).push({ kind: 'catalog', id: `cat:${r.id}`, row: r, name: r.name, line: oneLine(r.description, r.category),
      on: rowVisibility(r, settings).state === 'shown' })
  }
  return orderCategories([...by.keys()]).map((c) => ({ key: `cat:${c}`, label: c, rows: by.get(c) }))
}

/** The member's own indicators: the name and one plain line. */
export function mineRows(settings, registry) {
  return userCatalogRows(registry).map((r) => ({ kind: 'catalog', id: `mine:${r.id}`, row: r, name: r.name,
    line: oneLine(r.description, 'Your indicator'), on: rowVisibility(r, settings).state === 'shown' }))
}

export const houseRows = (items) => (Array.isArray(items) ? items : []).filter((it) => it && it.name)
  .map((it, i) => ({ kind: 'house', id: `house:${it.slug || i}`, name: it.name, line: oneLine(it.summary, 'UCT indicator'), item: it }))

export const sharedRows = (entries) => (Array.isArray(entries) ? entries : []).filter((e) => e && e.name)
  .map((e, i) => ({ kind: 'shared', id: `shared:${e.token || e.def_id || i}`, name: e.name, line: oneLine(e.description, 'Shared by a member'), entry: e }))

/** Does a palette row match the query? Catalogue rows by the library's own `matches` (name, short name, id, category, tags). */
export function rowMatches(row, q) {
  const n = norm(q)
  if (!n) return true
  if (row.kind === 'catalog') return matches(row.row, n) || hit(n, row.line)
  return hit(n, row.name, row.line)
}

/**
 * The sections to show for a tab and a query. Each section is `{key, label, rows}`; empty sections are dropped.
 * `extras`: `{house, shared, templates, drawings, actions, canBuild}` (each list already shaped as rows).
 */
export function paletteSections({ tab = 'all', query = '', settings = null, registry = null, extras = {} } = {}) {
  const q = norm(query)
  const keep = (rows) => rows.filter((r) => rowMatches(r, q))
  const out = []
  const indicators = tab === 'all' || tab === 'indicators'
  if (indicators) {
    if (q && extras.canBuild) {
      out.push({ key: 'build', label: 'Build it', rows: [{ kind: 'build', id: 'build', name: `Build “${String(query).trim()}” with Create Indicator`,
        line: 'Describe it in your own words; it draws on this chart as you talk.', text: String(query).trim() }] })
    }
    for (const g of onChartGroups(settings, registry)) out.push({ key: `on:${g.key}`, label: `On this chart · ${g.label}`, rows: keep(g.rows) })
    out.push({ key: 'mine', label: 'My indicators', rows: keep(mineRows(settings, registry)) })
    out.push({ key: 'shared', label: 'Shared by members', rows: keep(extras.shared || []) })
    out.push({ key: 'house', label: 'UCT indicators', rows: keep(extras.house || []) })
    for (const g of standardGroups(settings, registry)) out.push({ key: g.key, label: g.label, rows: keep(g.rows) })
  }
  if (tab === 'all' || tab === 'templates') out.push({ key: 'templates', label: 'Templates', rows: keep(extras.templates || []) })
  if (tab === 'all' || tab === 'drawings') out.push({ key: 'drawings', label: 'Drawings', rows: keep(extras.drawings || []) })
  if (tab === 'all' || tab === 'actions') out.push({ key: 'actions', label: 'Actions', rows: keep(extras.actions || []) })
  return out.filter((s) => s.rows.length)
}

/** The tabs this chart has: a tab with nothing behind it (no templates feature) is not shown. */
export function paletteTabs(extras = {}) {
  return PALETTE_TABS.filter(([key]) => (key === 'templates' ? !!extras.templatesEnabled
    : key === 'drawings' ? (extras.drawings || []).length > 0
      : key === 'actions' ? (extras.actions || []).length > 0 : true))
}
