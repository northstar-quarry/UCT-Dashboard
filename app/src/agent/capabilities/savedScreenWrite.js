// SC-5 (scan inventory S8, "build me a screen … call it Swing"): CREATING a saved screen, with the write READ BACK.
//
// Called by savedScreens.js's commit for a `create` patch (screener.saveAs, screener.duplicateSaved) at Apply, never before.
// The POST body is exactly {name, spec}. Then the member's list is read back from the server and the new row must hold
// exactly the definition sent (key order ignored); otherwise the member is told, in a sentence, what is true:
//   * the POST got no answer, or a gateway answer (502/503/504: the edge can time out AFTER the app wrote) → it MAY have
//     been saved: `unreverted` (no Undo offered, nothing claimed either way);
//   * the POST was answered OK and the read-back failed → it WAS saved, unconfirmed. When the POST's own answer is the row
//     (its id, the name and exactly the definition sent) that row is what Undo deletes (owner live test 12-05: "saved" with
//     no way back); without that answer: `unreverted`;
//   * the read-back holds no such row, or a different definition → not saved as proposed: `unreverted`.
//   * any other 5xx (500 included: the app commits the row BEFORE it reads it back for the answer) → the list is read
//     back: exactly ONE row with that name and exactly the definition sent → saved after the error, and Undo deletes that
//     id (commit refused the name right before the POST, so the row is this write's); two or more → `unreverted`; that name with
//     a different definition → it MAY have been saved (another edit, or a partial save), `unreverted`; no such name →
//     failed, as the route says; the read-back failing too → it MAY have been saved, `unreverted`.
// A 4xx (402 included) is the app's own clean refusal: nothing was written, said as the route says it.
// ⛔ Never "saved" without the read-back agreeing, and never "nothing changed" when the write may have landed.
import { loadSaved, savedScreensNow } from './screener'

const ROUTE = '/api/screener/saved-screens'
const GATEWAY = new Set([502, 503, 504])
const quote = (n) => `“${n}”`

/** One definition, one text: key order never makes two equal definitions differ. Pure. */
export const canonicalSpec = (v) => JSON.stringify(v ?? null, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x))

export const CREATE_MAYBE = (name) => `${quote(name)} may have been saved — I lost the connection before UCT confirmed it. Open your screens in the Screener to check.`
export const CREATE_UNCONFIRMED = (name) => `${quote(name)} was saved, but I couldn't read it back to confirm it. Open it in the Screener to check.`
export const CREATE_SAVED_AFTER_ERROR = (name) => `${quote(name)} was saved — UCT answered with an error after saving it, so I won't offer Undo for it. Open your screens in the Screener to check it.`
export const CREATE_MAYBE_DIFFERENT = (name) => `${quote(name)} may have been saved — UCT answered with an error, and your screens now hold a ${quote(name)} with a different definition than the one I sent (another edit, or a partial save), so I won't offer Undo for it. Open it in the Screener to check.`
// the same two outcomes when the new row's id IS known: said as the receipt, and the member's Undo deletes that id
export const CREATE_UNCONFIRMED_UNDOABLE = (name) => `${quote(name)} was saved, but I couldn't read your screens back to double-check it. Open it in the Screener to check, or say “undo” to delete it.`
export const CREATE_SAVED_AFTER_ERROR_UNDOABLE = (name) => `${quote(name)} was saved, though UCT answered with an error after saving it. Open it in the Screener to check, or say “undo” to delete it.`
export const CREATE_NOT_AS_PROPOSED =(name) => `${quote(name)} didn't save as proposed: the Screener holds a different definition than the one I sent, so I won't offer Undo for it. Open it in the Screener to check.`

// a sentence the member reads as it is (runtime: `complete` → said once, never wrapped in "failed (…)"). Every one of them
// already says what this write left behind (`saysKept`): the runtime adds no "earlier changes" sentence when there were none
const said = (message, extra = {}) => Object.assign(new Error(message), { complete: true, saysKept: true }, extra)

/** POST {name, spec}, then read the list back: `{ id }`, `{ id, note }` (saved, unconfirmed, still undoable: `note` is the
 *  member's sentence), or a thrown sentence (see the header). */
export async function createWithReadBack({ name, spec }) {
  let r
  try {
    r = await fetch(ROUTE, { credentials: 'include', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, spec }) })
  } catch { throw said(CREATE_MAYBE(name), { unreverted: true }) }
  if (GATEWAY.has(r.status)) throw said(CREATE_MAYBE(name), { unreverted: true })
  if (!r.ok) {
    const b = await r.json().catch(() => ({}))
    const failed = new Error(r.status === 402 ? 'saved screens need a paid plan' : (typeof b.detail === 'string' ? b.detail : `Saving the screen failed (${r.status})`))
    // AUDIT-1 F1: a 5xx can come AFTER the app committed the row (saved_screens.py commits, then reads it back for the
    // answer). So it is read back like a gateway answer: the row with that name AND exactly the definition sent → saved,
    // unconfirmed (no Undo); no such row → failed, as the route said; the read-back failing too → it MAY have been saved.
    if (r.status >= 500) {
      let back
      try { back = await loadSaved({ force: true }) } catch { throw said(CREATE_MAYBE(name), { unreverted: true }) }
      const named = (back?.saved || []).filter(x => x.name === name)
      const same = named.filter(x => canonicalSpec(x.spec) === canonicalSpec(spec))
      if (same.length === 1 && same[0].id != null) return { id: String(same[0].id), note: CREATE_SAVED_AFTER_ERROR_UNDOABLE(name) }
      if (same.length) throw said(CREATE_SAVED_AFTER_ERROR(name), { unreverted: true })
      // AUDIT-2 NIT: that name with ANOTHER definition. savedScreens.commit re-read the list and refused a name already
      // in use right before this POST, so the row came after it (this write, partly, or another edit): MAY have been saved
      if (named.length) throw said(CREATE_MAYBE_DIFFERENT(name), { unreverted: true })
    }
    throw failed
  }
  // a 2xx whose body does not parse is not a failure: the read-back below finds the row by name and decides
  let row = null
  try { row = await r.json() } catch { row = null }
  let back
  try { back = await loadSaved({ force: true }) } catch {
    // the POST answered with the row itself (saved_screens.py commits, then reads it back for the answer): that id is the
    // new screen. It is noted in the list as read (the read-back failed), so the receipt and its Undo see it
    if (row?.id != null && row.name === name && canonicalSpec(row.spec) === canonicalSpec(spec)) {
      const lib = savedScreensNow()
      if (lib && !(lib.saved || []).some(x => String(x.id) === String(row.id))) lib.saved = [...(lib.saved || []), { id: String(row.id), name, spec: row.spec, kind: 'yours' }]
      return { id: String(row.id), note: CREATE_UNCONFIRMED_UNDOABLE(name) }
    }
    throw said(CREATE_UNCONFIRMED(name), { unreverted: true })
  }
  const saved = back?.saved || []
  const now = row?.id != null ? saved.find(x => String(x.id) === String(row.id)) : saved.find(x => x.name === name)
  if (!now || now.name !== name || canonicalSpec(now.spec) !== canonicalSpec(spec)) throw said(CREATE_NOT_AS_PROPOSED(name), { unreverted: true })
  return { id: String(now.id) }
}
