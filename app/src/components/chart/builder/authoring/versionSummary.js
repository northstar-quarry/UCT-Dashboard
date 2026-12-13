// app/src/components/chart/builder/authoring/versionSummary.js
//
// ⭐ VERSION HISTORY AND UNDO (2026-12-12) — ONE LINE PER SAVED VERSION: what that save changed.
//
// Each version is compared with the version saved before it (`versionDiff`, the Compare view's own words), and the
// first thing that moved is said, with how many more there were. A restore says which version it brought back
// (`restored_from`, served by `GET /{id}/history`), a deletion says so, and the first version says it was created.
// Pure; computed in the browser from the documents the history already served.

import { versionDiff } from './versionDiff'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

export const CREATED = 'Created'
export const DELETED = 'Deleted'
export const NO_CHANGE = 'Saved with no changes'
export const EARLIER = 'Saved (the version before it is no longer listed)'

const restoredWords = (k) => `Restored version ${k}`

/** Everything one diff found, in the order a member reads it, each as a short phrase. */
function phrases(diff) {
  const out = []
  for (const n of diff.outputsAdded) out.push(`Added ${n}`)
  for (const n of diff.outputsRemoved) out.push(`Removed ${n}`)
  for (const s of diff.settings) out.push(`${s.what}: ${s.from} -> ${s.to}`)
  for (const l of diff.looks) out.push(`${l.what}: ${l.from} -> ${l.to}`)
  if (diff.script) out.push(`Script: ${diff.script.added} line${diff.script.added === 1 ? '' : 's'} added, ${diff.script.removed} removed`)
  for (const o of diff.other) out.push(String(o).replace(/\.$/, ''))
  return out
}

/** One line for a version against the one saved before it (`prevDef` null: none is known). */
export function changeLine(prevDef, def) {
  if (!isObj(def)) return DELETED
  if (!isObj(prevDef)) return CREATED
  let diff
  try { diff = versionDiff(prevDef, def) } catch { return 'Changed' }
  if (diff.same) return NO_CHANGE
  const said = phrases(diff)
  if (!said.length) return 'Changed'
  return said.length === 1 ? said[0] : `${said[0]} (+${said.length - 1} more)`
}

/**
 * The history's rows, NEWEST FIRST, each with its one line. `versions` is `fetchDefinitionHistory`'s list (oldest
 * first). `olderVersions` > 0 means the oldest listed version had a predecessor that is no longer listed.
 * @returns {{version, at, label, deleted, restoredFrom, def, change, current}[]}
 */
export function historyRows(versions, { olderVersions = 0 } = {}) {
  const list = (Array.isArray(versions) ? versions : []).filter((v) => isObj(v) && Number.isInteger(v.version))
    .slice().sort((a, b) => a.version - b.version)
  const rows = []
  let prev = null
  list.forEach((v, i) => {
    const deleted = v.deleted_at != null || !isObj(v.definition)
    const def = deleted ? null : v.definition
    const restoredFrom = Number.isInteger(v.restored_from) ? v.restored_from : null
    let change
    if (deleted) change = DELETED
    else if (restoredFrom !== null) change = restoredWords(restoredFrom)
    else if (i === 0 && (v.version === 1 || !olderVersions)) change = CREATED
    else if (!prev) change = EARLIER
    else change = changeLine(prev, def)
    rows.push({
      version: v.version,
      at: Number.isFinite(Number(v.created_at)) ? Number(v.created_at) : null,
      label: typeof v.label === 'string' && v.label.trim() ? v.label.trim() : null,
      deleted,
      restoredFrom,
      def,
      change,
      current: false,
    })
    if (def) prev = def
  })
  if (rows.length) rows[rows.length - 1].current = !rows[rows.length - 1].deleted
  return rows.reverse()
}

/** "12 Dec 2026, 14:05" in the member's own locale; '' when unknown. */
export function whenWords(at) {
  if (!Number.isFinite(at) || at <= 0) return ''
  return new Date(at * 1000).toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}
