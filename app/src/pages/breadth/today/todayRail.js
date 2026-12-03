/**
 * The Today rail's scoreboard setup (owner 2026-12-02): per saved layout,
 *
 *   mode   'linked' — one row per chart on the left, following every swap (the default)
 *          'custom' — the member's own list of measures, untied from the charts (still titled "Today's moves", tagged Custom)
 *   sort   'order'  — chart order (linked) / list order (custom)
 *          'move'   — biggest move first, in typical daily moves (the bars' own scale)
 *   items  the custom list: { id, universe? } (the panel shape without title / colors / settings)
 *
 * Storage (`RAIL_STORAGE_KEY`): { [layoutId]: rail }. Kept beside the layouts, not inside them, so the layouts'
 * stored shape (and every saved layout) is untouched; the layout actions move a layout's rail with it.
 * Pure: every function returns a new state.
 */
import { sanitizePanel } from './intradayPanels'
import { DEFAULT_MODULES, sanitizeModules } from './moduleStack'

export const RAIL_STORAGE_KEY = 'uct.breadth.today.rail.v1'
export const MAX_RAIL_ITEMS = 16
// `modules`: the breadth module stack under Today's moves (moduleStack.js, owner 2026-12-02)
export const DEFAULT_RAIL = Object.freeze({ mode: 'linked', sort: 'order', items: Object.freeze([]), modules: DEFAULT_MODULES })

/** One custom row, made safe: a known metric and a universe it is published on (via the panel sanitizer). */
export function sanitizeRailItem(raw) {
  const p = sanitizePanel(raw)
  if (!p) return null
  return p.universe ? { id: p.id, universe: p.universe } : { id: p.id }
}

export function sanitizeRail(raw) {
  if (!raw || typeof raw !== 'object') return DEFAULT_RAIL
  const mode = raw.mode === 'custom' ? 'custom' : 'linked'
  const sort = raw.sort === 'move' ? 'move' : 'order'
  const items = Array.isArray(raw.items) ? raw.items.map(sanitizeRailItem).filter(Boolean).slice(0, MAX_RAIL_ITEMS) : []
  return { mode, sort, items, modules: sanitizeModules(raw.modules) }
}

export function sanitizeRails(raw) {
  const out = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, r] of Object.entries(raw)) if (typeof id === 'string' && id) out[id] = sanitizeRail(r)
  }
  return out
}

export function loadRails(storage = globalThis.localStorage) {
  try { return sanitizeRails(JSON.parse(storage?.getItem(RAIL_STORAGE_KEY) ?? 'null')) } catch { return {} }
}
export function saveRails(state, storage = globalThis.localStorage) {
  try { storage?.setItem(RAIL_STORAGE_KEY, JSON.stringify(state)) } catch { /* storage full or blocked: in-memory only */ }
}

export const railOf = (s, id) => s[id] ?? DEFAULT_RAIL
export const setRail = (s, id, rail) => ({ ...s, [id]: sanitizeRail(rail) })

/** A layout was renamed / duplicated / deleted / saved as a new one: its rail goes with it. */
export function moveRail(s, from, to) {
  if (!s[from] || from === to) return s
  const out = { ...s, [to]: s[from] }
  delete out[from]
  return out
}
export const copyRail = (s, from, to) => (s[from] ? { ...s, [to]: s[from] } : s)
export function dropRail(s, id) {
  if (!s[id]) return s
  const out = { ...s }
  delete out[id]
  return out
}

/** Linked → custom the first time: the custom list starts as the charts' own measures (edit from there). */
export function toCustom(rail, panels) {
  const items = rail.items.length ? rail.items : panels.map(sanitizeRailItem).filter(Boolean).slice(0, MAX_RAIL_ITEMS)
  return { ...rail, mode: 'custom', items }
}

/** Rows in the chosen order: `entries` carry `m` (meterRow); biggest |move| first, unmeasured rows last. */
export function sortRows(entries, sort) {
  if (sort !== 'move') return entries
  const size = e => (e.m?.scale ? Math.abs(e.m.scale.days) : -1)
  return entries.map((e, i) => [e, i]).sort((a, b) => size(b[0]) - size(a[0]) || a[1] - b[1]).map(([e]) => e)
}
