// app/src/components/chart/builder/comments/barCommentsDoor.js
//
// ⭐ H13 — COMMENTS ON A BAR OF A SHARED INDICATOR: the browser's door to the thread
// (`/api/user-definitions/{defId}/comments`, `api/services/definition_bar_comments.py`), and the words a fix from a
// comment is asked with. The server decides who may read and write the thread from the caller's own definition:
// the author, and members holding a copy of it while its share link is on. Nothing here names a member.

import { failureDetail, readSuccessBody } from '../../../../lib/responseBody'

const base = (defId) => `/api/user-definitions/${encodeURIComponent(defId)}/comments`

// ⛔ (TERM-033, 2026-12-02) A SUCCESS WHOSE BODY CANNOT BE READ IS NOT AN EMPTY THREAD. Before, `r.json().catch(() => null)`
// answered `null`, and the thread drew as one with no comments. A read now throws (the thread shows its error); a write the
// server accepted (its status) answers `WRITE_BODY_UNREAD`, and the caller's reload reads the truth.
export const WRITE_BODY_UNREAD = Object.freeze({ bodyUnread: true })

async function refused(r) {
  throw new Error((await failureDetail(r)) || 'That did not go through. Try again.')
}

async function asJson(r) {
  if (!r.ok) return refused(r)
  const got = await readSuccessBody(r)
  if (!got.ok) throw new Error('The thread could not be read. Try again.')
  return got.body
}

async function afterWrite(r) {
  if (!r.ok) return refused(r)
  const got = await readSuccessBody(r)
  return got.ok ? got.body : WRITE_BODY_UNREAD
}

/** The real door: `{list, add, remove}`, each a Promise of the server's body. */
export const commentsDoor = {
  list: (defId, barTime) => fetch(`${base(defId)}?bar=${encodeURIComponent(barTime)}`, { credentials: 'include' }).then(asJson),
  add: (defId, barTime, body) => fetch(base(defId), {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ barTime, body }),
  }).then(afterWrite),
  remove: (defId, id) => fetch(`${base(defId)}/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }).then(afterWrite),
}

export const MAX_COMMENT_CHARS = 1000

/** Who wrote a comment, as the member reads it (never a name or an id). */
export function byWords(by) {
  if (by === 'you') return 'You'
  if (by === 'author') return 'The author'
  return 'A member'
}

/** What the author's assistant is asked, for a fix from one comment. The author reads it in the box and sends it;
 *  what comes back is a proposal, applied only when the author presses Apply. */
export function proposalText(barLabel, body) {
  const when = String(barLabel || '').trim()
  const said = String(body || '').trim().replace(/\s+/g, ' ')
  return `A comment on the bar of ${when} says: “${said}”. Propose a change to this indicator that fixes it.`
}
