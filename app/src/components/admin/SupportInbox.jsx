/**
 * The Admin console's Support inbox (2026-12-10): member conversations and feedback, answered from one place.
 *
 * What a team member gets here, beside the thread itself:
 *   - who is waiting and for how long, oldest first, with a "Waiting" view and a search;
 *   - the member beside the conversation (plan, joined, their other conversations);
 *   - internal notes the member never sees, saved replies ({name} becomes the member's first name), screenshots inline,
 *     "Seen by member", and "Close as" (Fixed, Answered, and for an idea Planned or Not planned) in one step;
 *   - the measured first-reply time and what members rated us;
 *   - feedback that can be answered: a reply opens a conversation in the member's Support page and emails them.
 *
 * 2026-12-23: the open conversation lives in the URL (/admin?section=support&t=<ticket id>), so the morning digest and
 * the Discord notices can link straight to it; the card leads with who is waiting on us and the share of conversations
 * answered within one business day; and "Send today's digest now" posts the digest by hand. Feedback that needs no
 * answer (a thank-you, a note) is put aside with "No reply needed": until then it counts as new, here and in the digest.
 *
 * Release 2 (2026-12-23): every conversation has a number the member also sees (R-1042 here, "Report 1042" there), the
 * search finds it, the drawer shows what the report carried ("What was sent"), and closing says how it ended.
 *
 * Fix round 2 (2026-12-23): a number nobody loaded is asked of the server (the list is the 200 newest, and a member
 * can quote any number); "Closed" is the one name for a closed conversation; on a phone the tabs are one row that
 * scrolls sideways; and the "Close as" line sits under its row, in a line kept for it.
 *
 * Release 5 (2026-12-24): a report can be sent to the developers. The drawer carries the hand-off panel under "What
 * was sent" (HandoffPanel: send, take back, the steps, "Tell the reporter"), a row carries a small mark while its
 * report is with them ("With the developers" ... and, in gold, "Fixed, tell them"), and the "With developers" tab lists those.
 *
 * Release 4 (2026-12-24): a report about one chart bar carries that bar. "What was sent" has a "Bar" row (the sentence
 * the member read), and directly under that block sits "Check this bar" (BarCheck: read only, and it sends nothing).
 *
 * 2026-12-26: a report can carry one short recording of the member's tab. "What was sent" has a "Recording" row, and
 * the recording itself plays from under the report's first message (ClipChip), beside its picture.
 *
 * The finish (2026-12-26), from an audit of this inbox as the one owner uses it:
 *   - a list that did not load says so, with "Try again" (it used to read as an empty inbox). "Nobody is waiting on
 *     us" is said only after a read that worked; a refresh that fails keeps the list and adds one quiet line;
 *   - the words in the reply box are kept per conversation on this device (supportDrafts.js), so Escape or a stray
 *     click loses nothing, and a row with kept words carries "Draft";
 *   - the list and the count are read again every minute while the page is looked at (useVisibleRefresh.js), and a
 *     row the member wrote in since it was last opened here carries "New";
 *   - the search also asks the server, which reads the messages too; there is a Kind filter; urgent waits lead;
 *   - a conversation closes ONE way, "Close as", which says how it ended. The Status box moves an open one between
 *     Open and In progress, and reopens a closed one; it never closes;
 *   - the drawer keeps Tab inside it and the rows of tabs take the arrow keys (inboxKeys.js); times are SupportTime,
 *     with the exact date and time under each message;
 *   - a reply says which message it answers (seen_message_id): one that would close over words he has not read comes
 *     back, and the drawer says so; each of his replies says what happened to its email (ReplyEmailLine.jsx).
 * ⛔ Nothing here sends by itself. A draft is only kept; a reply, a close and an email sent again are each his press.
 *
 * 2026-12-27, from using the live site:
 *   - a reply to the member can carry pictures: pasted, dropped on the drawer, or chosen with "Add pictures" (up to
 *     five, 5 MB each, the member side's own rules and words). The reply is posted once, then each picture is
 *     uploaded under it. One that does not arrive is kept beside the box with "Try again", which uploads it to that
 *     same reply: the words are never sent twice. A note takes no picture (a member lists every picture of their
 *     conversation), and the kept draft stays words only;
 *   - a row whose conversation holds pictures carries a small paperclip and how many;
 *   - the open drawer holds the first-run stage (firstRunStage.js), so the one-time "Meet Compass" card waits and
 *     never sits on the reply box;
 *   - a reply's email is sent a moment after the reply is stored. The server now says "on its way" from the first
 *     read, and the drawer looks once more a moment later, so the line under the reply is there at once.
 */
import { Suspense, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import UIcon from '../ui/UIcon'
import Select from '../ui/Select'
import Textarea from '../ui/Textarea'
import SupportTime from '../ui/SupportTime'
import { AuthContext } from '../../context/AuthContext'
import { isAppVisible } from '../../lib/deskVisibility'
import { failureDetail } from '../../lib/responseBody'
import { parseServerTime } from '../../lib/serverTime'
import { exactTime, stampDate } from '../../lib/supportTime'
import {
  ACCEPTED_IMAGE_TYPES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, isAcceptedPicture, recordingHolder, recordingOf, releaseAll,
  pictureRefusal, uploadEach,
} from '../../lib/supportThread'
import {
  ADD_PICTURES, ADD_PICTURES_NAME, PICTURE_KIND_REFUSED, PICTURE_ONLY_WORDS, SIGNED_OUT_SEND, isSignedOut,
  picturesNotUploaded, tooManyPictures,
} from '../../lib/supportWords'
import { claimFirstRunStage } from '../firstRun/firstRunStage'
import { watchPictures } from '../help/pictureDrop'
import ClipChip from '../help/recording/ClipChip'
import BarCheck from './BarCheck'
import HandoffPanel from './HandoffPanel'
import ReplyEmailLine from './ReplyEmailLine'
import { FIX_DETAILS, WITH_DEVELOPERS_LABEL, fixDetailLine, handoffMark, isWithDevelopers } from './handoffCopy'
import { keepTabInside, tabListKeys } from './inboxKeys'
import { clearDraft, readDraft, saveDraft, useDraftIds } from './supportDrafts'
import useVisibleRefresh from './useVisibleRefresh'
import s from './SupportInbox.module.css'

// Release 6: two cards that read their own data, so the inbox only places them. Each is its own chunk and is
// fetched after the inbox has painted, so neither is paid for by the list the owner came for.
const DiscordReports = lazy(() => import('./DiscordReports'))
const WhatsNewEditor = lazy(() => import('./WhatsNewEditor'))
// 2026-12-26: the one-line notice members read in the Help menu, the report box and on the Support page.
const MemberNotice = lazy(() => import('./MemberNotice'))

// One name for one thing: the status the server calls `resolved` reads "Closed" everywhere here (the tab, the pill,
// the drawer's status box, "Closed by us.").
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', resolved: 'Closed' }
const PRIORITY_LABEL = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
// (bug reads "Problem": the word the Kind filter and the member's own Help menu use for it.)
const CATEGORY_LABEL = { bug: 'Problem', question: 'Question', account: 'Account', feature: 'Idea', other: 'Other', general: 'General' }
const RATING_LABEL = { 3: 'Great', 2: 'Okay', 1: 'Not good' }
const KIND_LABEL = { idea: 'Idea', bug: 'Something broken', praise: 'Praise', other: 'Other' }
// How a conversation ended. The member reads the same four words in "Your reports" (the server derives theirs).
const OUTCOME_LABEL = { fixed: 'Fixed', answered: 'Answered', planned: 'Planned', not_planned: 'Not planned' }
// These two say "no" or "later" to an idea: the member is owed a line, and it goes out as the reply.
const NEEDS_A_LINE = new Set(['planned', 'not_planned'])
const CLOSE_AS_HINT = 'Add one line. It is sent as your reply.'
const FILTERS = [
  { key: 'waiting', label: 'Waiting on us' },
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'resolved', label: STATUS_LABEL.resolved },
  // Not a status: the reports whose hand-off is queued, picked up, merged, or live and waiting on "Tell the reporter".
  { key: 'handoff', label: WITH_DEVELOPERS_LABEL },
]
// How long the typing has to pause before a number is asked of the server.
const LOOKUP_PAUSE_MS = 300
// ... and before the words in the box are. The server reads the messages too; the list on screen is narrowed at
// once, as it always was, and the server's answer only adds to it.
const SEARCH_PAUSE_MS = 300
const SEARCH_MAX = 100          // the server reads a search to its first 100 characters

// What a conversation is. The member chose it in the Help menu (Report a problem, Share an idea, Ask a question); one
// started from the Support page is a message.
const KINDS = [
  { key: 'problem', label: 'Problem' },
  { key: 'idea', label: 'Idea' },
  { key: 'question', label: 'Question' },
  { key: 'message', label: 'Message' },
]
const KIND_OF_CATEGORY = { bug: 'problem', feature: 'idea', question: 'question' }

// A list that did not load is said, never drawn as an empty inbox.
const LIST_FAILED = 'The inbox didn’t load.'
const LIST_SIGNED_OUT = 'You are signed out. Sign in again, then press Try again.'
const REFRESH_FAILED = 'The last refresh didn’t work.'
const REFRESH_SIGNED_OUT = 'You are signed out. Sign in again to see what is new.'
// The server's word for "the member wrote after the message your screen showed, and this press would close it".
const MEMBER_WROTE_AGAIN = 'member_wrote_again'
const WROTE_AGAIN = 'They wrote again while you were typing. Read their new message, then send.'
// The line under the reply box: what will happen to this reply's email, kept true.
const EMAIL_LINE = 'They get an email with a link.'
const NO_EMAIL_QUIET = 'No email for this one, because they were emailed a few minutes ago. They will see it in the app.'
const NO_EMAIL_BARE = 'Closing without a reply sends no email.'
const NO_EMAIL_ADDRESS = 'There is no email address for this member. They will see it in the app.'
const NOTE_LINE = 'Only the team sees this. Nothing is emailed.'
const DRAFT_KEPT = 'Kept as a draft on this device.'
const CLOSE_WITH_CLOSE_AS = 'To close it, use “Close as” under the reply box.'

// Ticket ids are UUIDs. `?t=` comes from a link, so anything else is treated as a conversation that does not exist.
const TICKET_ID = /^[A-Za-z0-9-]{1,64}$/
const DIGEST_FAILED = 'It didn’t send. Try again.'
const NOT_FOUND = Symbol('no such conversation')

/** "R-1042": the number the member reads as "Report 1042". Nothing for a row without one. */
export function refNo(no) {
  const n = Number(no)
  return Number.isInteger(n) && n > 0 ? `R-${n}` : ''
}

// A number as it is typed or quoted: "1042", "#1042", "R-1042", "r1042". Group 1 is the mark, group 2 the digits.
const NUMBER_FORM = /^(r-?|#)?\s*(\d+)$/

/** The number a search names: 1042 for "1042", "#1042", "R-1042" and "r1042". 0 for anything else. */
function askedNumber(q) {
  const m = NUMBER_FORM.exec(String(q || '').trim().toLowerCase())
  const n = m ? Number(m[2]) : 0
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

/**
 * Does this conversation match what was typed in the search box? "R-1042", "r-1042", "r1042" and "#1042" ask for a
 * number: the digits match the START of the conversation's number, and nothing else. Digits alone match the number or
 * the words (a subject can say "error 500"). Anything else matches the subject, the email or the name, as before.
 */
export function matchesSearch(t, q) {
  const term = String(q || '').trim().toLowerCase()
  if (!term) return true
  const form = NUMBER_FORM.exec(term)
  const inWords = () => `${t.subject} ${t.email || ''} ${t.display_name || ''}`.toLowerCase().includes(term)
  if (!form) return inWords()
  const byNumber = t.public_no != null && String(t.public_no).startsWith(form[2])
  return form[1] ? byNumber : byNumber || inWords()
}

/**
 * Scroll `strip` sideways, and only the strip, until `el` is inside it with `pad` px to spare. (scrollIntoView
 * would also scroll the page.) Nothing happens when the strip does not overflow or `el` is already in view.
 */
function revealInStrip(strip, el, pad = 8) {
  if (!strip || !el || strip.scrollWidth <= strip.clientWidth) return
  const box = strip.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  if (r.left < box.left) strip.scrollLeft -= box.left - r.left + pad
  else if (r.right > box.right) strip.scrollLeft += r.right - box.right + pad
}

const stampOf = (at) => {
  const n = Number(at)
  if (!Number.isFinite(n) || n <= 0) return ''
  try { return new Date(n * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) } catch { return '' }
}

// Why a report has no picture, when the member's device said why (context.client.shot). 'none' is "not offered, or
// not asked for": no row. 'page' and 'chosen' with no stored picture say nothing either (the upload did not arrive,
// or the member deleted it afterwards): the row never claims a picture the drawer cannot show.
const NO_PICTURE_LINE = new Map([
  ['removed', 'Removed by the member'],
  ['slow', 'Not attached: it took too long'],
  ['unavailable', 'Not available in their browser'],
])

/**
 * The "Picture" row of "What was sent" (Release 3). `picture` is the admin thread's `context.picture`: null, a stored
 * picture ({ id, url, amounts_hidden, source }) or one deleted by the 180-day rule ({ expired: true }). With no
 * picture, `shot` (what the member's device reported) says why, when it knows. '' is no row.
 */
export function pictureLine(picture, shot) {
  if (picture && typeof picture === 'object') {
    if (picture.expired) return 'Deleted after 180 days'
    if (picture.source === 'chosen') return 'Chosen by the member'
    return picture.amounts_hidden ? 'Attached, amounts hidden' : 'Attached, amounts showing'
  }
  return NO_PICTURE_LINE.get(shot) || ''
}

/**
 * The "Recording" row of "What was sent". `recording` is the admin thread's `context.recording`: null, a stored
 * recording ({ id, url, seconds, amounts_hidden, message_id }) or one deleted by the 180-day rule ({ expired: true }).
 * '' is no row.
 */
export function recordingLine(recording) {
  if (!recording || typeof recording !== 'object') return ''
  if (recording.expired) return 'Deleted after 180 days'
  const secs = Math.round(Number(recording.seconds) || 0)
  const parts = ['Attached']
  if (secs > 0) parts.push(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`)   // (0 is "the browser did not say")
  parts.push(recording.amounts_hidden ? 'amounts hidden' : 'amounts showing')
  return parts.join(', ')
}
// What the recording is called here: it is the member's, and the reader is the team.
const RECORDING_LABEL = 'Member’s recording'
const RECORDING_HINT = 'Recorded by the member and sent with this report.'

/** What a thumbnail under a message is called: the report's own picture is named for what it is. */
export function shotAlt(attachment, picture) {
  if (!picture?.id || attachment?.id !== picture.id) return 'Screenshot'
  return picture.source === 'chosen' ? 'Picture the member chose' : 'Picture of the page'
}

/**
 * "What was sent": the rows of a report's context, in reading order. `ctx` is the admin thread's `context`
 * ({ page_path, page_name, symbol, timeframe, build_id, client, server, picture, bar_line }); a part with nothing in it is left
 * out, and a value that is a list (recent pages, failed requests) comes back as an array, newest first.
 */
export function sentRows(ctx) {
  if (!ctx || typeof ctx !== 'object') return []
  const c = ctx.client && typeof ctx.client === 'object' ? ctx.client : {}
  const sv = ctx.server && typeof ctx.server === 'object' ? ctx.server : {}
  const rows = []
  const add = (label, value) => {
    if (value == null || value === '' || (Array.isArray(value) && value.length === 0)) return
    rows.push({ label, value })
  }
  const list = (v) => (Array.isArray(v) ? [...v].reverse() : [])
  const name = ctx.page_name || c.page?.name || ''
  const path = ctx.page_path || c.page?.path || ''
  add('Page', name && path ? `${name} (${path})` : name || path)
  add('Symbol', ctx.symbol || c.symbol)
  add('Timeframe', ctx.timeframe || c.timeframe)
  // Release 4: the server's sentence for the bar a report is about. The row is already named "Bar", so its lead word goes.
  add('Bar', typeof ctx.bar_line === 'string' ? ctx.bar_line.replace(/^Bar:\s*/, '') : '')
  add('Indicators', Array.isArray(c.indicators) ? c.indicators.join(', ') : '')
  add('Board', c.board)
  add('Picture', pictureLine(ctx.picture, c.shot))
  add('Recording', recordingLine(ctx.recording))
  const sc = c.screen
  add('Screen', sc?.w && sc?.h
    ? `${sc.w} × ${sc.h}${sc.dpr && sc.dpr !== 1 ? `, ${sc.dpr}x` : ''}${sc.touch ? ', touch' : ''}`
    : '')
  add('Build', ctx.build_id || c.build)
  add('Client', sv.client)
  add('Plan', sv.plan)
  add('Errors in 24 hours', sv.errors_24h != null ? String(sv.errors_24h) : '')
  add('Recent pages', list(c.trail).map(r => [r.path, stampOf(r.at)].filter(Boolean).join(' · ')))
  add('Failed requests', list(c.failed).map(r => [`${r.status || 'No answer'} ${r.path}`, stampOf(r.at)].filter(Boolean).join(' · ')))
  if (c.crash === true) add('Error screen', 'Sent from the error screen')
  add('Browser', sv.ua)
  return rows
}

/** "12m", "3h", "2d": how long since a server stamp. Nothing for no stamp or one that does not parse. */
export function waitedFor(stamp, now = Date.now()) {
  if (!stamp) return ''
  const t = parseServerTime(stamp).getTime()
  if (Number.isNaN(t)) return ''
  const min = Math.max(1, Math.round((now - t) / 60000))
  if (min < 60) return `${min}m`
  if (min < 48 * 60) return `${Math.round(min / 60)}h`
  return `${Math.round(min / 1440)}d`
}

/** A wait past a day reads late (the same line the Admin overview draws). */
export function isLongWait(stamp, now = Date.now()) {
  if (!stamp) return false
  const t = parseServerTime(stamp).getTime()
  return !Number.isNaN(t) && now - t > 24 * 3600e3
}

/** "Answered within one business day: 62% (8 of 13, last 90 days)". Nothing when the server has no number to give. */
export function onTimeLine(onTime) {
  if (!onTime || !onTime.total) return ''
  return `Answered within one business day: ${onTime.pct}% (${onTime.answered_in_time} of ${onTime.total}, last 90 days)`
}

/** What a sent digest says: only where it really went. Nothing when it reached neither place. */
export function digestResultLine(result) {
  const discord = Boolean(result?.discord)
  const phone = Number(result?.pushed) > 0
  // The server knows a notification was handed to the push service, not that a phone showed it: an admin with
  // notifications off gets none, so the line does not promise "your phone".
  if (discord && phone) return 'Posted to Discord, and sent as a notification to admin devices that have them on.'
  if (discord) return 'Posted to Discord. No notification went out.'
  if (phone) return 'Sent as a notification to admin devices that have them on. Not posted to Discord.'
  return ''
}

/** Median minutes as a sentence-sized number: "under an hour", "about 3 hours", "about 2 days". */
export function minutesLabel(m) {
  if (m == null) return '—'
  if (m < 60) return `${Math.max(1, Math.round(m))} min`
  if (m < 48 * 60) return `${(m / 60).toFixed(m < 600 ? 1 : 0).replace(/\.0$/, '')} h`
  return `${Math.round(m / 1440)} d`
}

/** Marked urgent: by the member ("[URGENT]" leads the subject) or by the team (the priority). */
export function isUrgent(t) {
  return t?.priority === 'urgent' || /^\s*\[URGENT\]/i.test(String(t?.subject || ''))
}

/** Waiting conversations first: the urgent ones, then the longest wait at the top; then the rest by last activity. */
export function sortForInbox(tickets) {
  return [...tickets].sort((a, b) => {
    const wa = a.waiting_since ? parseServerTime(a.waiting_since) : null
    const wb = b.waiting_since ? parseServerTime(b.waiting_since) : null
    if (wa != null && wb != null) {
      const ua = isUrgent(a)
      const ub = isUrgent(b)
      if (ua !== ub) return ua ? -1 : 1
      return wa - wb
    }
    if (wa != null) return -1
    if (wb != null) return 1
    return (parseServerTime(b.updated_at) || 0) - (parseServerTime(a.updated_at) || 0)
  })
}

/** What a row is: problem, idea, question or message. `kind` is the server's; a row from before kinds reads its
 *  category. */
export function kindOf(t) {
  const kind = String(t?.kind || '')
  if (KINDS.some(k => k.key === kind)) return kind
  return KIND_OF_CATEGORY[t?.category] || 'message'
}

/**
 * Has the member written since this conversation was last opened here? The server says so (`new_from_member`). A
 * server from before that field is read honestly: only when the row itself proves it. They are waiting, and what they
 * wait on arrived after the conversation was last opened (or it was never opened). A second message on top of one
 * already read cannot be told from the row, so nothing is claimed for it.
 */
export function isNewFromMember(t) {
  if (!t || typeof t !== 'object') return false
  if ('new_from_member' in t) return t.new_from_member === true
  if (!t.waiting_since || !('admin_seen_at' in t)) return false
  if (!t.admin_seen_at) return true
  const wrote = parseServerTime(t.waiting_since).getTime()
  const opened = parseServerTime(t.admin_seen_at).getTime()
  return !Number.isNaN(wrote) && !Number.isNaN(opened) && wrote > opened
}

/**
 * Did the server ignore the search words? One from before `q` answers with its whole list, so every row already on
 * screen comes back. Then the list on screen is narrowed here alone, as it was before. A row that carries
 * `new_from_member` is from a server that reads `q`: its answer stands even when it holds every row.
 */
export function searchWasIgnored(answer, loaded) {
  if (!Array.isArray(answer) || answer.length === 0 || !loaded?.length) return false
  if (answer.some(t => t && typeof t === 'object' && 'new_from_member' in t)) return false
  const ids = new Set(answer.map(t => t?.id))
  return loaded.every(t => ids.has(t.id))
}

export function fillSavedReply(body, displayName) {
  const first = (displayName || '').trim().split(/\s+/)[0] || 'there'
  return body.replace(/\{name\}/g, first)
}

/** What the open drawer watches a hand-off for: its state, its round, whose words go, and each line the server says
 *  about that (they change when a member withdraws, asks to delete their account, or writes back). */
const handoffStamp = (h) => (h
  ? [h.state, h.round, h.member_words, h.words_line, h.deletion_line, h.note_gone_line, h.again_line, h.told_how].join('|')
  : '')
/** ... and his replies for: what happened to each one's email (it is sent a moment AFTER the reply is stored), and
 *  until when a new reply sends none. A member's message carries their address in `email`; only ours are read. */
const emailStamp = (th) => `${(th?.messages || []).map(m => (m.sender_role === 'admin' ? m.email || '' : '')).join('|')}|${th?.email_quiet_until || ''}`

/** After a read that found a reply's email "on its way": how long until the one extra look. A send usually ends
 *  inside a second or two; one that takes longer is found by the look every few seconds. */
export const EMAIL_LOOK_AGAIN_MS = 1500

// ── Pictures with a reply (2026-12-27) ───────────────────────────────────────
// The rules and the words are the member side's own (lib/supportThread.js, lib/supportWords.js, pages/Support.jsx):
// up to five, 5 MB each, JPEG, PNG, WebP or GIF; pasted, dropped on the drawer, or chosen with the button.
const ONLY_IMAGES = 'Only images can be attached.'
const overFiveMb = (name) => `"${name}" is over 5 MB.`
export const DROP_PICTURES = 'Drop the pictures here'
export const PICTURES_FOR_REPLY = 'Pictures for this reply'
export const CHOOSE_PICTURES = 'Choose pictures for this reply'
export const STUCK_PICTURES = 'Pictures that didn’t upload'
/** Said first when the words went and a picture did not: he must never think the reply is still to send. */
export const REPLY_WENT = 'Your reply was sent.'
const TRIED_AGAIN = ' It didn’t work this time either.'
export const PICTURES_ADDED = 'Added to your reply.'
/** He tried to close the drawer, or open another conversation, while pictures were going up. */
export const PICTURES_GOING = 'Your pictures are still going up. One moment.'
/** The server stored the words and named no message to put the pictures under: they stay in the box. */
export const PICTURES_LEFT = 'Your reply was sent without its pictures. They are still here, for your next reply.'
/** How many pictures a conversation holds, as its row says it: "1 picture", "2 pictures". */
export const pictureCount = (n) => `${n} ${n === 1 ? 'picture' : 'pictures'}`
let pictureSeq = 0

// A post that failed throws its status, and the server's own word for why when it gave one (`detail`).
async function postJSON(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) {
    const failed = new Error(String(r.status))
    failed.status = r.status
    failed.detail = await failureDetail(r)
    throw failed
  }
  return r.json().catch(() => ({}))
}

// ── One conversation ─────────────────────────────────────────────────────────

/** The drawer for one conversation. `draftOwner` is the signed-in account's id: with it the words in the reply box
 *  are kept on this device (supportDrafts.js); without it nothing is kept. */
export function TicketDrawer(props) {
  // One drawer per conversation: what is in its reply box belongs to that conversation alone.
  return props.ticketId ? <ConversationDrawer key={props.ticketId} {...props} /> : null
}

function ConversationDrawer({ ticketId, onClose, onChanged, onOpenTicket, onMissing, savedReplies, onSavedRepliesChanged, draftOwner }) {
  const [thread, setThread] = useState(null)
  const [state, setState] = useState('loading')   // loading | ready | missing (no such conversation) | failed (the read failed)
  const [attachments, setAttachments] = useState({})
  // What he left in this conversation's reply box last time (supportDrafts.js), read once as the drawer opens.
  const [kept] = useState(() => readDraft(draftOwner, ticketId))
  const [mode, setMode] = useState(kept?.mode || 'reply')       // reply | note
  const [text, setText] = useState(kept?.text || '')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [wroteAgain, setWroteAgain] = useState(false)   // the member wrote while he was typing: said until he sends again
  const [savingAs, setSavingAs] = useState(null)  // null, or the name being typed for "Save as saved reply"
  const [outcome, setOutcome] = useState(kept?.outcome || '')   // "Close as": '' leaves it open; fixed | answered | planned | not_planned
  // Pictures chosen for the next reply ([{ id, file, previewUrl }]). They live in this drawer only: a file is not
  // kept on the device, so the kept draft stays words. Each list has a ref written with every change, so two
  // pastes in a row count against the same five and a retry reads what is there now.
  const [pics, setPicsState] = useState([])
  const picsRef = useRef(pics)
  const setPics = useCallback((next) => { picsRef.current = next; setPicsState(next) }, [])
  const [picsError, setPicsError] = useState('')
  // Pictures whose reply WAS sent and which did not upload, each with the reply it belongs to (`messageId`).
  const [stuck, setStuckState] = useState([])
  const stuckRef = useRef(stuck)
  const setStuck = useCallback((next) => { stuckRef.current = next; setStuckState(next) }, [])
  const [retrying, setRetrying] = useState(false)
  const [triedAgain, setTriedAgain] = useState(false)
  const [picsSaid, setPicsSaid] = useState('')    // one quiet line once the pictures went on a later try
  const [dropping, setDropping] = useState(false) // a file is over the drawer and would be taken
  const [sendingWord, setSendingWord] = useState('')
  const fileRef = useRef(null)
  const addPicsBtnRef = useRef(null)
  const retryRef = useRef(null)
  const retryBusy = useRef(false)                 // two presses of "Try again" are one try
  // Pictures are going up (after a reply was stored, or on "Try again"). Until they have, the drawer stays: closed
  // in between, or left for another conversation, the ones that failed were dropped with nothing said, and no
  // "Try again" (2026-12-27 review). A few seconds, and the line under the box says why.
  const picsGoing = useRef(false)
  const leave = (go) => {
    if (picsGoing.current) { setPicsSaid(PICTURES_GOING); return }
    go?.()
  }
  // The previews are object URLs: let go when the drawer closes.
  useEffect(() => () => { releaseAll(picsRef.current); releaseAll(stuckRef.current) }, [])
  // The one-time "Meet Compass" card waits while this drawer is open: it would sit on the reply box. Holding the
  // stage only makes the card wait (it shows on the next page); it never marks it seen.
  useEffect(() => claimFirstRunStage(), [])
  const endRef = useRef(null)
  const threadRef = useRef(null)
  useEffect(() => { threadRef.current = thread }, [thread])
  const onMissingRef = useRef(onMissing)
  useEffect(() => { onMissingRef.current = onMissing }, [onMissing])
  // An answer that lands after the drawer closed (or moved to another conversation) is dropped.
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  // A 404 is a conversation that does not exist (a link to a deleted one): the inbox says so. Any other failed read is
  // a failed read, said in the drawer with a way to try again; a quiet refresh that fails leaves the thread on screen.
  const load = useCallback((quiet = false) => {
    if (!ticketId) return Promise.resolve()
    if (!quiet) setState('loading')
    return Promise.all([
      fetch(`/api/auth/admin/tickets/${ticketId}`).then(r => (r.ok ? r.json() : r.status === 404 ? NOT_FOUND : null)),
      fetch(`/api/auth/tickets/${ticketId}/attachments`).then(r => (r.ok ? r.json() : { attachments: [] })).catch(() => ({ attachments: [] })),
    ]).then(([t, atts]) => {
      if (!aliveRef.current) return
      if (t === NOT_FOUND) { setState('missing'); onMissingRef.current?.(); return }
      if (!t) { if (!quiet) setState('failed'); return }
      setThread(t)
      setState('ready')
      const map = {}
      for (const a of atts?.attachments || []) (map[a.message_id] ||= []).push(a)
      setAttachments(map)
    }).catch(() => { if (!quiet && aliveRef.current) setState('failed') })
  }, [ticketId])

  useEffect(() => { load() }, [load])
  // Kept as he types, so Escape, a click on the dimmed page or the X loses nothing. A box with no words in it is no
  // draft (saveDraft clears a kept one), so sending, which empties the box, clears it too.
  useEffect(() => {
    if (draftOwner) saveDraft(draftOwner, ticketId, { text, mode, outcome })
  }, [draftOwner, ticketId, text, mode, outcome])
  // To the newest message, all the way: the box he writes in is stuck to the foot of this scrolling body and covers
  // its last 200 px or so, so bringing the end "into view" left the newest message (his own reply, or the one they
  // sent while he was typing) under the box.
  useEffect(() => {
    const end = endRef.current
    const body = end?.closest?.('[data-drawer-body]')
    if (body && typeof body.scrollTo === 'function') body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' })
    else end?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [thread?.messages?.length])

  // A member writing while the drawer is open shows up within a few seconds; only while the app is visible.
  useEffect(() => {
    if (!ticketId) return undefined
    const iv = setInterval(() => {
      if (!isAppVisible()) return
      fetch(`/api/auth/admin/tickets/${ticketId}`).then(r => (r.ok ? r.json() : null)).then(d => {
        const prev = threadRef.current
        if (d && (!prev || d.messages?.length !== prev.messages?.length || d.ticket?.member_seen_at !== prev.ticket?.member_seen_at
          || d.ticket?.status !== prev.ticket?.status || d.ticket?.rating !== prev.ticket?.rating
          // A report's picture is uploaded a moment AFTER its words: a drawer opened in between gets it here.
          || (d.context?.picture?.id || null) !== (prev.context?.picture?.id || null)
          // ... and so is its recording, which takes longer still.
          || (d.context?.recording?.id || null) !== (prev.context?.recording?.id || null)
          // The hand-off moves without a message: a coding session picks it up, records the fix, marks it live.
          || handoffStamp(d.handoff) !== handoffStamp(prev.handoff)
          // A reply's email goes out a moment after the reply: what happened to it arrives here.
          || emailStamp(d) !== emailStamp(prev)
          // A picture the member deleted, or one that arrived late, with no new message (the count is the server's).
          || (d.ticket?.attachment_count ?? null) !== (prev.ticket?.attachment_count ?? null))) load(true)
      }).catch(() => {})
    }, 4000)
    return () => clearInterval(iv)
  }, [ticketId, load])
  // A reply's email goes out a moment after the reply is stored, so the read that follows a send finds it "on its
  // way". One more look a moment later brings "Emailed" (or that it didn't go) without waiting for the look above.
  // One look for each new set of replies on their way: one still going after it is the look above's to find.
  const onItsWay = (thread?.messages || []).filter(m => m.sender_role === 'admin' && m.email === 'pending').map(m => m.id).join('|')
  useEffect(() => {
    if (!onItsWay) return undefined
    const timer = setTimeout(() => { if (isAppVisible()) load(true) }, EMAIL_LOOK_AGAIN_MS)
    return () => clearTimeout(timer)
  }, [onItsWay, load])

  // Escape closes the drawer. It is handled on the drawer itself (which takes focus when it opens), so it
  // needs no page-wide listener and cannot close it while focus is somewhere else on the page.
  const drawerRef = useRef(null)
  useEffect(() => { if (ticketId) drawerRef.current?.focus() }, [ticketId])

  // A line the hand-off panel hands to the reply box.
  //   onlyIfEmpty   after "Send to developers": the holding reply, and only into an EMPTY reply box. Words the owner
  //                 is writing stay, and so does an internal note (the line is for the member, never for a note).
  //   outcome       "Edit first": the ready line goes into the box and "Close as" is set, so "Send and close" sends it.
  //                 A draft the owner has typed is NEVER replaced: the line is added under it, a blank line between
  //                 (and not a second time if it is already there). An internal note that is half written is left
  //                 alone and the answer is false: the line is for the member and must never join a note.
  // Nothing is sent here: the owner sends it, edits it or clears it. Returns false when the box did not take it.
  const replyRef = useRef(null)
  const modeRef = useRef(mode)
  useEffect(() => { modeRef.current = mode }, [mode])
  const textRef = useRef(text)
  useEffect(() => { textRef.current = text }, [text])
  const takeLine = useCallback((line, { outcome: closeAs, onlyIfEmpty } = {}) => {
    if (!line) return
    if (onlyIfEmpty) {
      if (modeRef.current === 'reply') setText(prev => (prev.trim() ? prev : line))
      return
    }
    const draft = textRef.current
    if (modeRef.current !== 'reply' && draft.trim()) return false
    setMode('reply')
    setText(!draft.trim() ? line : draft.includes(line) ? draft : `${draft.replace(/\s+$/, '')}\n\n${line}`)
    if (closeAs) setOutcome(closeAs)
    replyRef.current?.focus()
    return true
  }, [])
  // After a hand-off tap that worked: this conversation is read again, then the list and its counts.
  const handoffChanged = useCallback(() => load(true).then(() => { onChanged?.() }), [load, onChanged])

  // Pictures for the reply: the member side's checks, in its words (pages/Support.jsx, AttachmentPicker). One that
  // is refused says why; the ones that fit are taken.
  const addPics = useCallback((list) => {
    setPicsSaid('')
    let refused = ''
    const room = Math.max(0, MAX_ATTACHMENTS - picsRef.current.length)
    const taken = []
    for (const f of list || []) {
      if (!String(f?.type || '').startsWith('image/')) { refused = ONLY_IMAGES; continue }
      // (a pasted or dropped file is not held to the button's list: one the server would refuse is said here)
      if (!isAcceptedPicture(f)) { refused = PICTURE_KIND_REFUSED; continue }
      if (f.size > MAX_ATTACHMENT_BYTES) { refused = overFiveMb(f.name); continue }
      if (taken.length >= room) { refused = tooManyPictures(MAX_ATTACHMENTS); continue }
      taken.push({ id: `p${++pictureSeq}`, file: f, previewUrl: URL.createObjectURL(f) })
    }
    setPicsError(refused)
    if (taken.length) setPics([...picsRef.current, ...taken])
  }, [setPics])
  // Pasted while he types, or dropped anywhere on the drawer (pictureDrop.js: on the drawer's own element, never
  // the page; pasted words stay the box's own; a dropped file never opens in the tab). Only for a reply to the
  // member: a note takes no picture, and over a note a dragged file gets the "no" cursor.
  useEffect(() => watchPictures(drawerRef.current, {
    accepts: () => modeRef.current === 'reply' && Boolean(threadRef.current),
    onFiles: (list) => addPics(list),
    onOver: (on) => setDropping(on),
  }), [addPics])
  // Focus never falls to the page behind when the button that held it goes (Escape and Tab are the drawer's).
  // (not while a reply is being sent: the pictures going with it were read off at the press, so one taken out
  // now would leave the strip and be sent to the member all the same)
  const removePic = (id) => {
    if (sending) return
    const gone = picsRef.current.find(p => p.id === id)
    if (!gone) return
    releaseAll([gone])
    setPics(picsRef.current.filter(p => p.id !== id))
    setPicsError('')
    addPicsBtnRef.current?.focus()
  }
  // "Try again": each picture goes to the reply it was sent with. Nothing new is written to the member.
  async function retryStuck() {
    const mine = stuckRef.current
    if (retryBusy.current || mine.length === 0) return
    retryBusy.current = true
    picsGoing.current = true
    setRetrying(true)
    setPicsSaid('')
    try {
      const still = []
      const why = new Map()
      for (const p of mine) still.push(...await uploadEach(ticketId, p.messageId, [p], (entry, r) => why.set(entry, pictureRefusal(r))))
      if (!aliveRef.current) return
      const done = mine.filter(p => !still.includes(p))
      releaseAll(done)
      // (each one still here says what the server said this time, or nothing when it was the connection)
      setStuck(stuckRef.current.filter(p => !done.includes(p)).map(p => (still.includes(p) ? { ...p, why: why.get(p) || '' } : p)))
      setTriedAgain(still.length > 0)
      if (done.length) {
        await load(true)
        onChanged?.()
      }
      if (still.length === 0 && aliveRef.current) {
        setPicsSaid(PICTURES_ADDED)
        replyRef.current?.focus()
      }
    } finally {
      retryBusy.current = false
      picsGoing.current = false
      setRetrying(false)
      setPicsSaid(said => (said === PICTURES_GOING ? '' : said))
    }
  }
  const removeStuck = (id) => {
    if (retryBusy.current) return     // it is going up right now: taken out here, it would arrive all the same
    const gone = stuckRef.current.find(p => p.id === id)
    if (!gone) return
    releaseAll([gone])
    const left = stuckRef.current.filter(p => p.id !== id)
    setStuck(left)
    if (left.length) retryRef.current?.focus()
    else { setTriedAgain(false); replyRef.current?.focus() }
  }

  async function setField(patch) {
    const t = thread.ticket
    // The Status box never closes a conversation: "Close as" does, and says how it ended.
    if (patch.status === 'resolved' && t.status !== 'resolved') return
    try {
      await postJSON(`/api/auth/admin/tickets/${ticketId}/status`, { status: patch.status ?? t.status, priority: patch.priority ?? t.priority ?? 'normal' })
      await load(true)
      onChanged?.()
    } catch { setError('That change didn’t save. Try again.') }
  }

  // Planned and Not planned answer an idea. `kind` is the server's; a row from before kinds reads its category.
  const isIdea = thread?.ticket?.kind ? thread.ticket.kind === 'idea' : thread?.ticket?.category === 'feature'
  // "Close as" belongs to a reply on an open conversation; a note never closes anything. Fixed and Answered can close
  // with no words (nothing is added to the thread and no email goes out); Planned and Not planned need the line.
  // (A kept draft can carry Planned for a conversation that is not an idea any more: it closes nothing.)
  const closing = mode === 'reply' && thread?.ticket?.status !== 'resolved' && (isIdea || !NEEDS_A_LINE.has(outcome)) ? outcome : ''
  // Pictures go with a reply to the member, never with a note. While "Internal note" is chosen they wait, as the
  // "Close as" choice does, and are back with "Reply to member".
  const withPics = mode === 'reply' && pics.length > 0
  const closesBare = Boolean(closing) && !NEEDS_A_LINE.has(closing) && !text.trim() && !withPics   // the button reads "Close"
  // Pictures alone are a reply (it says what a member's own does: PICTURE_ONLY_WORDS). Planned and Not planned still
  // need their line: it is what the member reads as the answer.
  const canSend = Boolean(text.trim()) || closesBare || (withPics && !NEEDS_A_LINE.has(closing))

  // The line under the reply box says what will happen to this reply's email. The server says until when a new
  // reply sends none (they were emailed moments ago); a reply that closes as Fixed is emailed all the same. The
  // line is drawn again when that time passes.
  const quietUntil = stampDate(thread?.email_quiet_until)?.getTime() || 0
  const [, setQuietPassed] = useState(0)
  useEffect(() => {
    const left = quietUntil - Date.now()
    if (left <= 0) return undefined
    const timer = setTimeout(() => setQuietPassed(n => n + 1), left + 250)
    return () => clearTimeout(timer)
  }, [quietUntil])
  const emailHeld = quietUntil > Date.now() && closing !== 'fixed'

  // The hand-off panel prints a fix's numbers (its pull request, its commit) as a line of its own. Here they sit
  // folded under the panel ("Fix details"): he may need to quote them, and they are no part of the story. So the
  // panel is handed the hand-off without them (it reads them for that one line and nothing else).
  const handoff = thread?.handoff
  const handoffShown = useMemo(() => (handoff ? { ...handoff, pr: null, commit: null } : handoff), [handoff])
  const fixNumbers = handoff && (handoff.state === 'merged' || handoff.state === 'live') ? fixDetailLine(handoff.pr, handoff.commit) : ''

  async function send() {
    const body = text.trim()
    if (!canSend || sending) return
    const sentPics = withPics ? picsRef.current : []
    const words = body || (sentPics.length ? PICTURE_ONLY_WORDS : '')
    setSending(true)
    setSendingWord(words ? 'Sending…' : 'Closing…')
    setError('')
    setPicsError('')
    setPicsSaid('')
    setWroteAgain(false)
    // The newest message this drawer shows. The server will not CLOSE a conversation over one the member wrote
    // after it (409, member_wrote_again). An older server ignores the field.
    const shown = thread?.messages || []
    const seen = shown.length ? shown[shown.length - 1].id : null
    try {
      const answer = await postJSON(`/api/auth/admin/tickets/${ticketId}/reply`, {
        message: words, note: mode === 'note', resolve: false, ...(closing ? { outcome: closing } : null),
        ...(seen != null ? { seen_message_id: seen } : null),
      })
      setText('')
      setOutcome('')
      clearDraft(draftOwner, ticketId)
      if (sentPics.length) {
        // The words are stored, once. Each picture now goes up under that reply. One that does not arrive is kept
        // beside the box with "Try again", which uploads it to this same reply: the words are never sent again.
        const under = answer?.id
        if (under) {
          const why = new Map()
          let failed = sentPics
          picsGoing.current = true
          setSendingWord('Sending pictures…')
          try {
            failed = await uploadEach(ticketId, under, sentPics, (entry, r) => why.set(entry, pictureRefusal(r)))
          } finally {
            picsGoing.current = false
            setPicsSaid(said => (said === PICTURES_GOING ? '' : said))
          }
          releaseAll(sentPics.filter(p => !failed.includes(p)))
          // (a picture added while these went up is the next reply's)
          setPics(picsRef.current.filter(p => !sentPics.includes(p)))
          if (failed.length) {
            setTriedAgain(false)
            // `why`: the server's own sentence when it refused one for good (too big, not an image it reads,
            // the reply is full), so "Try again" is not the only thing he is told
            setStuck([...stuckRef.current, ...failed.map(p => ({ ...p, messageId: under, why: why.get(p) || '' }))])
          }
        } else {
          setPicsError(PICTURES_LEFT)
        }
      }
      await load(true)
      onChanged?.()
    } catch (failed) {
      if (failed?.status === 409 && failed.detail === MEMBER_WROTE_AGAIN) {
        // Nothing was stored. His words stay in the box, and the conversation is read again so theirs are on screen.
        setWroteAgain(true)
        await load(true)
      } else if (isSignedOut(failed?.status)) {
        setError(mode === 'note' ? 'You are signed out. Sign in again, then press Add note. Your words are kept.'
          : words ? SIGNED_OUT_SEND : 'You are signed out. Sign in again, then press Close.')
      } else {
        // (pictures with no words are a reply too: nothing was stored, and they are still under the box)
        setError(mode === 'note' ? 'The note didn’t save. It is still in the box.'
          : words ? 'The reply didn’t send. It is still in the box.' : 'That didn’t close. Try again.')
      }
    } finally {
      setSending(false)
    }
  }

  async function saveAsReply() {
    const title = (savingAs || '').trim()
    if (!title || !text.trim()) return
    try {
      await postJSON('/api/auth/admin/support/saved-replies', { title, body: text.trim() })
      setSavingAs(null)
      onSavedRepliesChanged?.()
    } catch { setError('Couldn’t save that reply. Try again.') }
  }

  if (!ticketId) return null
  const t = thread?.ticket
  const msgs = thread?.messages || []
  const member = thread?.member
  const lastOurs = [...msgs].reverse().find(m => m.sender_role === 'admin')
  const seenByMember = Boolean(lastOurs && t?.member_seen_at && String(t.member_seen_at) >= String(lastOurs.created_at))
  const firstName = (t?.user_display_name || '').trim().split(/\s+/)[0]
  const no = refNo(t?.public_no)
  const sent = sentRows(thread?.context)
  // The report's picture is one of the thumbnails under the first message (shotAlt names it).
  const picture = thread?.context?.picture || null
  // The report's recording plays from under the first message too (one that has expired is only a row above).
  const clip = recordingOf(thread?.context?.recording)
  const clipUnder = recordingHolder(thread?.messages, clip)
  const showCloseAs = mode === 'reply' && t?.status !== 'resolved'
  // Under the reply box, always there so the rows under it never move: what happens to this reply's email.
  const underBox = mode === 'note' ? NOTE_LINE
    : closesBare ? NO_EMAIL_BARE
      : !t?.email ? NO_EMAIL_ADDRESS
        : emailHeld ? NO_EMAIL_QUIET : EMAIL_LINE
  // Said only when it is true: the store really holds this conversation's words (a browser that blocks storage, or
  // one that is full, keeps nothing, and then the line stays away).
  const keptIds = useDraftIds(draftOwner)
  const draftKept = Boolean(draftOwner) && Boolean(text.trim()) && keptIds.has(String(ticketId))

  return (
    <>
      <div className={s.backdrop} onClick={() => leave(onClose)} />
      <aside ref={drawerRef} tabIndex={-1} className={`uct-sig ${s.drawer}`} role="dialog" aria-modal="true" aria-label="Conversation"
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); leave(onClose); return }
          // It says it is modal, so Tab stays in it: past the last control it comes round to the first.
          keepTabInside(e, drawerRef.current)
        }}>
        {/* A file is over the drawer and would be taken. It lies over the drawer and takes no room, so nothing under
            the file moves; it is for the eye only (a drag is a pointer's). */}
        {dropping && <div className={s.dropVeil} aria-hidden="true" data-picture-drop="">{DROP_PICTURES}</div>}
        <div className={s.drawerHead}>
          <span className={s.drawerKicker}>Conversation</span>
          <button type="button" className={s.iconBtn} onClick={() => leave(onClose)} aria-label="Close"><UIcon name="x" size={14} gold={false} /></button>
        </div>
        {state === 'loading' && !thread ? (
          <p className={s.drawerNote}>Loading the conversation…</p>
        ) : state === 'missing' ? (
          <p className={s.drawerNote}>We couldn’t find that conversation.</p>
        ) : state === 'failed' || !thread ? (
          <div className={s.drawerNote} role="alert">
            <span>That conversation didn’t load.</span>
            <button type="button" className={s.btn} onClick={() => load()}>Try again</button>
          </div>
        ) : (
          <div className={s.drawerBody} data-drawer-body="">
            <h2 className={s.subject}>{no && <span className={s.no}>{no}</span>}{t.subject}</h2>
            <div className={s.who}>
              <span className={s.whoName}>{t.user_display_name || t.email || 'Member'}</span>
              {t.email && <span className={s.mono}>{t.email}</span>}
            </div>
            {member && (
              <div className={s.memberStrip}>
                <span>{member.plan ? `${member.plan === 'pro' ? 'Pro' : member.plan}${member.plan_status && member.plan_status !== 'active' ? ` · ${member.plan_status}` : ''}` : 'No plan'}</span>
                {stampDate(member.joined_at) && <span><SupportTime value={member.joined_at} prefix="Joined " /></span>}
                {stampDate(member.last_login_at) && <span><SupportTime value={member.last_login_at} prefix="Last in " /></span>}
              </div>
            )}
            {member?.other_tickets?.length > 0 && (
              <details className={s.others}>
                <summary>{member.other_tickets.length} other conversation{member.other_tickets.length === 1 ? '' : 's'}</summary>
                <ul>
                  {member.other_tickets.map(o => (
                    <li key={o.id}>
                      <button type="button" className={s.linkBtn} onClick={() => leave(() => onOpenTicket?.(o.id))}>
                        {refNo(o.public_no) && <span className={s.no}>{refNo(o.public_no)}</span>}{o.subject}
                      </button>
                      <span className={s.faint}>{STATUS_LABEL[o.status] || o.status}{stampDate(o.created_at) ? ' · ' : ''}<SupportTime value={o.created_at} /></span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {sent.length > 0 && (
              <details className={s.sent} data-what-was-sent="">
                <summary>What was sent</summary>
                <dl className={s.sentList}>
                  {sent.map(r => (
                    <div key={r.label} className={s.sentRow}>
                      <dt>{r.label}</dt>
                      <dd>
                        {Array.isArray(r.value)
                          ? <ul>{r.value.map((v, i) => <li key={`${i}-${v}`}>{v}</li>)}</ul>
                          : r.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
            {thread.context?.bar && (
              <BarCheck ticketId={ticketId} barLine={thread.context.bar_line} onUseReply={takeLine} />
            )}
            <HandoffPanel ticketId={ticketId} handoff={handoffShown} kind={isIdea ? 'idea' : 'problem'}
              onChanged={handoffChanged} onUseLine={takeLine}
              seenMessageId={thread.messages?.length ? thread.messages[thread.messages.length - 1].id : null} />
            {fixNumbers && (
              <details className={s.fixDetails} data-fix-details="">
                <summary>{FIX_DETAILS}</summary>
                <p>{fixNumbers}</p>
              </details>
            )}

            <div className={s.controls}>
              <label className={s.control}>
                <span>Status</span>
                {/* Open and In progress. "Closed" is listed only for a conversation that IS closed, as what it is:
                    choosing Open or In progress reopens it. Closing is "Close as", which says how it ended. */}
                <Select aria-label="Status" className={s.select} value={t.status} onChange={e => setField({ status: e.target.value })}>
                  <option value="open">{STATUS_LABEL.open}</option>
                  <option value="in_progress">{STATUS_LABEL.in_progress}</option>
                  {t.status === 'resolved' && <option value="resolved">{STATUS_LABEL.resolved}</option>}
                </Select>
              </label>
              <label className={s.control}>
                <span>Priority</span>
                <Select aria-label="Priority" className={s.select} value={t.priority || 'normal'} onChange={e => setField({ priority: e.target.value })}>
                  {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </label>
            </div>
            {t.status !== 'resolved' && <p className={s.faint} data-close-how="">{CLOSE_WITH_CLOSE_AS}</p>}
            {t.status === 'resolved' && (
              <p className={s.faint}>
                {t.resolved_by === 'member' ? 'Closed by the member.'
                  : OUTCOME_LABEL[t.outcome] ? `Closed as ${OUTCOME_LABEL[t.outcome]} by us.` : 'Closed by us.'}
                {/* the member pressed "Yes, it's fixed" on this closing (2026-12-26) */}
                {t.outcome === 'fixed' && t.fix_confirmed_at ? <strong className={s.good} data-fix-confirmed=""> The member confirmed it is fixed.</strong> : null}
                {t.rating ? <> Rated <strong className={t.rating === 1 ? s.bad : t.rating === 3 ? s.good : undefined}>{RATING_LABEL[t.rating]}</strong>{t.rating_comment ? `: “${t.rating_comment}”` : ''}</> : ' Not rated yet.'}
              </p>
            )}

            <ol className={s.thread} aria-label="Messages">
              {msgs.map(m => {
                const role = m.sender_role
                return (
                  <li key={m.id} className={`${s.msg} ${role === 'admin' ? s.msgUs : role === 'note' ? s.msgNote : s.msgThem}`}>
                    <div className={s.msgMeta}>
                      <span className={s.msgWho}>
                        {role === 'note' ? `Internal note · ${m.display_name || 'team'}` : role === 'admin' ? (m.display_name || 'Support') : (m.display_name || m.email || 'Member')}
                      </span>
                      <SupportTime value={m.created_at} className={s.faint} />
                    </div>
                    <div className={s.msgText}>{m.message}</div>
                    {attachments[m.id]?.length > 0 && (
                      <div className={s.shots}>
                        {attachments[m.id].map(a => (
                          <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className={s.shot}><img src={a.url} alt={shotAlt(a, picture)} loading="lazy" /></a>
                        ))}
                      </div>
                    )}
                    {m.id === clipUnder ? <ClipChip recording={clip} label={RECORDING_LABEL} hint={RECORDING_HINT} /> : null}
                    {/* The exact date and time (the word above is short, and a phone has no hover to ask it), and
                        beside one of his replies, what happened to its email. */}
                    <div className={s.msgFoot}>
                      {stampDate(m.created_at) && <time className={s.msgWhen} dateTime={stampDate(m.created_at).toISOString()}>{exactTime(m.created_at)}</time>}
                      {role === 'admin' && (
                        <ReplyEmailLine ticketId={ticketId} message={m} className={s.emailLine} buttonClassName={s.emailAgain}
                          badClassName={s.bad} onChanged={() => load(true)} />
                      )}
                    </div>
                    {seenByMember && m === lastOurs && <div className={s.receipt}><UIcon name="check" size={11} gold={false} /> Seen by member</div>}
                  </li>
                )
              })}
              <div ref={endRef} />
            </ol>

            <div className={s.composer}>
              {wroteAgain && <p className={s.wroteAgain} role="alert">{WROTE_AGAIN}</p>}
              {/* The reply went and a picture did not: said here, beside the box, in either mode (the reply is
                  sent whatever he writes next). One button tries them again, under that same reply. */}
              {stuck.length > 0 && (
                <div className={s.stuck} role="group" aria-label={STUCK_PICTURES} data-stuck-pictures="">
                  <p className={s.stuckLine} role="alert">
                    {REPLY_WENT} {picturesNotUploaded(stuck.length)}{triedAgain ? TRIED_AGAIN : ''}
                  </p>
                  <ul className={s.picks}>
                    {stuck.map(p => (
                      <li key={p.id} className={s.pick}>
                        <img src={p.previewUrl} alt="" />
                        <span className={s.pickWords}>
                          <span className={s.pickName}>{p.file.name}</span>
                          {p.why ? <span className={s.pickWhy} data-picture-why="">{p.why}</span> : null}
                        </span>
                        <button type="button" className={s.pickRemove} onClick={() => removeStuck(p.id)} aria-label={`Remove ${p.file.name}`}
                          aria-disabled={retrying ? 'true' : undefined}>
                          <UIcon name="x" size={12} gold={false} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {/* aria-disabled, never `disabled`: the button keeps the focus it holds while it works */}
                  <button ref={retryRef} type="button" className={s.btn} onClick={retryStuck} aria-disabled={retrying ? 'true' : undefined}>
                    {retrying ? 'Trying…' : 'Try again'}
                  </button>
                </div>
              )}
              {/* The saved replies sit beside the two tabs, not among them: a row of tabs holds tabs only. */}
              <div className={s.modeRow}>
              <div className={s.modeTabs} role="tablist" aria-label="Write" onKeyDown={tabListKeys}>
                <button type="button" role="tab" aria-selected={mode === 'reply'} className={`${s.modeTab} ${mode === 'reply' ? s.modeOn : ''}`} onClick={() => setMode('reply')} tabIndex={mode === 'reply' ? 0 : -1}>Reply to member</button>
                <button type="button" role="tab" aria-selected={mode === 'note'} className={`${s.modeTab} ${mode === 'note' ? s.modeOn : ''}`} onClick={() => setMode('note')} tabIndex={mode === 'note' ? 0 : -1}>Internal note</button>
              </div>
                {mode === 'reply' && savedReplies?.length > 0 && (
                  <Select aria-label="Insert a saved reply" className={`${s.select} ${s.savedPick}`} value=""
                    onChange={e => {
                      const r = savedReplies.find(x => x.id === e.target.value)
                      if (r) setText(prev => (prev.trim() ? `${prev.trimEnd()}\n\n` : '') + fillSavedReply(r.body, t.user_display_name))
                    }}>
                    <option value="">Saved replies…</option>
                    {savedReplies.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
                  </Select>
                )}
              </div>
              <Textarea
                ref={replyRef}
                aria-label={mode === 'note' ? 'Internal note' : 'Reply to member'}
                className={`${s.input} ${mode === 'note' ? s.inputNote : ''}`}
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={mode === 'note' ? 'Write a note for the team.' : `Write to ${firstName || 'the member'}.`}
                aria-describedby={showCloseAs && NEEDS_A_LINE.has(outcome) ? 'inbox-close-as-hint' : undefined}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } }}
              />
              {withPics && (
                <ul className={s.picks} aria-label={PICTURES_FOR_REPLY} data-reply-pictures="">
                  {pics.map(p => (
                    <li key={p.id} className={s.pick}>
                      <img src={p.previewUrl} alt="" />
                      <span className={s.pickName}>{p.file.name}</span>
                      <button type="button" className={s.pickRemove} onClick={() => removePic(p.id)} aria-label={`Remove ${p.file.name}`}
                        aria-disabled={sending ? 'true' : undefined}>
                        <UIcon name="x" size={12} gold={false} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {mode === 'reply' && picsError && <p className={s.error} role="alert" data-pictures-error="">{picsError}</p>}
              {picsSaid && <p className={s.picsSaid} role="status" data-pictures-said="">{picsSaid}</p>}
              <p className={s.underBox}>
                <span data-email-line="">{underBox}</span>
                {draftKept && <span className={s.draftKept} data-draft-kept="">{DRAFT_KEPT}</span>}
              </p>
              {error && <p className={s.error} role="alert">{error}</p>}
              <div className={s.actions}>
                {/* Before the other buttons, so Send stays the last stop of the drawer. The file box itself is
                    hidden and is never a stop: the button opens it. */}
                {mode === 'reply' && (
                  <>
                    <button ref={addPicsBtnRef} type="button" className={s.quiet} onClick={() => fileRef.current?.click()}
                      aria-label={ADD_PICTURES_NAME} title={`Up to ${MAX_ATTACHMENTS}, 5 MB each. You can paste or drop them too.`}>
                      <UIcon name="paperclip" size={13} gold={false} />{ADD_PICTURES}
                    </button>
                    <input ref={fileRef} type="file" multiple accept={ACCEPTED_IMAGE_TYPES} hidden tabIndex={-1} aria-label={CHOOSE_PICTURES}
                      onChange={e => { addPics(Array.from(e.target.files || [])); e.target.value = '' }} />
                  </>
                )}
                {mode === 'reply' && text.trim() && savingAs == null && (
                  <button type="button" className={s.quiet} onClick={() => setSavingAs('')}>Save as saved reply</button>
                )}
                {savingAs != null && (
                  <span className={s.saveAs}>
                    <input aria-label="Saved reply name" className={s.saveAsInput} value={savingAs} placeholder="Name it"
                      onChange={e => setSavingAs(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveAsReply() }} autoFocus />
                    <button type="button" className={s.quiet} onClick={saveAsReply} disabled={!savingAs.trim()}>Save</button>
                    <button type="button" className={s.quiet} onClick={() => setSavingAs(null)}>Cancel</button>
                  </span>
                )}
                <span className={s.hint}>Ctrl Enter sends</span>
                {showCloseAs && (
                  <label className={s.closeAs}>
                    <span>Close as</span>
                    <Select aria-label="Close as" className={s.select} value={outcome} onChange={e => setOutcome(e.target.value)}>
                      <option value="">Leave open</option>
                      <option value="fixed">{OUTCOME_LABEL.fixed}</option>
                      <option value="answered">{OUTCOME_LABEL.answered}</option>
                      {isIdea && <option value="planned">{OUTCOME_LABEL.planned}</option>}
                      {isIdea && <option value="not_planned">{OUTCOME_LABEL.not_planned}</option>}
                    </Select>
                  </label>
                )}
                {/* "Close" alone is also the drawer's own X: a screen reader hears how this one closes it. */}
                <button type="button" className={s.btnPrimary} onClick={() => send()} disabled={sending || !canSend}
                  aria-label={closesBare && !sending ? `Close as ${OUTCOME_LABEL[closing]}` : undefined}>
                  {sending ? (sendingWord || 'Sending…') : mode === 'note' ? 'Add note'
                    : !closing ? 'Send reply' : closesBare ? 'Close' : 'Send and close'}
                </button>
              </div>
              {/* UNDER the row, in a line that is there for every idea whether or not it has words: the row above
                  stays where it is when Planned or Not planned is chosen. (The composer sticks to the bottom of a
                  long thread and grows upward, so a line that only appeared under the row would push the row up.) */}
              {showCloseAs && isIdea && (
                <p id="inbox-close-as-hint" className={s.closeHint}>{NEEDS_A_LINE.has(outcome) ? CLOSE_AS_HINT : ''}</p>
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  )
}

// ── Feedback that can be answered ────────────────────────────────────────────

function FeedbackItem({ fb, onReplied, onRead, onOpenTicket }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [aside, setAside] = useState('')   // '' | 'saving' | 'failed': the "No reply needed" button
  const isNew = (fb.status || 'new') === 'new'
  // Read, and nothing to answer: it leaves New (and the morning digest) without a reply. Without this the only way
  // out of New was to write back, so a thank-you note stayed "new" for a month.
  async function putAside() {
    if (aside === 'saving') return
    setAside('saving')
    try {
      await postJSON(`/api/auth/admin/feedback/${fb.id}/read`, {})
      setAside('')
      onRead?.()
    } catch { setAside('failed') }
  }
  async function reply() {
    if (!text.trim() || sending) return
    setSending(true)
    setError('')
    try {
      const r = await postJSON(`/api/auth/admin/feedback/${fb.id}/reply`, { message: text.trim() })
      setText('')
      setOpen(false)
      onReplied?.(r.ticket_id)
    } catch { setError('The reply didn’t send. It is still in the box.') } finally { setSending(false) }
  }
  return (
    <li className={s.fbItem}>
      <div className={s.fbTop}>
        {fb.kind && <span className={`${s.tag} ${fb.kind === 'bug' ? s.tagBad : fb.kind === 'praise' ? s.tagGood : ''}`}>{KIND_LABEL[fb.kind] || fb.kind}</span>}
        <span className={s.mono}>{fb.email}</span>
        {fb.page && <span className={s.faint}>on {fb.page}</span>}
        {fb.rating ? <span className={s.faint}>{fb.rating}/5</span> : null}
        <SupportTime value={fb.created_at} className={`${s.faint} ${s.push}`} />
      </div>
      <p className={s.fbText}>{fb.message}</p>
      <div className={s.fbActions}>
        {fb.status === 'replied' && fb.ticket_id ? (
          <>
            <span className={s.good}>Replied</span>
            <button type="button" className={s.quiet} onClick={() => onOpenTicket(fb.ticket_id)}>Open the conversation</button>
          </>
        ) : (
          <>
            {fb.status === 'read' && <span className={s.faint}>Read, no reply needed</span>}
            {!open && fb.user_id && <button type="button" className={s.quiet} onClick={() => setOpen(true)}>Reply</button>}
            {!open && isNew && (
              <button type="button" className={s.quiet} onClick={putAside} disabled={aside === 'saving'}>
                {aside === 'saving' ? 'Saving…' : 'No reply needed'}
              </button>
            )}
            {aside === 'failed' && <span className={s.bad} role="alert">That didn’t save. Try again.</span>}
          </>
        )}
      </div>
      {open && (
        <div className={s.fbReply}>
          <Textarea aria-label={`Reply to ${fb.email}`} className={s.input} value={text} onChange={e => setText(e.target.value)}
            placeholder="They get an email, and the conversation opens in their Support page." autoFocus />
          {error && <p className={s.error} role="alert">{error}</p>}
          <div className={s.actions}>
            <button type="button" className={s.quiet} onClick={() => setOpen(false)}>Cancel</button>
            <button type="button" className={s.btnPrimary} onClick={reply} disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send reply'}</button>
          </div>
        </div>
      )}
    </li>
  )
}

// ── The inbox ────────────────────────────────────────────────────────────────

/** Since when the longest-waiting conversation of a list has waited. null when nobody waits. */
function oldestWaitOf(rows) {
  let oldest = null
  for (const t of rows) {
    if (t.waiting_since && (!oldest || parseServerTime(t.waiting_since) < parseServerTime(oldest))) oldest = t.waiting_since
  }
  return oldest
}

/** "R-1042" or "#1042": a number and nothing else. Its words are not searched. */
const isMarkedNumber = (q) => Boolean(NUMBER_FORM.exec(String(q || '').trim().toLowerCase())?.[1])

export default function SupportInbox({ stats, onStatsChanged }) {
  const [tickets, setTickets] = useState([])
  // How the list on screen stands. `readAt`: when the list on screen was asked for (null until a read has worked).
  // `failed`: the HTTP status of the NEWEST read when it failed (0 when no answer came), null when it worked.
  // `no`: which read the list on screen came from (they are numbered as they are asked).
  const [list, setList] = useState({ readAt: null, failed: null, no: 0 })
  const readNo = useRef(0)
  const [loading, setLoading] = useState(true)   // a read he pressed for (or the first) is under way: Refresh says so
  const [filter, setFilter] = useState(null)   // null until the first load decides: waiting if anyone waits, else all
  const [kind, setKind] = useState('all')      // all, or one of KINDS
  const [q, setQ] = useState('')
  // Whose drafts are kept: the signed-in account's. (Read off the context, not useAuth(), which throws without a
  // provider: with nobody named, nothing is kept.)
  const draftOwner = useContext(AuthContext)?.user?.id ?? null
  const drafts = useDraftIds(draftOwner)
  const [feedback, setFeedback] = useState([])
  const [feedbackFilter, setFeedbackFilter] = useState('new')
  const [savedReplies, setSavedReplies] = useState([])
  const [notFound, setNotFound] = useState(false)
  const [digest, setDigest] = useState({ state: 'idle', line: '' })   // idle | sending | sent | failed

  // The open conversation is `?t=` in the URL, so a link (the digest, a Discord notice) opens it and a refresh keeps
  // it. Opening and closing REPLACE the entry: Back leaves the inbox, it never walks through closed conversations.
  const [params, setParams] = useSearchParams()
  const tParam = params.get('t')
  const openId = tParam && TICKET_ID.test(tParam) ? tParam : null
  const writeT = useCallback((id) => {
    setParams(prev => {
      const next = new URLSearchParams(prev)
      if (id) next.set('t', id); else next.delete('t')
      return next
    }, { replace: true })
  }, [setParams])
  const inboxRef = useRef(null)
  const openerRef = useRef(null)
  const setOpenId = useCallback((id) => {
    if (id) {
      setNotFound(false)
      // What had focus when a conversation was opened from the page (a row, a feedback card's button). Not when one
      // is opened from inside the drawer: the way back is still to where the drawer was opened from.
      const at = document.activeElement
      if (at && at !== document.body && inboxRef.current?.contains(at) && !at.closest('[role="dialog"]')) openerRef.current = at
    }
    writeT(id)
  }, [writeT])
  const conversationMissing = useCallback(() => { setNotFound(true); writeT(null) }, [writeT])
  // A `t` that cannot be a ticket id never reaches the server: it is a conversation that does not exist. The line
  // is said on this render (state adjusted while rendering, as AuthGuard does); the effect only tidies the address.
  const badLink = Boolean(tParam) && !openId
  if (badLink && !notFound) setNotFound(true)
  useEffect(() => { if (badLink) writeT(null) }, [badLink, writeT])

  // A "New" mark is the server's word as of the read the list came from. A conversation he has opened since is not
  // new to him: its mark is held back until a read asked AFTER he left it speaks for itself. `at` holds, for each
  // one he has left, the number of the newest read asked by then. It is held outright (Infinity) from the render that
  // sees him leave (state adjusted while rendering, so the mark never flashes) until the effect below writes the number.
  const [looked, setLooked] = useState({ open: null, at: {} })
  if (looked.open !== openId) {
    setLooked(prev => ({ open: openId, at: prev.open ? { ...prev.at, [prev.open]: Infinity } : prev.at }))
  }

  // A read that fails is SAID (`list.failed`). The list already on screen stays; it is never swapped for an empty one,
  // which read as "nobody is waiting". `quiet` is a read nobody pressed for (every minute, coming back to the tab,
  // closing a conversation): the Refresh button does not flicker. The newest read wins; a late older answer is dropped.
  const loadTickets = useCallback((quiet = false) => {
    const no = ++readNo.current
    const askedAt = Date.now()
    if (!quiet) setLoading(true)
    return fetch('/api/auth/admin/tickets?limit=200')
      .then(async r => {
        if (!r.ok) throw Object.assign(new Error('list'), { status: r.status })
        const rows = await r.json()
        if (!Array.isArray(rows)) throw new Error('list')
        return rows
      })
      .then(rows => {
        if (no !== readNo.current) return
        setTickets(rows)
        setList({ readAt: askedAt, failed: null, no })
        setFilter(f => f ?? (rows.some(t => t.waiting_since) ? 'waiting' : 'all'))
      })
      .catch(failed => {
        if (no === readNo.current) setList(prev => ({ ...prev, failed: Number(failed?.status) || 0 }))
      })
      .finally(() => { if (!quiet) setLoading(false) })
  }, [])
  // The list and the count are read again every minute while the page is being looked at, and at once when it is
  // looked at again. Quietly: the open drawer reads its own conversation and is not touched, and neither is anything
  // he is typing (the search, a reply).
  const refreshQuietly = useCallback(() => { loadTickets(true); onStatsChanged?.() }, [loadTickets, onStatsChanged])
  useVisibleRefresh(refreshQuietly)

  // Closing the drawer puts focus back on the row that opened it (when that row is not in view: on what he opened it
  // from, else on the card's title), and reads the list again: he has looked at one, so its New mark and who is
  // waiting may have changed.
  const titleRef = useRef(null)
  const lastOpenRef = useRef(null)
  useEffect(() => {
    const id = lastOpenRef.current
    lastOpenRef.current = openId
    if (!id || id === openId) return
    // The one he was looking at: a read asked from here on speaks for its New mark.
    const asked = readNo.current
    setLooked(prev => ({ ...prev, at: { ...prev.at, [id]: asked } }))
    if (openId) return                                           // he went straight to another conversation
    const row = [...(inboxRef.current?.querySelectorAll('button[data-ticket]') || [])].find(b => b.dataset.ticket === id)
    const opener = openerRef.current
    openerRef.current = null
    ;(row || (opener?.isConnected && inboxRef.current?.contains(opener) ? opener : null) || titleRef.current)?.focus?.()
    refreshQuietly()
  }, [openId, refreshQuietly])
  const loadFeedback = useCallback(() => {
    fetch('/api/auth/admin/feedback?limit=100').then(r => (r.ok ? r.json() : [])).then(d => setFeedback(Array.isArray(d) ? d : [])).catch(() => {})
  }, [])
  const loadSaved = useCallback(() => {
    fetch('/api/auth/admin/support/saved-replies').then(r => (r.ok ? r.json() : null)).then(d => setSavedReplies(d?.replies || [])).catch(() => {})
  }, [])
  useEffect(() => { loadTickets(); loadFeedback(); loadSaved() }, [loadTickets, loadFeedback, loadSaved])
  // The lead line's count comes from the Admin page, which read it when IT opened. Ask again as the inbox opens, so
  // the line and the list under it start from the same moment.
  useEffect(() => { onStatsChanged?.() }, [onStatsChanged])

  const refreshAll = useCallback(() => { loadTickets(); onStatsChanged?.() }, [loadTickets, onStatsChanged])
  const everRead = list.readAt != null                          // a read of the list has worked: there is a list
  const firstLoading = !everRead && list.failed == null          // ... and none has answered yet

  // The words in the search box are also asked of the server, once the typing pauses: it reads every message, and
  // conversations older than the 200 on screen. The list on screen is narrowed at once, as it always was (subject,
  // email, name), and the server's answer only ADDS rows to that. A marked number ("R-1042") is a number and nothing
  // else: the lookup further down finds it. A search the server could not answer is not said; nothing is lost by it.
  const searchWords = q.trim().slice(0, SEARCH_MAX)
  const asksWords = Boolean(searchWords) && !isMarkedNumber(searchWords) && everRead
  const [found, setFound] = useState({ words: '', rows: null })
  useEffect(() => {
    if (!asksWords) return undefined
    let live = true
    // `tickets` is a dependency on purpose: after a refresh the words are asked again.
    const timer = setTimeout(() => {
      fetch(`/api/auth/admin/tickets?limit=200&q=${encodeURIComponent(searchWords)}`)
        .then(r => { if (!r.ok) throw new Error('search'); return r.json() })
        .then(d => { if (live) setFound({ words: searchWords, rows: Array.isArray(d) ? d : null }) })
        .catch(() => { if (live) setFound({ words: searchWords, rows: null }) })
    }, SEARCH_PAUSE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [asksWords, searchWords, tickets])
  const searching = asksWords && found.words !== searchWords      // the answer for THESE words is not in yet
  // A server from before `q` answers with its whole list: then only the narrowing done here counts.
  const serverRows = asksWords && !searching && found.rows && !searchWasIgnored(found.rows, tickets) ? found.rows : null

  // What the list shows. Words in the search box are looked for under the open tab first. When nothing under it matches
  // and other conversations do, those are shown and a line says so (`widened`): a closed report is not "Waiting on
  // us", and the words he remembers from it still find it. `elsewhere` is how many more match under the other tabs
  // while this one has matches of its own. A number ("R-1042") names one conversation and is led to further down.
  const { shown, widened, elsewhere } = useMemo(() => {
    const term = q.trim().toLowerCase()
    const f = filter || 'all'
    let pool = tickets
    const fromServer = new Set()
    if (term && serverRows) {
      const loaded = new Set(tickets.map(t => t.id))
      for (const t of serverRows) if (t && t.id != null) fromServer.add(t.id)
      pool = [...tickets, ...serverRows.filter((t, i) => t && t.id != null && !loaded.has(t.id) && serverRows.findIndex(o => o?.id === t.id) === i)]
    }
    const underTab = (t) => {
      if (f === 'waiting') return Boolean(t.waiting_since)
      if (f === 'handoff') return isWithDevelopers(t.handoff_state)
      return f === 'all' || t.status === f
    }
    const matching = sortForInbox(pool).filter(t => {
      if (kind !== 'all' && kindOf(t) !== kind) return false
      if (!term || fromServer.has(t.id)) return true
      return matchesSearch(t, term)
    })
    const here = matching.filter(underTab)
    if (!term || f === 'all' || askedNumber(q) > 0) return { shown: here, widened: false, elsewhere: 0 }
    if (here.length === 0 && matching.length > 0) return { shown: matching, widened: true, elsewhere: 0 }
    return { shown: here, widened: false, elsewhere: matching.length - here.length }
  }, [tickets, filter, kind, q, serverRows])
  const waitingCount = tickets.filter(t => t.waiting_since).length
  const isNew = (t) => isNewFromMember(t) && t.id !== openId && !((looked.at[t.id] ?? -1) >= list.no)

  // A number a member quotes ("R-1042") names one conversation, and the list is only the 200 newest. When no loaded
  // row has that number the server is asked for it (?no=). The row it finds leads the list whatever tab is open, and
  // so does a loaded row with exactly that number: a closed report is not "Waiting on us", and its number still finds it.
  const askedNo = askedNumber(q)
  const loadedExact = useMemo(
    () => (askedNo ? tickets.find(t => Number(t.public_no) === askedNo) || null : null), [tickets, askedNo])
  const mustAsk = askedNo > 0 && !loadedExact && !firstLoading
  const [lookup, setLookup] = useState({ no: 0, state: 'idle', row: null })   // state: looking | found | none | failed
  const [lookupTry, setLookupTry] = useState(0)
  useEffect(() => {
    if (!mustAsk) return undefined
    let live = true
    // `tickets` is a dependency on purpose: after a refresh the row is asked for again (it may have changed).
    const timer = setTimeout(() => {
      fetch(`/api/auth/admin/tickets?no=${askedNo}`)
        .then(r => { if (!r.ok) throw new Error('lookup'); return r.json() })
        .then(d => {
          if (!live) return
          // By its number, never "the first row": a server from before `no` answers with its whole list.
          const row = (Array.isArray(d) ? d : []).find(t => Number(t.public_no) === askedNo) || null
          setLookup({ no: askedNo, state: row ? 'found' : 'none', row })
        })
        .catch(() => { if (live) setLookup({ no: askedNo, state: 'failed', row: null }) })
    }, LOOKUP_PAUSE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [mustAsk, askedNo, lookupTry, tickets])
  // Until the answer for THIS number is in, it is being looked for. That covers the pause too, so "No conversations
  // here." is never said about a number the server has not been asked for yet.
  const lookupState = !mustAsk ? 'idle' : lookup.no === askedNo ? lookup.state : 'looking'
  const pinned = loadedExact || (lookupState === 'found' ? lookup.row : null)
  const rows = useMemo(() => (pinned ? [pinned, ...shown.filter(t => t.id !== pinned.id)] : shown), [pinned, shown])
  const retryLookup = () => { setLookup({ no: askedNo, state: 'looking', row: null }); setLookupTry(n => n + 1) }

  // On a phone the tabs are one row that scrolls sideways: the chosen tab is brought into view, in the strip only.
  const filtersRef = useRef(null)
  const filterKey = filter || 'all'
  useEffect(() => {
    const strip = filtersRef.current
    revealInStrip(strip, strip?.querySelector('[aria-selected="true"]'))
  }, [filterKey])

  async function deleteSaved(id) {
    await fetch(`/api/auth/admin/support/saved-replies/${id}`, { method: 'DELETE' }).catch(() => {})
    loadSaved()
  }

  // The digest goes out by itself each weekday morning; this sends it now. It says where it really went.
  async function sendDigest() {
    if (digest.state === 'sending') return
    setDigest({ state: 'sending', line: '' })
    try {
      const line = digestResultLine(await postJSON('/api/auth/admin/support/digest/send', {}))
      setDigest(line ? { state: 'sent', line } : { state: 'failed', line: DIGEST_FAILED })
    } catch { setDigest({ state: 'failed', line: DIGEST_FAILED }) }
  }

  // The server's count is the one the Admin rail badge shows, so the two always agree; the list stands in when the
  // stats have not arrived. Nothing is said until one of them has an answer. And "Nobody is waiting on us." is a
  // claim: it is not made while the newest read of the list has failed (the count beside it may be just as old).
  const waitingNow = stats?.waiting ?? (everRead ? waitingCount : null)
  const sayWaiting = waitingNow != null && (waitingNow > 0 || list.failed == null)
  const oldestWaitAt = stats?.waiting != null ? stats.oldest_waiting_at : oldestWaitOf(tickets)
  const oldestWait = waitingNow ? waitedFor(oldestWaitAt) : ''
  const onTime = onTimeLine(stats?.on_time)

  const fr = stats?.first_reply
  const sat = stats?.satisfaction
  const newFeedback = feedback.filter(f => (f.status || 'new') === 'new')   // not answered, not put aside
  const feedbackShown = feedbackFilter === 'new' ? newFeedback : feedback

  return (
    <div className={s.inbox} ref={inboxRef}>
      <section className={s.card} aria-labelledby="inbox-title">
        <div className={s.cardHead}>
          <h2 id="inbox-title" ref={titleRef} tabIndex={-1} className={s.cardTitle}>Conversations</h2>
          <button type="button" className={s.quiet} onClick={() => { setNotFound(false); refreshAll() }} disabled={loading}>
            <UIcon name="refresh" size={12} gold={false} /> {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        {notFound && <p className={s.notice} role="status">That conversation was not found.</p>}
        <div className={s.lead}>
          <div className={s.leadText}>
            {sayWaiting && (
              <p className={s.leadLine} data-testid="inbox-waiting">
                {waitingNow ? <>{waitingNow} waiting on us</> : 'Nobody is waiting on us.'}
                {oldestWait && <>, <span className={isLongWait(oldestWaitAt) ? s.leadLate : s.leadWait}>oldest {oldestWait}</span></>}
              </p>
            )}
            {onTime && <p className={s.leadSub}>{onTime}</p>}
          </div>
          <div className={s.digest}>
            {digest.state === 'sent' ? (
              <span className={s.digestLine} role="status">{digest.line}</span>
            ) : (
              <>
                {digest.state === 'failed' && <span className={`${s.digestLine} ${s.digestBad}`} role="alert">{digest.line}</span>}
                <button type="button" className={`${s.quiet} ${s.digestBtn}`} onClick={sendDigest} disabled={digest.state === 'sending'}>
                  {digest.state === 'sending' ? 'Sending…' : 'Send today’s digest now'}
                </button>
              </>
            )}
          </div>
        </div>
        <div className={s.stats}>
          <div className={s.stat}><span className={s.statVal}>{stats?.open ?? '—'}</span><span className={s.statLabel}>Open</span></div>
          <div className={s.stat}><span className={s.statVal}>{stats?.in_progress ?? '—'}</span><span className={s.statLabel}>In progress</span></div>
          <div className={s.stat}>
            <span className={s.statVal}>{minutesLabel(fr?.median_minutes)}</span>
            <span className={s.statLabel}>Typical first reply{fr?.sample ? `, ${fr.sample} conversation${fr.sample === 1 ? '' : 's'}` : ''} (30 days)</span>
          </div>
          <div className={s.stat}>
            <span className={s.statVal}>{sat?.great_pct != null ? `${sat.great_pct}%` : '—'}</span>
            <span className={s.statLabel}>{sat?.rated ? `Rated great, of ${sat.rated} rated` : 'Rated great (no ratings yet)'}</span>
          </div>
        </div>
        <div className={s.toolbar}>
          {/* Left and Right move along the tabs; Tab stops on the chosen one only (inboxKeys.js). */}
          <div className={s.filters} role="tablist" aria-label="Show" ref={filtersRef} onKeyDown={tabListKeys}>
            {FILTERS.map(f => (
              <button key={f.key} type="button" role="tab" aria-selected={filterKey === f.key} tabIndex={filterKey === f.key ? 0 : -1}
                className={`${s.filter} ${filterKey === f.key ? s.filterOn : ''}`} onClick={() => setFilter(f.key)}>
                {f.label}{f.key === 'waiting' && waitingCount ? ` (${waitingCount})` : ''}
              </button>
            ))}
          </div>
          <div className={s.finders}>
            {/* The search leads: on a phone it takes the line to itself, so its hint is read whole, and Kind sits under it. */}
            <input className={s.search} type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search words, email or number" aria-label="Search conversations" />
            <Select aria-label="Kind" className={`${s.select} ${s.kindPick}`} value={kind} onChange={e => setKind(e.target.value)}>
              <option value="all">All kinds</option>
              {KINDS.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
            </Select>
          </div>
        </div>
        {/* The newest read of the list failed. With no list yet it is the whole answer, and the way to try again.
            With a list on screen the list stays, under one quiet line that says how old it is. */}
        {list.failed != null && (everRead ? (
          <p className={s.listStale} data-list-stale="">
            <span role="status">{isSignedOut(list.failed) ? REFRESH_SIGNED_OUT : REFRESH_FAILED}</span>
            {' '}This list is from <SupportTime value={list.readAt} />.
          </p>
        ) : (
          <div className={s.listFailed} role="alert" data-list-failed="">
            <span>{isSignedOut(list.failed) ? LIST_SIGNED_OUT : LIST_FAILED}</span>
            <button type="button" className={s.btn} onClick={() => refreshAll()} disabled={loading}>Try again</button>
          </div>
        ))}
        {lookupState === 'failed' && (
          <div className={s.lookupFailed} role="alert">
            <span>Couldn’t look up {refNo(askedNo)}.</span>
            <button type="button" className={s.btn} onClick={retryLookup}>Try again</button>
          </div>
        )}
        {firstLoading ? (
          <p className={s.empty}>Loading conversations…</p>
        ) : rows.length === 0 && (lookupState === 'looking' || lookupState === 'none') ? (
          <p className={s.empty} role="status">{lookupState === 'looking' ? `Looking for ${refNo(askedNo)}…` : 'No report has that number.'}</p>
        ) : rows.length === 0 ? (
          // Nothing is said about an empty list unless a read of it worked, and "nobody is waiting" only when that
          // is what the empty list means (the newest read worked, and no search or kind is narrowing it).
          lookupState === 'failed' || !everRead ? null
            : searching ? <p className={s.empty} role="status">Searching…</p>
              : (
                <p className={s.empty}>
                  {filter === 'waiting' && list.failed == null && !q.trim() && kind === 'all' ? 'Nobody is waiting on us. Nice.'
                    : q.trim() ? 'No conversation matches that search.' : 'No conversations here.'}
                </p>
              )
        ) : (
          <>
          {widened && (
            <p className={s.listNote} role="status" data-search-widened="">
              Nothing under “{FILTERS.find(x => x.key === filterKey)?.label || 'this tab'}” matches. These are from every conversation.
            </p>
          )}
          <ul className={s.list}>
            {rows.map(t => {
              // Where its hand-off to the developers stands, while it is with them (handoffCopy).
              const mark = handoffMark(t.handoff_state, t.handoff_self)
              const fresh = isNew(t)                 // the member wrote since it was last opened here
              const hasDraft = drafts.has(t.id)      // words of his are kept for it on this device
              const count = Number(t.message_count)
              const shots = Number(t.picture_count) > 0 ? Number(t.picture_count) : 0   // an older server says nothing: no mark
              return (
              <li key={t.id}>
                <button type="button" className={fresh ? `${s.row} ${s.rowNew}` : s.row} data-ticket={t.id} onClick={() => setOpenId(t.id)}
                  aria-label={`Open: ${refNo(t.public_no) ? `${refNo(t.public_no)} ` : ''}${t.subject}${fresh ? ', new' : ''}${hasDraft ? ', draft' : ''}${mark ? `, ${mark.text}` : ''}${shots ? `, ${pictureCount(shots)}` : ''}`}>
                  <span className={s.rowMain}>
                    <span className={s.rowSubject}>{refNo(t.public_no) && <span className={s.no}>{refNo(t.public_no)}</span>}{t.subject}</span>
                    <span className={s.rowSub}>
                      <span className={s.mono}>{t.email || 'unknown member'}</span>
                      <span>{CATEGORY_LABEL[t.category] || t.category}</span>
                      {Number.isFinite(count) && t.message_count != null && <span>{count} {count === 1 ? 'message' : 'messages'}</span>}
                      {/* a paperclip and how many pictures the conversation holds; nothing for none */}
                      {shots > 0 && (
                        <span className={s.rowPics} role="img" aria-label={pictureCount(shots)} title={pictureCount(shots)} data-pictures={shots}>
                          <UIcon name="paperclip" size={11} gold={false} />{shots}
                        </span>
                      )}
                      {t.rating ? <span className={t.rating === 1 ? s.bad : t.rating === 3 ? s.good : undefined}>Rated {RATING_LABEL[t.rating].toLowerCase()}</span> : null}
                    </span>
                  </span>
                  <span className={s.rowSide}>
                    {fresh && <span className={s.fresh} data-new="">New</span>}
                    {hasDraft && <span className={s.draftMark} data-draft="">Draft</span>}
                    {mark && <span className={`${s.dev} ${mark.tone === 'gold' ? s.devGold : ''}`} data-handoff={t.handoff_state}>{mark.text}</span>}
                    {t.waiting_since ? (
                      <span className={`${s.wait} ${isLongWait(t.waiting_since) ? s.waitLate : ''}`}>
                        Waiting {waitedFor(t.waiting_since)}
                      </span>
                    ) : (
                      <span className={`${s.pill} ${s[`pill_${t.status}`] || ''}`}>
                        {(t.status === 'resolved' && OUTCOME_LABEL[t.outcome]) || STATUS_LABEL[t.status] || t.status}
                      </span>
                    )}
                    {t.priority && t.priority !== 'normal' && <span className={`${s.prio} ${s[`prio_${t.priority}`] || ''}`}>{PRIORITY_LABEL[t.priority]}</span>}
                    <SupportTime value={t.updated_at} className={s.faint} />
                  </span>
                </button>
              </li>
              )
            })}
          </ul>
          {elsewhere > 0 && (
            <p className={s.listNote} data-search-elsewhere="">
              {elsewhere} more under other tabs.{' '}
              <button type="button" className={s.linkBtn} onClick={() => setFilter('all')}>Show all</button>
            </p>
          )}
          </>
        )}
      </section>

      {/* One line every member reads when something is wrong (2026-12-26). Above the old feedback: it is the card
          he reaches for when the same report starts arriving twice. */}
      <Suspense fallback={null}><MemberNotice /></Suspense>

      <section className={s.card} aria-labelledby="fb-title">
        <div className={s.cardHead}>
          <h2 id="fb-title" className={s.cardTitle}>Feedback</h2>
          <div className={s.filters} role="tablist" aria-label="Show feedback" onKeyDown={tabListKeys}>
            <button type="button" role="tab" aria-selected={feedbackFilter === 'new'} tabIndex={feedbackFilter === 'new' ? 0 : -1} className={`${s.filter} ${feedbackFilter === 'new' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('new')}>New ({newFeedback.length})</button>
            <button type="button" role="tab" aria-selected={feedbackFilter === 'all'} tabIndex={feedbackFilter === 'all' ? 0 : -1} className={`${s.filter} ${feedbackFilter === 'all' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('all')}>All feedback</button>
          </div>
        </div>
        {/* Nothing in the app posts here any more: the Help menu's three rows (Report a problem, Share an idea, Ask a
            question) each start a conversation, so this card holds what came in before them. */}
        <p className={s.lede}>Feedback from before the Help menu changed. What members send now (Report a problem, Share an idea, Ask a question) arrives as a conversation, above. A reply here opens a conversation in the member’s Support page and emails them. No reply needed puts it aside without one.</p>
        {feedbackShown.length === 0 ? (
          <p className={s.empty}>{feedbackFilter === 'new' ? 'No new feedback.' : 'No feedback yet.'}</p>
        ) : (
          <ul className={s.fbList}>
            {feedbackShown.map(fb => (
              <FeedbackItem key={fb.id} fb={fb} onOpenTicket={setOpenId} onRead={loadFeedback}
                onReplied={(tid) => { loadFeedback(); refreshAll(); if (tid) setOpenId(tid) }} />
            ))}
          </ul>
        )}
      </section>

      <Suspense fallback={null}><DiscordReports /></Suspense>

      <section className={s.card} aria-labelledby="saved-title">
        <details className={s.savedBox}>
          <summary className={s.cardTitle} id="saved-title">Saved replies ({savedReplies.length})</summary>
          <p className={s.lede}>Save one from any reply you write (“Save as saved reply”). <code>{'{name}'}</code> becomes the member’s first name.</p>
          {savedReplies.length === 0 ? <p className={s.empty}>None yet.</p> : (
            <ul className={s.savedList}>
              {savedReplies.map(r => (
                <li key={r.id}>
                  <span className={s.savedTitle}>{r.title}</span>
                  <span className={s.savedBody}>{r.body}</span>
                  <button type="button" className={s.quiet} onClick={() => deleteSaved(r.id)} aria-label={`Delete saved reply ${r.title}`}>Delete</button>
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>

      <Suspense fallback={null}><WhatsNewEditor /></Suspense>

      {openId && (
        <TicketDrawer key={openId} ticketId={openId} onClose={() => setOpenId(null)} onChanged={refreshAll} onOpenTicket={setOpenId}
          onMissing={conversationMissing} savedReplies={savedReplies} onSavedRepliesChanged={loadSaved} draftOwner={draftOwner} />
      )}
    </div>
  )
}
