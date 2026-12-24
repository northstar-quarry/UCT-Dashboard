// The report panel's drafts (Release 2 spec B3): per kind, the member's unsent words and the token their send will
// carry. In memory, in the panel's lazy chunk, for this page's life.
//
// ⛔ NEVER WRITTEN TO STORAGE: a report can name a position or a mistake, and unsent words do not belong on a disk.
// ⛔ ONE TOKEN PER DRAFT. The server answers a repeat of (member, token) with the first report, so a send that failed
//    on the way back, pressed again, is still one report. The token changes only when a draft is cleared: after a
//    successful send, or when another member takes the page (resetDrafts).
const drafts = new Map()   // kind -> { text, token }

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

/** 32 characters of [A-Za-z0-9_-] (the server takes 16 to 64). */
export function newToken() {
  const bytes = new Uint8Array(32)
  let random = false
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
      random = true
    }
  } catch { random = false }
  if (!random) for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  let out = ''
  for (const b of bytes) out += ALPHABET[b & 63]
  return out
}

function entry(kind) {
  let d = drafts.get(kind)
  if (!d) {
    d = { text: '', token: newToken() }
    drafts.set(kind, d)
  }
  return d
}

/** The draft for a kind: { text, token }, or null when nothing was written and nothing was sent. */
export function getDraft(kind) {
  const d = drafts.get(kind)
  return d ? { ...d } : null
}

/** Keep the member's words as they type. The token stays. */
export function setDraft(kind, text) {
  entry(kind).text = typeof text === 'string' ? text : ''
}

/** The token this kind's next send carries: the same one until the draft is cleared. */
export function draftToken(kind) {
  return entry(kind).token
}

/** After a successful send: the words and the token go, so the next report is a new one. */
export function clearDraft(kind) {
  drafts.delete(kind)
}

/** Another member is on the page (or nobody is): every draft goes. */
export function resetDrafts() {
  drafts.clear()
}
