// app/src/components/chart/engine/drawnTables.js
//
// ─── A MEMBER'S OWN CHOICE FOR ONE TABLE: HIDDEN, OR IN ANOTHER CORNER ──────────
//
// A table is the only drawn thing a member could not hide on its own or move: it stood where its
// author (a formula build, a Pine or a JavaScript script) put it, over candles and other tables.
//
// `presentation.tables[<where the author put it>] = { hidden: true } | { position: 'bottom_left' }`.
// ⭐ THE AUTHOR'S POSITION NAMES THE TABLE. Pine holds one table per position, so it is unique in an
// instance and stays the same from run to run; an object id is a creation counter and does not.
// ⭐ ONE SEAM: the render state on its way to the object layer, so every lane's tables answer to it and
// nothing is computed again. Absent means as drawn; no document or input is touched.

import { TABLE_ANCHORS } from './objectCanvas'

export const TABLE_PLACES = Object.freeze(Object.keys(TABLE_ANCHORS))

/** Where the author put a table: one of the nine, the renderer's own default otherwise. */
const homeOf = (t) => {
  const p = String((t && t.position) || '').replace(/^position\./, '')
  return TABLE_PLACES.includes(p) ? p : 'top_right'
}

/** What a member chose for the table the author put at `home`: `{hidden, position}` (null = as drawn). */
export function tableChoice(inst, home) {
  const e = inst && inst.presentation && inst.presentation.tables && inst.presentation.tables[home]
  return { hidden: !!e && e.hidden === true, position: e && TABLE_PLACES.includes(e.position) ? e.position : null }
}

/** The render state with the member's choices applied; the same object when there are none. */
export function withTablesPlaced(state, inst) {
  if (!state || !Array.isArray(state.tables) || !state.tables.length || !(inst && inst.presentation && inst.presentation.tables)) return state
  const tables = state.tables.flatMap((t) => {
    const c = tableChoice(inst, homeOf(t))
    return c.hidden ? [] : [c.position ? { ...t, position: c.position } : t]
  })
  return { ...state, tables }
}

/** The choices' part of a layer's signature: a change repaints, no choice leaves it as it was. */
export const tablesSig = (inst) => (inst && inst.presentation && inst.presentation.tables ? `|t:${JSON.stringify(inst.presentation.tables)}` : '')

// ─── WHICH TABLES AN INDICATOR DRAWS ──────────────────────────────────────────
// A script's tables exist only once it has run, so the settings panel reads what the chart drew last:
// session state, kept while the indicator is loading or its tables are hidden.
const drawn = new Map()
const listeners = new Set()
const NONE = Object.freeze([])

/** Record the tables one instance's picture holds, before the member's choices. */
export function noteTables(instanceId, state) {
  if (!instanceId || !state) return
  const homes = [...new Set((state.tables || []).filter((t) => (t.cells || []).length).map(homeOf))].sort()
  const was = drawn.get(instanceId) || NONE
  if (homes.join() === was.join()) return
  if (homes.length) drawn.set(instanceId, Object.freeze(homes))
  else drawn.delete(instanceId)
  for (const fn of [...listeners]) fn()
}
export const tablesDrawn = (instanceId) => drawn.get(instanceId) || NONE
export const subscribeTables = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
