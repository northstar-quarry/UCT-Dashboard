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
 * report is with them ("Dev: queued" ... and, in gold, "Fixed, tell them"), and the "With developers" tab lists those.
 *
 * Release 4 (2026-12-24): a report about one chart bar carries that bar. "What was sent" has a "Bar" row (the sentence
 * the member read), and directly under that block sits "Check this bar" (BarCheck: read only, and it sends nothing).
 *
 * 2026-12-26: a report can carry one short recording of the member's tab. "What was sent" has a "Recording" row, and
 * the recording itself plays from under the report's first message (ClipChip), beside its picture.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import UIcon from '../ui/UIcon'
import Select from '../ui/Select'
import Textarea from '../ui/Textarea'
import { isAppVisible } from '../../lib/deskVisibility'
import { parseServerTime, timeAgo } from '../../lib/serverTime'
import { recordingHolder, recordingOf } from '../../lib/supportThread'
import ClipChip from '../help/recording/ClipChip'
import BarCheck from './BarCheck'
import HandoffPanel from './HandoffPanel'
import { WITH_DEVELOPERS_LABEL, handoffMark, isWithDevelopers } from './handoffCopy'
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
const CATEGORY_LABEL = { bug: 'Broken', question: 'Question', account: 'Account', feature: 'Idea', other: 'Other', general: 'General' }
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

/** Waiting tickets first, the longest wait at the top; then the rest by last activity. */
export function sortForInbox(tickets) {
  return [...tickets].sort((a, b) => {
    const wa = a.waiting_since ? parseServerTime(a.waiting_since) : null
    const wb = b.waiting_since ? parseServerTime(b.waiting_since) : null
    if (wa != null && wb != null) return wa - wb
    if (wa != null) return -1
    if (wb != null) return 1
    return (parseServerTime(b.updated_at) || 0) - (parseServerTime(a.updated_at) || 0)
  })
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

async function postJSON(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(String(r.status))
  return r.json().catch(() => ({}))
}

// ── One conversation ─────────────────────────────────────────────────────────

export function TicketDrawer({ ticketId, onClose, onChanged, onOpenTicket, onMissing, savedReplies, onSavedRepliesChanged }) {
  const [thread, setThread] = useState(null)
  const [state, setState] = useState('loading')   // loading | ready | missing (no such conversation) | failed (the read failed)
  const [attachments, setAttachments] = useState({})
  const [mode, setMode] = useState('reply')       // reply | note
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [savingAs, setSavingAs] = useState(null)  // null, or the name being typed for "Save as saved reply"
  const [outcome, setOutcome] = useState('')      // "Close as": '' leaves it open; fixed | answered | planned | not_planned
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

  useEffect(() => { setText(''); setError(''); setMode('reply'); setSavingAs(null); setOutcome(''); load() }, [load])
  useEffect(() => { endRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }) }, [thread?.messages?.length])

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
          || handoffStamp(d.handoff) !== handoffStamp(prev.handoff))) load(true)
      }).catch(() => {})
    }, 4000)
    return () => clearInterval(iv)
  }, [ticketId, load])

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

  async function setField(patch) {
    const t = thread.ticket
    try {
      await postJSON(`/api/auth/admin/tickets/${ticketId}/status`, { status: patch.status ?? t.status, priority: patch.priority ?? t.priority ?? 'normal' })
      await load(true)
      onChanged?.()
    } catch { setError('That change didn’t save. Try again.') }
  }

  // "Close as" belongs to a reply on an open conversation; a note never closes anything. Fixed and Answered can close
  // with no words (nothing is added to the thread and no email goes out); Planned and Not planned need the line.
  const closing = mode === 'reply' && thread?.ticket?.status !== 'resolved' ? outcome : ''
  const closesBare = Boolean(closing) && !NEEDS_A_LINE.has(closing) && !text.trim()   // the button reads "Close"
  const canSend = Boolean(text.trim()) || closesBare

  async function send() {
    const body = text.trim()
    if (!canSend || sending) return
    setSending(true)
    setError('')
    try {
      await postJSON(`/api/auth/admin/tickets/${ticketId}/reply`, {
        message: body, note: mode === 'note', resolve: false, ...(closing ? { outcome: closing } : null),
      })
      setText('')
      setOutcome('')
      await load(true)
      onChanged?.()
    } catch {
      setError(mode === 'note' ? 'The note didn’t save. It is still in the box.'
        : body ? 'The reply didn’t send. It is still in the box.' : 'That didn’t close. Try again.')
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
  // Planned and Not planned answer an idea. `kind` is the server's; a row from before kinds reads its category.
  const isIdea = t?.kind ? t.kind === 'idea' : t?.category === 'feature'
  const showCloseAs = mode === 'reply' && t?.status !== 'resolved'

  return (
    <>
      <div className={s.backdrop} onClick={onClose} />
      <aside ref={drawerRef} tabIndex={-1} className={`uct-sig ${s.drawer}`} role="dialog" aria-modal="true" aria-label="Conversation"
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
        <div className={s.drawerHead}>
          <span className={s.drawerKicker}>Conversation</span>
          <button type="button" className={s.iconBtn} onClick={onClose} aria-label="Close"><UIcon name="x" size={14} gold={false} /></button>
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
          <div className={s.drawerBody}>
            <h2 className={s.subject}>{no && <span className={s.no}>{no}</span>}{t.subject}</h2>
            <div className={s.who}>
              <span className={s.whoName}>{t.user_display_name || t.email || 'Member'}</span>
              {t.email && <span className={s.mono}>{t.email}</span>}
            </div>
            {member && (
              <div className={s.memberStrip}>
                <span>{member.plan ? `${member.plan === 'pro' ? 'Pro' : member.plan}${member.plan_status && member.plan_status !== 'active' ? ` · ${member.plan_status}` : ''}` : 'No plan'}</span>
                {member.joined_at && <span>Joined {timeAgo(member.joined_at)}</span>}
                {member.last_login_at && <span>Last in {timeAgo(member.last_login_at)}</span>}
              </div>
            )}
            {member?.other_tickets?.length > 0 && (
              <details className={s.others}>
                <summary>{member.other_tickets.length} other conversation{member.other_tickets.length === 1 ? '' : 's'}</summary>
                <ul>
                  {member.other_tickets.map(o => (
                    <li key={o.id}>
                      <button type="button" className={s.linkBtn} onClick={() => onOpenTicket?.(o.id)}>
                        {refNo(o.public_no) && <span className={s.no}>{refNo(o.public_no)}</span>}{o.subject}
                      </button>
                      <span className={s.faint}>{STATUS_LABEL[o.status] || o.status} · {timeAgo(o.created_at)}</span>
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
            <HandoffPanel ticketId={ticketId} handoff={thread.handoff} kind={isIdea ? 'idea' : 'problem'}
              onChanged={handoffChanged} onUseLine={takeLine} />

            <div className={s.controls}>
              <label className={s.control}>
                <span>Status</span>
                <Select aria-label="Ticket status" className={s.select} value={t.status} onChange={e => setField({ status: e.target.value })}>
                  {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </label>
              <label className={s.control}>
                <span>Priority</span>
                <Select aria-label="Ticket priority" className={s.select} value={t.priority || 'normal'} onChange={e => setField({ priority: e.target.value })}>
                  {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </label>
            </div>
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
                      <span className={s.faint}>{timeAgo(m.created_at)}</span>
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
                    {seenByMember && m === lastOurs && <div className={s.receipt}><UIcon name="check" size={11} gold={false} /> Seen by member</div>}
                  </li>
                )
              })}
              <div ref={endRef} />
            </ol>

            <div className={s.composer}>
              <div className={s.modeTabs} role="tablist" aria-label="Write">
                <button type="button" role="tab" aria-selected={mode === 'reply'} className={`${s.modeTab} ${mode === 'reply' ? s.modeOn : ''}`} onClick={() => setMode('reply')}>Reply to member</button>
                <button type="button" role="tab" aria-selected={mode === 'note'} className={`${s.modeTab} ${mode === 'note' ? s.modeOn : ''}`} onClick={() => setMode('note')}>Internal note</button>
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
                placeholder={mode === 'note' ? 'Only the team sees this. Nothing is emailed.' : `Write to ${firstName || 'the member'}. They get an email with a link.`}
                aria-describedby={showCloseAs && NEEDS_A_LINE.has(outcome) ? 'inbox-close-as-hint' : undefined}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } }}
              />
              {error && <p className={s.error} role="alert">{error}</p>}
              <div className={s.actions}>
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
                  {sending ? (text.trim() ? 'Sending…' : 'Closing…') : mode === 'note' ? 'Add note'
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
        <span className={`${s.faint} ${s.push}`}>{timeAgo(fb.created_at)}</span>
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

export default function SupportInbox({ stats, onStatsChanged }) {
  const [tickets, setTickets] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState(null)   // null until the first load decides: waiting if anyone waits, else all
  const [q, setQ] = useState('')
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
  const setOpenId = useCallback((id) => { if (id) setNotFound(false); writeT(id) }, [writeT])
  const conversationMissing = useCallback(() => { setNotFound(true); writeT(null) }, [writeT])
  // A `t` that cannot be a ticket id never reaches the server: it is a conversation that does not exist. The line
  // is said on this render (state adjusted while rendering, as AuthGuard does); the effect only tidies the address.
  const badLink = Boolean(tParam) && !openId
  if (badLink && !notFound) setNotFound(true)
  useEffect(() => { if (badLink) writeT(null) }, [badLink, writeT])

  // Closing the drawer puts focus back on the row that opened it (the card's title when that row is not in view).
  const inboxRef = useRef(null)
  const titleRef = useRef(null)
  const lastOpenRef = useRef(null)
  useEffect(() => {
    if (openId) { lastOpenRef.current = openId; return }
    const id = lastOpenRef.current
    if (!id) return
    lastOpenRef.current = null
    const row = [...(inboxRef.current?.querySelectorAll('button[data-ticket]') || [])].find(b => b.dataset.ticket === id)
    ;(row || titleRef.current)?.focus?.()
  }, [openId])

  const loadTickets = useCallback(() => {
    setLoading(true)
    return fetch('/api/auth/admin/tickets?limit=200')
      .then(r => (r.ok ? r.json() : []))
      .then(d => {
        const list = Array.isArray(d) ? d : []
        setTickets(list)
        setFilter(f => f ?? (list.some(t => t.waiting_since) ? 'waiting' : 'all'))
      })
      .catch(() => setTickets([]))
      .finally(() => setLoading(false))
  }, [])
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

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase()
    const f = filter || 'all'
    return sortForInbox(tickets).filter(t => {
      if (f === 'waiting' && !t.waiting_since) return false
      if (f === 'handoff' && !isWithDevelopers(t.handoff_state)) return false
      if (f !== 'waiting' && f !== 'handoff' && f !== 'all' && t.status !== f) return false
      if (!term) return true
      return matchesSearch(t, term)
    })
  }, [tickets, filter, q])
  const waitingCount = tickets.filter(t => t.waiting_since).length

  // A number a member quotes ("R-1042") names one conversation, and the list is only the 200 newest. When no loaded
  // row has that number the server is asked for it (?no=). The row it finds leads the list whatever tab is open, and
  // so does a loaded row with exactly that number: a closed report is not "Waiting on us", and its number still finds it.
  const askedNo = askedNumber(q)
  const loadedExact = useMemo(
    () => (askedNo ? tickets.find(t => Number(t.public_no) === askedNo) || null : null), [tickets, askedNo])
  const mustAsk = askedNo > 0 && !loadedExact && !(loading && tickets.length === 0)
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
  // stats have not arrived. Nothing is said until one of them has an answer.
  const listReady = !(loading && tickets.length === 0)
  const waitingNow = stats?.waiting ?? (listReady ? waitingCount : null)
  const oldestWaitAt = stats?.waiting != null
    ? stats.oldest_waiting_at
    : sortForInbox(tickets).find(t => t.waiting_since)?.waiting_since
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
            {waitingNow != null && (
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
            <span className={s.statLabel}>First reply, median{fr?.sample ? ` of ${fr.sample}` : ''} (30 days)</span>
          </div>
          <div className={s.stat}>
            <span className={s.statVal}>{sat?.great_pct != null ? `${sat.great_pct}%` : '—'}</span>
            <span className={s.statLabel}>{sat?.rated ? `Rated great, of ${sat.rated} rated` : 'Rated great (no ratings yet)'}</span>
          </div>
        </div>
        <div className={s.toolbar}>
          <div className={s.filters} role="tablist" aria-label="Show" ref={filtersRef}>
            {FILTERS.map(f => (
              <button key={f.key} type="button" role="tab" aria-selected={filterKey === f.key}
                className={`${s.filter} ${filterKey === f.key ? s.filterOn : ''}`} onClick={() => setFilter(f.key)}>
                {f.label}{f.key === 'waiting' && waitingCount ? ` (${waitingCount})` : ''}
              </button>
            ))}
          </div>
          <input className={s.search} type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search subject, email or number" aria-label="Search conversations" />
        </div>
        {lookupState === 'failed' && (
          <div className={s.lookupFailed} role="alert">
            <span>Couldn’t look up {refNo(askedNo)}.</span>
            <button type="button" className={s.btn} onClick={retryLookup}>Try again</button>
          </div>
        )}
        {loading && tickets.length === 0 ? (
          <p className={s.empty}>Loading conversations…</p>
        ) : rows.length === 0 && (lookupState === 'looking' || lookupState === 'none') ? (
          <p className={s.empty} role="status">{lookupState === 'looking' ? `Looking for ${refNo(askedNo)}…` : 'No report has that number.'}</p>
        ) : rows.length === 0 ? (
          lookupState === 'failed' ? null
            : <p className={s.empty}>{filter === 'waiting' ? 'Nobody is waiting on us. Nice.' : 'No conversations here.'}</p>
        ) : (
          <ul className={s.list}>
            {rows.map(t => {
              // Where its hand-off to the developers stands, while it is with them (handoffCopy).
              const mark = handoffMark(t.handoff_state, t.handoff_self)
              return (
              <li key={t.id}>
                <button type="button" className={s.row} data-ticket={t.id} onClick={() => setOpenId(t.id)}
                  aria-label={`Open: ${refNo(t.public_no) ? `${refNo(t.public_no)} ` : ''}${t.subject}${mark ? `, ${mark.text}` : ''}`}>
                  <span className={s.rowMain}>
                    <span className={s.rowSubject}>{refNo(t.public_no) && <span className={s.no}>{refNo(t.public_no)}</span>}{t.subject}</span>
                    <span className={s.rowSub}>
                      <span className={s.mono}>{t.email || 'unknown member'}</span>
                      <span>{CATEGORY_LABEL[t.category] || t.category}</span>
                      <span>{t.message_count} msg</span>
                      {t.rating ? <span className={t.rating === 1 ? s.bad : t.rating === 3 ? s.good : undefined}>Rated {RATING_LABEL[t.rating].toLowerCase()}</span> : null}
                    </span>
                  </span>
                  <span className={s.rowSide}>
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
                    <span className={s.faint}>{timeAgo(t.updated_at)}</span>
                  </span>
                </button>
              </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* One line every member reads when something is wrong (2026-12-26). Above the old feedback: it is the card
          he reaches for when the same report starts arriving twice. */}
      <Suspense fallback={null}><MemberNotice /></Suspense>

      <section className={s.card} aria-labelledby="fb-title">
        <div className={s.cardHead}>
          <h2 id="fb-title" className={s.cardTitle}>Feedback</h2>
          <div className={s.filters} role="tablist" aria-label="Show feedback">
            <button type="button" role="tab" aria-selected={feedbackFilter === 'new'} className={`${s.filter} ${feedbackFilter === 'new' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('new')}>New ({newFeedback.length})</button>
            <button type="button" role="tab" aria-selected={feedbackFilter === 'all'} className={`${s.filter} ${feedbackFilter === 'all' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('all')}>All feedback</button>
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
          onMissing={conversationMissing} savedReplies={savedReplies} onSavedRepliesChanged={loadSaved} />
      )}
    </div>
  )
}
