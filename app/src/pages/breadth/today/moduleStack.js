/**
 * The rail's module stack under "Today's moves" (owner 2026-12-02: "specifically market breadth … and signals").
 * Each module is breadth-only. The stack is the member's own: collapse, move, remove, add — saved per layout with the
 * rest of the rail (todayRail.js). Pure.
 */

/** Every module a member can add, in the gallery's order. */
export const MODULE_CATALOG = Object.freeze([
  { id: 'brief', title: 'Breadth summary', blurb: 'What breadth says today, against the indexes, in a few lines' },
  { id: 'lab', title: 'Breadth Lab', blurb: 'Ask anything about today’s breadth; keep any answer as a card' },
  { id: 'signals', title: 'Signals', blurb: 'What fired today, and what it takes for the closest ones to fire' },
  { id: 'streaks', title: 'Streaks & records', blurb: 'Runs and extremes today’s breadth just set' },
  { id: 'regime', title: 'Breadth regime', blurb: 'The last 30 sessions’ market phase, and how long this one has run' },
])
export const MODULE_BY_ID = Object.freeze(Object.fromEntries(MODULE_CATALOG.map(m => [m.id, m])))
/** (owner 2026-12-02: "for now let's get rid of signals, streaks and records, regime, and just put the brief")
 *  The modules a member can have today. The others stay built and parked: add an id back here to offer it. */
export const ACTIVE_MODULES = Object.freeze(new Set(['brief', 'lab']))   // + the Breadth Lab (owner 2026-12-04)

/** A new member's stack (owner 2026-12-02, "visual first"): the signal tiles and the regime ribbon. Streaks & records is
 *  one click away under + Add module. */
export const DEFAULT_MODULES = Object.freeze(['brief', 'lab'].map(id => Object.freeze({ id })))
/** Earlier defaults (same day): a stored stack still exactly one of these, untouched, takes the new default. */
const EARLIER_DEFAULTS = new Set(['signals,streaks,regime', 'signals,regime', 'brief,signals,regime', 'brief'])

/** A stored stack, made safe: known modules, each once, `collapsed` only when true. Not an array → the default. */
export function sanitizeModules(raw) {
  if (!Array.isArray(raw)) return DEFAULT_MODULES
  const seen = new Set()
  const out = []
  for (const m of raw) {
    const id = typeof m === 'string' ? m : m?.id
    if (!ACTIVE_MODULES.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push(m?.collapsed === true ? { id, collapsed: true } : { id })
  }
  // an earlier default, or a stack left with nothing once the parked modules are dropped, takes today's default
  if (!out.length || EARLIER_DEFAULTS.has(raw.map(m => (typeof m === 'string' ? m : m?.id)).join(','))) return DEFAULT_MODULES
  return out
}

export const toggleModule = (mods, id) => mods.map(m => (m.id !== id ? m : m.collapsed ? { id } : { id, collapsed: true }))
export const removeModule = (mods, id) => mods.filter(m => m.id !== id)
export const addModule = (mods, id) => (ACTIVE_MODULES.has(id) && !mods.some(m => m.id === id) ? [...mods, { id }] : mods)
export function moveModule(mods, id, by) {
  const i = mods.findIndex(m => m.id === id)
  const j = i + by
  if (i < 0 || j < 0 || j >= mods.length) return mods
  const out = [...mods]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}
/** The modules not in the stack (the "+ Add module" gallery). */
export const addable = mods => MODULE_CATALOG.filter(m => ACTIVE_MODULES.has(m.id) && !mods.some(x => x.id === m.id))
