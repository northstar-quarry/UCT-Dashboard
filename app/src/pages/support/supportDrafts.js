// Half-written words on the Support page: the new message's topic, subject and words, and the reply being written
// to each conversation. Kept on this device through All reports, Back, a refresh and a closed tab.
//
// The report panel's drafts (components/help/reportDraft.js) live in memory only. These are on the disk, because a
// refresh and a closed tab are exactly what they have to survive, so the rules say what is kept and for whom:
// ⛔ WORDS ONLY. Never a picture, never a file's name, never the page details a send collects.
// ⛔ ONE MEMBER'S. Stored with its owner's id and read back only for that id. Anyone else finds nothing, and their
//    arrival deletes it. A sign-out deletes it: this module hears it once it has loaded, and
//    hooks/useSupportUnread.js (always loaded) does the same for a sign-out on a page that never opened Support.
// ⛔ NOT KEPT FOR GOOD. Gone when sent, gone when the box is emptied, and gone DRAFT_MAX_AGE_MS after it was last
//    typed in. A session that ran out is not a sign-out: the words stay, so "sign in again, then press Send" is true.
// ⛔ NOTHING IS LOST AND NOTHING GOES TWICE when the page goes away in the middle of a send (a refresh, a closed
//    tab, a dropped connection). The words stay kept until it is KNOWN they were stored. Beside them is kept what the
//    send was: for a reply, the words that went out and the message they came after, so the conversation itself says
//    whether they arrived; for a new message, the id it went out under, so the same words go out under the same id
//    and the server stores them once.
import { SUPPORT_MESSAGE_MAX, SUPPORT_SUBJECT_MAX } from '../../lib/supportLimits'

/** One fixed name, a module constant, so tools/persistence_census.mjs can read it. */
export const SUPPORT_DRAFTS_STORE_NAME = 'uct.support.drafts.v1'
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Replies kept at once. One more, and the one typed in longest ago goes. */
export const REPLY_DRAFTS_MAX = 20
/** context/AuthContext.jsx fires this on the window as a member signs out. It may not import this file (the page's
 *  lazy chunk), so the name is spelled in both; supportDrafts.test.js holds it equal to the report panel's. */
export const SIGNED_OUT_EVENT = 'uct:signed-out'

const TOPIC_MAX = 40
/** The id a new message goes out under (the server's own rule for one: api/routers/auth.py, _REPORT_TOKEN). */
const SEND_ID = /^[A-Za-z0-9_-]{16,64}$/
/** A send still marked as on its way after this long was not stored: the conversation would show it by now. */
export const SENDING_SETTLES_MS = 60 * 1000
const known = (id) => id != null && id !== ''
const words = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
const recent = (at, now) => typeof at === 'number' && now - at < DRAFT_MAX_AGE_MS

/** Everything kept here, gone: a sign-out, or another member on this browser. */
export function forgetSupportDrafts() {
  try { localStorage.removeItem(SUPPORT_DRAFTS_STORE_NAME) } catch { /* storage blocked: nothing was kept either */ }
}

function save(state) {
  try {
    if (!state.form && Object.keys(state.replies).length === 0) localStorage.removeItem(SUPPORT_DRAFTS_STORE_NAME)
    else localStorage.setItem(SUPPORT_DRAFTS_STORE_NAME, JSON.stringify(state))
  } catch { /* full or blocked: the words are still in the box */ }
}

/** This member's kept words, { v, owner, form, replies }. Another member's, and anything unreadable, is deleted on
 *  sight; words past their age are dropped, on the disk too. */
function load(memberId, now) {
  const mine = { v: 1, owner: String(memberId), form: null, replies: {} }
  let kept = null
  try {
    const raw = localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)
    if (!raw) return mine
    kept = JSON.parse(raw)
  } catch { kept = null }
  if (!kept || typeof kept !== 'object' || kept.v !== 1 || kept.owner !== mine.owner) {
    forgetSupportDrafts()
    return mine
  }
  let dropped = false
  const form = kept.form
  if (form && typeof form === 'object') {
    if (recent(form.at, now)) {
      mine.form = {
        category: words(form.category, TOPIC_MAX), subject: words(form.subject, SUPPORT_SUBJECT_MAX),
        message: words(form.message, SUPPORT_MESSAGE_MAX), at: form.at,
      }
      const sent = form.sent
      if (sent && typeof sent === 'object' && typeof sent.sendId === 'string' && SEND_ID.test(sent.sendId)) {
        mine.form.sent = {
          subject: words(sent.subject, SUPPORT_SUBJECT_MAX + 16), message: words(sent.message, SUPPORT_MESSAGE_MAX), sendId: sent.sendId,
        }
      }
    } else dropped = true
  }
  const replies = kept.replies && typeof kept.replies === 'object' ? kept.replies : {}
  for (const id of Object.keys(replies)) {
    const one = replies[id]
    if (one && typeof one.text === 'string' && one.text.trim() && recent(one.at, now)) {
      mine.replies[id] = { text: words(one.text, SUPPORT_MESSAGE_MAX), at: one.at }
      const out = one.sending
      if (out && typeof out === 'object' && typeof out.words === 'string' && out.words.trim() && typeof out.at === 'number') {
        mine.replies[id].sending = {
          words: words(out.words, SUPPORT_MESSAGE_MAX), at: out.at, after: out.after == null ? null : String(out.after).slice(0, 64),
        }
      }
    } else dropped = true
  }
  if (dropped) save(mine)
  return mine
}

/** The new message this member was writing, { category, subject, message }, or null. */
export function formDraft(memberId, now = Date.now()) {
  if (!known(memberId)) return null
  const form = load(memberId, now).form
  return form ? { category: form.category, subject: form.subject, message: form.message } : null
}

/** Keep the new message as it is typed. No subject and no message is nothing to keep (a topic alone is not a draft),
 *  and takes away what was kept. Words that have not changed are not written again, so their age is not renewed. */
export function keepFormDraft(memberId, draft, now = Date.now()) {
  if (!known(memberId)) return
  const state = load(memberId, now)
  const category = words(draft?.category, TOPIC_MAX)
  const subject = words(draft?.subject, SUPPORT_SUBJECT_MAX)
  const message = words(draft?.message, SUPPORT_MESSAGE_MAX)
  const had = state.form
  if (!subject.trim() && !message.trim()) {
    if (!had) return
    state.form = null
  } else {
    if (had && had.category === category && had.subject === subject && had.message === message) return
    state.form = { category, subject, message, at: now, ...(had?.sent ? { sent: had.sent } : null) }
  }
  save(state)
}

/** The id the kept new message last went out under, with the exact words it stood for: { subject, message, sendId },
 *  or null. A send of the same words uses it again, so the server stores them once. */
export function formSendId(memberId, now = Date.now()) {
  if (!known(memberId)) return null
  return load(memberId, now).form?.sent || null
}

/** Remember the id a new message is going out under. Kept with the words; gone with them. */
export function keepFormSendId(memberId, sent, now = Date.now()) {
  if (!known(memberId) || !sent || !SEND_ID.test(String(sent.sendId || ''))) return
  const state = load(memberId, now)
  if (!state.form) return
  state.form.sent = {
    subject: words(sent.subject, SUPPORT_SUBJECT_MAX + 16), message: words(sent.message, SUPPORT_MESSAGE_MAX), sendId: sent.sendId,
  }
  save(state)
}

/** The reply this member was writing to one conversation ('' when none). */
export function replyDraft(memberId, conversationId, now = Date.now()) {
  if (!known(memberId) || !known(conversationId)) return ''
  return load(memberId, now).replies[String(conversationId)]?.text || ''
}

/** Keep a reply as it is typed; an empty box takes away what was kept for that conversation. */
export function keepReplyDraft(memberId, conversationId, text, now = Date.now()) {
  if (!known(memberId) || !known(conversationId)) return
  const state = load(memberId, now)
  const id = String(conversationId)
  const had = state.replies[id]
  const kept = words(text, SUPPORT_MESSAGE_MAX)
  if (!kept.trim()) {
    if (!had) return
    delete state.replies[id]
  } else {
    if (had && had.text === kept) return
    state.replies[id] = { text: kept, at: now, ...(had?.sending ? { sending: had.sending } : null) }
    const ids = Object.keys(state.replies).sort((a, b) => state.replies[a].at - state.replies[b].at)
    for (const old of ids.slice(0, Math.max(0, ids.length - REPLY_DRAFTS_MAX))) delete state.replies[old]
  }
  save(state)
}

/** A reply has just been pressed: `sentWords` are on their way, after the message `after` (the newest one the
 *  conversation showed, or null). The kept words stay as they are. A reply with no words (a picture alone) is not
 *  marked: there are no words to lose or to send twice. */
export function markReplySending(memberId, conversationId, sentWords, after = null, now = Date.now()) {
  if (!known(memberId) || !known(conversationId)) return
  const out = words(sentWords, SUPPORT_MESSAGE_MAX)
  if (!out.trim()) return
  const state = load(memberId, now)
  const id = String(conversationId)
  const had = state.replies[id]
  state.replies[id] = {
    text: had?.text || out, at: had?.at || now,
    sending: { words: out, at: now, after: after == null ? null : String(after).slice(0, 64) },
  }
  save(state)
}

/** The reply that was on its way when this was last known: { words, at, after }, or null. */
export function replySending(memberId, conversationId, now = Date.now()) {
  if (!known(memberId) || !known(conversationId)) return null
  return load(memberId, now).replies[String(conversationId)]?.sending || null
}

/** How the send ended is known (or it is too old to matter): the mark goes, the kept words stay as they are. */
export function clearReplySending(memberId, conversationId, now = Date.now()) {
  if (!known(memberId) || !known(conversationId)) return
  const state = load(memberId, now)
  const one = state.replies[String(conversationId)]
  if (!one?.sending) return
  delete one.sending
  save(state)
}

if (typeof window !== 'undefined') window.addEventListener(SIGNED_OUT_EVENT, forgetSupportDrafts)
