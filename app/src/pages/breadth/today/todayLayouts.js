/**
 * Today's saved layouts (owner 2026-12-01: "users can save presets, just like we can on the Market Monitor page").
 * The same model as the Monitor's column templates (useBreadthCustomize.js):
 *   - ONE built-in, "UCT Core" (stored id BUILTIN), = the default six charts. Never written.
 *   - Editing while UCT Core is active is a DRAFT ("UCT Core · edited"): Revert drops it, "Save as new…" turns it into
 *     the member's own layout. Switching away keeps the draft; coming back shows it.
 *   - The member's own layouts AUTOSAVE: every change while one is active is written to it.
 *
 * Storage (`LAYOUTS_STORAGE_KEY`): { active, layouts: { [name]: panel[] }, draft: panel[] | null }. A panel is the
 * stored shape (`sanitizePanel`); the working list keeps living under PANELS_STORAGE_KEY as before.
 * Pure: every function returns a new state.
 */
import { sanitizePanels, defaultPanels, isDefaultLayout } from './intradayPanels'

export const LAYOUTS_STORAGE_KEY = 'uct.breadth.today.layouts.v1'
export const BUILTIN = 'Default'
export const BUILTIN_LABEL = 'UCT Core'
export const LAYOUT_NAME_MAX = 40
export const layoutLabel = id => (id === BUILTIN ? BUILTIN_LABEL : id)

const RESERVED = [BUILTIN, BUILTIN_LABEL].map(s => s.toLowerCase())
export const EMPTY_LAYOUTS = Object.freeze({ active: BUILTIN, layouts: {}, draft: null })

/** null when `name` can be a new (or renamed) layout, else the reason in words. */
export function validateLayoutName(name, taken = []) {
  const t = String(name ?? '').trim()
  if (!t) return 'Name cannot be empty.'
  if (t.length > LAYOUT_NAME_MAX) return `Name must be ${LAYOUT_NAME_MAX} characters or fewer.`
  if (RESERVED.includes(t.toLowerCase())) return `"${t}" is the built-in layout.`
  if (taken.some(n => n.toLowerCase() === t.toLowerCase())) return 'A layout with that name already exists.'
  return null
}

/** A stored state made safe: known panels only, a valid active id, a draft only for the built-in. */
export function sanitizeLayouts(raw) {
  if (!raw || typeof raw !== 'object') return EMPTY_LAYOUTS
  const layouts = {}
  if (raw.layouts && typeof raw.layouts === 'object') {
    for (const [name, list] of Object.entries(raw.layouts)) {
      if (validateLayoutName(name, Object.keys(layouts)) || !Array.isArray(list)) continue
      layouts[name.trim()] = sanitizePanels(list)
    }
  }
  const active = typeof raw.active === 'string' && (raw.active === BUILTIN || layouts[raw.active]) ? raw.active : BUILTIN
  const draft = Array.isArray(raw.draft) && !isDefaultLayout(sanitizePanels(raw.draft)) ? sanitizePanels(raw.draft) : null
  return { active, layouts, draft }
}

export function loadLayouts(storage = globalThis.localStorage) {
  try { return sanitizeLayouts(JSON.parse(storage?.getItem(LAYOUTS_STORAGE_KEY) ?? 'null')) } catch { return EMPTY_LAYOUTS }
}
export function saveLayouts(state, storage = globalThis.localStorage) {
  try { storage?.setItem(LAYOUTS_STORAGE_KEY, JSON.stringify(state)) } catch { /* storage full or blocked: in-memory only */ }
}

/** The member's own layout names, alphabetical; the built-in first in `layoutIds`. */
export const ownLayoutNames = s => Object.keys(s.layouts).sort((a, b) => a.localeCompare(b))
export const layoutIds = s => [BUILTIN, ...ownLayoutNames(s)]

/** The working list changed (`panels`, stored shape): a draft of the built-in, or an autosave of the member's own. */
export function recordPanels(s, panels) {
  if (s.active === BUILTIN) return { ...s, draft: isDefaultLayout(panels) ? null : panels }
  return { ...s, layouts: { ...s.layouts, [s.active]: panels } }
}

/** The panels a layout shows when switched to (the built-in shows its draft when it has one). */
export function panelsOf(s, id) {
  if (id === BUILTIN) return s.draft ?? defaultPanels()
  return s.layouts[id] ?? defaultPanels()
}

export const switchLayout = (s, id) => (id === BUILTIN || s.layouts[id] ? { ...s, active: id } : s)

/** Save the working list as a new layout and make it active; the built-in's draft (now saved) is dropped. */
export function saveAsLayout(s, name, panels) {
  const t = String(name).trim()
  if (validateLayoutName(t, ownLayoutNames(s))) return s
  return { active: t, layouts: { ...s.layouts, [t]: panels }, draft: s.active === BUILTIN ? null : s.draft }
}

export function renameLayout(s, from, to) {
  const t = String(to).trim()
  if (!s.layouts[from] || validateLayoutName(t, ownLayoutNames(s).filter(n => n !== from))) return s
  const layouts = {}
  for (const [k, v] of Object.entries(s.layouts)) layouts[k === from ? t : k] = v
  return { ...s, layouts, active: s.active === from ? t : s.active }
}

/** "Name copy", "Name copy 2", … — a free name. */
export function copyName(s, base) {
  const taken = ownLayoutNames(s)
  for (let i = 1; ; i++) {
    const n = `${base.slice(0, LAYOUT_NAME_MAX - 8)} copy${i > 1 ? ` ${i}` : ''}`
    if (!validateLayoutName(n, taken)) return n
  }
}
export function duplicateLayout(s, id) {
  if (!s.layouts[id]) return s
  const n = copyName(s, id)
  return { ...s, layouts: { ...s.layouts, [n]: s.layouts[id] } }
}

export function deleteLayout(s, id) {
  if (!s.layouts[id]) return s
  const layouts = { ...s.layouts }
  delete layouts[id]
  return { ...s, layouts, active: s.active === id ? BUILTIN : s.active }
}

export const revertBuiltin = s => ({ ...s, draft: null })
