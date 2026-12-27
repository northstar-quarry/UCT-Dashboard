// What the Support page and the report panel's conversations both need to read a member's own conversations
// (2026-12-26): one authority for each rule and each word, so the page and the panel can never say two things.
// Moved here from pages/Support.jsx, unchanged, when the panel learned to show a conversation; the page imports them.
// Pure but for the two functions that talk to the server, and no React: either chunk can hold it.

/** Closed is the one thing read from `status` itself (the filter, the reopen bar, the rating). */
export const isClosed = (t) => t?.status === 'resolved'

const URGENT_PREFIX = /^\[URGENT\]\s*/i
export function splitUrgent(subject) {
  const raw = subject || ''
  return URGENT_PREFIX.test(raw) ? { urgent: true, subject: raw.replace(URGENT_PREFIX, '') } : { urgent: false, subject: raw }
}

// ── "We replied": a per-ticket seen marker ────────────────────────────────
//
// A ticket whose last word is ours, newer than the last time this browser opened it, reads "New reply" in the list.
// The marker is the ticket's `updated_at` when it was last opened, kept per ticket in localStorage.
const SEEN_KEY = (id) => `uct.support.seen.${id}`
function readSeen(id) { try { return localStorage.getItem(SEEN_KEY(id)) || '' } catch { return '' } }
export function markSeen(id, stamp) { try { if (stamp) localStorage.setItem(SEEN_KEY(id), String(stamp)) } catch { /* private mode */ } }
export function hasNewReply(t) {
  // The server keeps it now (2026-12-10), so a reply read on the phone is not "new" on the desktop. The browser marker
  // is the fallback for an answer from an older server.
  if (t && t.unread != null) return Boolean(t.unread)
  return t?.last_sender === 'admin' && !!t.updated_at && String(t.updated_at) > readSeen(t.id)
}

// Split a message into its human body and any trailing ```diagnostics``` fence captured on ticket creation. Members
// read the words; the diagnostic block folds into "Diagnostic info" so it doesn't clutter the conversation.
export function extractDiagnostics(text) {
  if (!text) return { body: '', diag: null }
  const m = text.match(/^([\s\S]*?)\n*```diagnostics\n([\s\S]*?)\n```\s*$/)
  if (!m) return { body: text, diag: null }
  return { body: m[1].trim(), diag: m[2].trim() }
}

// ── A report's recording (2026-12-26) ───────────────────────────────────────────────────────────────────────────
//
// A report can carry one short recording of the tab. The server says where its file is; a conversation shows it under
// the report's first message (components/help/recording/ClipChip.jsx).
const RECORDING_ROUTE = '/api/auth/tickets/'

/** What the server said about a report's recording, as a conversation shows it: { id, url, seconds, hidden,
 *  messageId }, or null for none. ⛔ The address must be the server's own route for a report's file: anything else
 *  (another site, a page) is treated as no recording, so a strange answer never makes the page load it. */
export function recordingOf(said) {
  if (!said || typeof said !== 'object' || typeof said.url !== 'string' || !said.url.startsWith(RECORDING_ROUTE)) return null
  const seconds = Number(said.seconds)
  return {
    id: String(said.id || ''), url: said.url, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
    hidden: said.amounts_hidden === true, messageId: String(said.message_id || ''),
  }
}

/** Asks for a report's recording. null for none, and for an answer that did not come: the conversation shows
 *  without it, and never fails because of it. */
export function fetchRecording(ticketId) {
  return fetch(`${RECORDING_ROUTE}${encodeURIComponent(ticketId)}/recording`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => recordingOf(d?.recording))
    // no answer is "no recording" (the two-argument form: lib/swallowedFetch.census.test.js keeps the other idiom out)
    .then((clip) => clip, () => null)
}

/** The id of the message a recording is shown under: the one the server names when it is in the conversation,
 *  else the first (a report's recording always went with its first message). '' when there is nothing to place. */
export function recordingHolder(messages, recording) {
  if (!recording || !Array.isArray(messages) || messages.length === 0) return ''
  return messages.some((m) => m.id === recording.messageId) ? recording.messageId : messages[0].id
}

// Enter sends a reply only where there is a real keyboard; on a phone or tablet Enter is a new line.
export function hasFinePointer() {
  try { return window.matchMedia?.('(pointer: fine)')?.matches !== false } catch { return true }
}

// ── Screenshots for a new ticket or a reply ───────────────────────────────
//
// Files live in local state until the message they belong to exists, then upload one by one. The server re-checks
// type, size and count (api/services/support_attachments.py).
export const ACCEPTED_IMAGE_TYPES = 'image/jpeg,image/png,image/webp,image/gif'
/** Is this a picture the server stores? A dropped or pasted file is not held to the file picker's own list, so it is
 *  asked here: one of another kind (HEIC, SVG, BMP) would be sent with the message and then refused for good. */
export const isAcceptedPicture = (f) => ACCEPTED_IMAGE_TYPES.split(',').includes(String(f?.type || '').toLowerCase())
export const MAX_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

export const TOO_MANY_UPLOADS = 'Too many pictures this hour. Try again later.'
/** Why the server would not take a picture, for a refusal that trying again at once cannot change: its own sentence
 *  (too big, not an image it can read, the message is full), or the hourly limit. '' for a failure that may pass. */
export function pictureRefusal({ status, detail } = {}) {
  if (status === 429) return TOO_MANY_UPLOADS
  if ((status === 400 || status === 413) && typeof detail === 'string' && detail.trim()) return detail.trim()
  return ''
}

/** Upload picked files ([{ file }]) against one message, one by one. Resolves to the ones that did NOT go (the same
 *  entries it was handed), so a caller can keep them and try them again under the same message. `onRefused(entry,
 *  { status, detail })` is told about each one the server answered and did not take (not one the network lost). */
export async function uploadEach(ticketId, messageId, files, onRefused) {
  const failed = []
  for (const p of files) {
    const fd = new FormData()
    fd.append('file', p.file)
    try {
      const r = await fetch(`/api/auth/tickets/${ticketId}/messages/${messageId}/attachments`, { method: 'POST', body: fd })
      if (!r.ok) {
        failed.push(p)
        if (onRefused) {
          let detail = null
          try { detail = (await r.json())?.detail ?? null } catch { /* no body to read */ }
          onRefused(p, { status: r.status, detail })
        }
      }
    } catch { failed.push(p) }
  }
  return failed
}

/** The same, for a caller that only counts: resolves to how many failed. */
export async function uploadAll(ticketId, messageId, files) {
  return (await uploadEach(ticketId, messageId, files)).length
}

export function releaseAll(files) {
  files.forEach(p => { try { URL.revokeObjectURL(p.previewUrl) } catch { /* already released */ } })
}

// ── "Is it fixed for you?" (2026-12-26) ─────────────────────────────────────
//
// A report we closed as fixed asks its member one question, with two buttons. "Yes" is kept by the server
// (`fix_confirmed`), so neither the page nor the panel asks again; "Still wrong" is a reply, and a reply reopens it.
export const FIX_ASK = 'Is it fixed for you?'
export const FIX_YES = 'Yes, it’s fixed'
export const FIX_NO = 'Still wrong'
/** What "Still wrong" sends as the member's message: it reopens the report, and the team reads why it came back. */
export const STILL_WRONG_MESSAGE = 'It is still wrong.'
/** Said once "Still wrong" has reopened it, over the reply box. */
export const STILL_WRONG_NEXT = 'Reopened. Tell us what you still see.'
export const FIX_YES_FAILED = 'We couldn’t save that. Try again.'
/** Said to a screen reader once "Yes" is kept (the buttons that were pressed are gone). */
export const FIX_YES_HEARD = 'Thanks for confirming.'

/** Is the question still open: closed as fixed, and the server says the member has not said yes. A server that says
 *  nothing about it (one from before this question existed, during a release) is not asked on behalf of. */
export const asksIfFixed = (t) => isClosed(t) && t?.status_word === 'Fixed' && t?.fix_confirmed === false

/**
 * What is left in a reply box once `sent` has gone: the words typed while it was on its way. Nothing when the box
 * still holds exactly what was sent; what follows it when the member typed on; all of it when they changed it.
 */
export function restAfterSend(now, sent) {
  const box = typeof now === 'string' ? now : ''
  const gone = typeof sent === 'string' ? sent : ''
  if (box === gone) return ''
  return gone && box.startsWith(gone) ? box.slice(gone.length).replace(/^\s+/, '') : box
}

/** "Yes, it's fixed". Resolves true when the server kept it. */
export async function confirmFixed(ticketId) {
  try {
    const r = await fetch(`/api/auth/tickets/${ticketId}/fix-confirmed`, { method: 'POST' })
    return r.ok
  } catch { return false }
}

/** The quiet line under a report's row in the list. */
export function reportNote(t) {
  const word = t?.status_word
  if (word === 'Fixed') return t?.fix_confirmed === true ? '' : 'Tell us if it is still wrong.'
  if (word === 'Planned' || word === 'Not planned') return String(t?.status_note || '').trim()
  return ''
}

// ── Closing the loop ───────────────────────────────────────────────────────

/** The line over a closed conversation: who closed it, in the server's word when it was us, and how to say more. */
export function closedLine(ticket) {
  const word = ticket?.status_word
  if (ticket?.resolved_by === 'member') return 'You marked this solved. Still stuck? Reopen it, or just reply.'
  if (word === 'Fixed') return ticket?.fix_confirmed === true ? 'Fixed, and you confirmed it. Wrong again? Reply here.' : 'Fixed. Still wrong? Reply here.'
  if (word === 'Planned') return 'Planned. More to add? Reply here.'
  if (word === 'Not planned') return 'Not planned. More to add? Reply here.'
  return 'We closed this. Still stuck? Reopen it, or just reply.'
}

export const RATING_OPTIONS = [
  { value: 3, label: 'Great' },
  { value: 2, label: 'Okay' },
  { value: 1, label: 'Not good' },
]
