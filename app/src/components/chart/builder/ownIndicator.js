// app/src/components/chart/builder/ownIndicator.js
//
// ⭐⭐ (2026-12-21) RENAME AND DELETE ONE OF THE MEMBER'S OWN SAVED INDICATORS, from where they are listed ("Your
// indicators"). Before this there was no rename outside a builder's name field, and Delete lived only in the formula
// builder's start view, where a failed delete said nothing. The full-list refusal ("Delete one under Your indicators")
// named a list that had no delete.
//
// WORDS. "Delete" removes the SAVED indicator (here). "Remove" takes one off THIS chart (the chip and the inspector).
// The two are never swapped.
//
// RENAME is the stored document saved again as its next version with only `meta.name` changed, through the one save
// door (`saveUserDefinition`), against the version that was read (`baseVersion`: a newer save elsewhere is refused, not
// overwritten).
// ⛔ ONLY THE NAME CHANGES. The save door drops a script document's engine stamp, marks it hand-edited and stores no
// script when a save sends none, so the row is read WITH its script and the script is sent back with it. A script
// document whose script cannot be sent back is NOT renamed (it would change more than its name), and says so.
import { saveUserDefinition, readUserDefinition, deleteUserDefinition } from '../../../hooks/useUserDefinitions'
import { engineStampOf } from '../engine/scriptEngineVersion'
import { isScriptDocument } from './memberPane/savedScriptUpgrade'
import { NAME_MAX } from './authoring/derivedName'

/** The store's own id shape: only a stored indicator can be renamed or deleted. */
const STORED_ID = /^u_[0-9a-f]{12}$/
export const isStoredIndicator = (defId) => typeof defId === 'string' && STORED_ID.test(defId)

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()

export const OWN_INDICATOR_WORDS = Object.freeze({
  rename: 'Rename',
  delete: 'Delete',
  keep: 'Keep',
  save: 'Save',
  cancel: 'Cancel',
  noName: 'Give it a name first.',
  longName: `Keep the name to ${NAME_MAX} characters or fewer.`,
  scriptNotKept: 'This indicator came from a script that is not kept with it, so it cannot be renamed here. It is unchanged.',
  changedElsewhere: 'It was not renamed: it was changed somewhere else since this list was read. Reopen the list and try again.',
})

/** What the confirm says before a delete: which indicator, and what goes with it. */
export function deleteAskLine(name) {
  const n = clean(name)
  return `Delete ${n || 'this indicator'}? It leaves Your indicators and stops drawing on every chart it is on.`
}

/** A delete that did not happen, in one line (the server's own reason when it gave one). */
export function notDeletedLine(res) {
  const why = clean(res && res.error)
  return why ? `It was not deleted. ${why}` : 'It was not deleted. Try again in a moment.'
}

/** A rename that did not happen, in one line. */
export function notRenamedLine(res) {
  if (res && res.conflict) return OWN_INDICATOR_WORDS.changedElsewhere
  const why = clean(res && res.error)
  return why ? `It was not renamed. ${why}` : 'It was not renamed. Try again in a moment.'
}

/**
 * Rename a stored indicator.
 * @returns {Promise<{ok: true, name: string, unchanged?: true} | {ok: false, error: string}>} `error` is the member's line
 */
export async function renameOwnIndicator(defId, name, deps = {}) {
  const next = clean(name)
  if (!isStoredIndicator(defId)) return { ok: false, error: notRenamedLine(null) }
  if (!next) return { ok: false, error: OWN_INDICATOR_WORDS.noName }
  if (next.length > NAME_MAX) return { ok: false, error: OWN_INDICATOR_WORDS.longName }
  const read = deps.read || readUserDefinition
  const save = deps.save || saveUserDefinition
  const got = await read(defId, { withSource: true })
  if (!got || !got.ok || !got.row || !isObj(got.row.definition)) return { ok: false, error: notRenamedLine(got) }
  const row = got.row
  const def = row.definition
  const meta = isObj(def.meta) ? def.meta : {}
  if (clean(meta.name) === next) return { ok: true, name: next, unchanged: true }
  const script = typeof row.pine_source === 'string' && row.pine_source.trim() ? row.pine_source : null
  // without its script the save door would also drop the stamp / mark it hand-edited / store no script
  if (!script && (row.has_pine_source === true || engineStampOf(def) !== null
    || (isScriptDocument(def) && meta.scriptEdited !== true))) {
    return { ok: false, error: OWN_INDICATOR_WORDS.scriptNotKept }
  }
  const options = {
    ...(Number.isInteger(row.version) ? { baseVersion: row.version } : {}),
    ...(row.repaint ? { previewAcked: true } : {}),
    ...(script ? { pineSource: script } : {}),
  }
  const res = await save({ ...def, meta: { ...meta, name: next } }, defId, null, options)
  if (!res || !res.ok) return { ok: false, error: notRenamedLine(res) }
  return { ok: true, name: next }
}

/**
 * Delete a stored indicator (the store keeps its versions; the list no longer holds it).
 * @returns {Promise<{ok: true} | {ok: false, error: string}>} `error` is the member's line
 */
export async function deleteOwnIndicator(defId, deps = {}) {
  if (!isStoredIndicator(defId)) return { ok: false, error: notDeletedLine(null) }
  const remove = deps.remove || deleteUserDefinition
  let res = null
  try { res = await remove(defId) } catch { res = null }
  return res && res.ok ? { ok: true } : { ok: false, error: notDeletedLine(res) }
}
