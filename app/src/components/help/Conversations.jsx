// The member's own conversations, inside the report panel (2026-12-26): the list, and one of them with its reply
// box. A member reads our reply and answers it where they are, without leaving the page they were on. The Support
// page (pages/Support.jsx) shows the same conversations with the same rules: both read lib/supportThread.js, and
// both talk to the same routes, so neither can say something the other does not.
//
// A lazy chunk of its own (ReportPanel.jsx asks for it the first time the list is opened).
// The frame is the panel's: this file says what its title is, and where Back goes, through `onHead`.
// Focus: a page that comes on screen takes focus itself (the control that asked for it is gone), and so does an
// answer whose buttons leave with it ("Yes, it's fixed"). It never falls to the page under the panel.
//
// ⛔ THE LIST SHOWS THE NEWEST 20 (2026-12-26), then "Show more" brings 20 more at a time; the first row it brings
// takes focus (the button may have gone with the press). Past 20 the link in the foot reads "See all on the Support
// page".
// ⛔ A REPLY THAT ARRIVES WHILE A CONVERSATION IS OPEN NEVER MOVES WHAT THE MEMBER IS READING. It is said to a screen
// reader; the conversation follows it down only when the member was already at the newest message (within about
// 80 px). Further up, a small "New reply" button takes them there, and goes.
// ⛔ A PICTURE THAT DID NOT UPLOAD IS NOT THROWN AWAY. The reply it belonged to has gone, so it waits with the reply
// box: "Try again" puts it under THAT reply (never a new message), "Remove" lets it go.
// ⛔ ONE WORD FOR A PICTURE, ONE WAY OF SAYING A TIME: lib/supportWords.js and components/ui/SupportTime.jsx, which
// the Support page uses too.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mutate as swrMutate } from 'swr'
import SupportTime from '../ui/SupportTime'
import UIcon from '../ui/UIcon'
import { SUPPORT_UNREAD_KEY } from '../../hooks/useSupportUnread'
import { isAppVisible } from '../../lib/deskVisibility'
import { SUPPORT_MESSAGE_MAX, refusalLine } from '../../lib/supportLimits'
import {
  ACCEPTED_IMAGE_TYPES, FIX_ASK, FIX_NO, FIX_YES, FIX_YES_FAILED, FIX_YES_HEARD, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES,
  RATING_OPTIONS, STILL_WRONG_MESSAGE, STILL_WRONG_NEXT, asksIfFixed, closedLine, confirmFixed, extractDiagnostics,
  fetchRecording, hasFinePointer, hasNewReply, isClosed, markSeen, recordingHolder, releaseAll, reportNote, restAfterSend,
  splitUrgent, uploadEach,
  isAcceptedPicture,
} from '../../lib/supportThread'
import {
  ADD_PICTURES, ADD_PICTURES_NAME, NEW_REPLY_JUMP, NEW_REPLY_SPOKEN, NEW_REPORT, PICTURE_KIND_REFUSED, PICTURE_ONLY_WORDS, SIGNED_OUT_SEND,
  WHAT_WE_SENT, isSignedOut, picturesNotUploaded, tooManyPictures,
} from '../../lib/supportWords'
import { knownIssueLine } from './knownIssue'
import { markDrop, watchPictures } from './pictureDrop'
import ClipChip from './recording/ClipChip'
import { replyDraft, setReplyDraft } from './reportDraft'
import { onRecordingArrived } from './reportOutbox'
import {
  CONV_EMPTY, CONV_LOADING, CONV_LOAD_FAILED, CONV_MORE, CONV_NEW_REPLY, CONV_OPEN_PAGE, CONV_PAGE, CONV_RETRY,
  CONV_SEE_ALL, DROP_PICTURES_HERE, PICTURES_REMOVE, PICTURES_RETRY, PICTURES_RETRYING,
  PICTURES_STUCK_NAME, RATE_ASK, RATE_CHANGE, RATE_FAILED, RATE_GROUP, REOPEN_FAILED, REOPEN_LABEL,
  REOPEN_MESSAGE, REPLY_FAILED, REPLY_KEPT, REPLY_KEYS, REPLY_LABEL, REPLY_PLACEHOLDER, REPLY_SEND, REPLY_SENDING,
  REPORTS_HREF, REPORTS_TITLE, SEEN_BY_SUPPORT, SOLVED_ASK, SOLVED_FAILED, SOLVED_NO, SOLVED_YES, THREAD_FAILED,
  THREAD_LOADING, THREAD_MESSAGES, THREAD_MISSING, pictureName, picturesRetried, picturesStillHere, ratedLine, reportLabel,
} from './reportCopy'
import panel from './ReportPanel.module.css'
import css from './Conversations.module.css'

/** Where a report stands, in the SERVER's word. Green for Fixed alone, brighter when the last word is ours. */
function StatusWord({ word }) {
  if (!word) return null
  const tone = word === 'Fixed' ? 'done' : word === 'We replied' ? 'ours' : undefined
  return <span className={css.word} data-tone={tone} data-status-word="">{word}</span>
}

function KnownLine({ status }) {
  const line = knownIssueLine(status)
  return line ? <p role="status" className={panel.known} data-report-known="">{line}</p> : null
}

/** The panel's own element (the card or the sheet) around `el`; `el` itself where there is none. */
const panelOf = (el) => (el && typeof el.closest === 'function' ? el.closest('[role="dialog"]') || el : null)
/** A member is "at the newest message" when it is this close to the foot of what they are reading. */
const NEAR_END_PX = 80

// ── The list ─────────────────────────────────────────────────────────────────────────────────────────────────────

function ListPage({ layout, status, list, shown = CONV_PAGE, onMore, onRetry, onOpen, onWrite, onSupport }) {
  const { state, tickets } = list
  const rows = tickets.slice(0, shown)
  const pageRef = useRef(null)
  // Nothing can be attached to the list: a file dropped on it is refused, instead of opening in the tab and taking
  // the page with it (pictureDrop.js).
  useEffect(() => watchPictures(panelOf(pageRef.current), { accepts: () => false }), [layout])
  return (
    <div ref={pageRef} className={css.page} data-layout={layout} data-report-page="list">
      <div className={css.scroll} tabIndex={-1} data-report-focus="" role="region" aria-label={REPORTS_TITLE}
        aria-busy={state === 'loading' ? 'true' : undefined}>
        <KnownLine status={status} />
        {state === 'loading' ? (
          <ul className={css.list} aria-label={CONV_LOADING}>
            {[0, 1, 2].map((i) => <li key={i} className={css.ghost} aria-hidden="true" />)}
          </ul>
        ) : state === 'error' ? (
          <div className={css.empty} role="alert">
            <span>{CONV_LOAD_FAILED}</span>
            <button type="button" className={panel.btn} onClick={onRetry}>{CONV_RETRY}</button>
          </div>
        ) : tickets.length === 0 ? (
          <p className={css.empty}>{CONV_EMPTY}</p>
        ) : (
          <ul className={css.list}>
            {rows.map((t) => {
              const { urgent, subject } = splitUrgent(t.subject)
              const fresh = hasNewReply(t)
              const note = reportNote(t)
              return (
                <li key={t.id}>
                  <button type="button" className={css.row} data-ticket={t.id} data-fresh={fresh ? '' : undefined}
                    onClick={() => onOpen(t)}>
                    <span className={css.rowTop}>
                      <span className={css.no}>{reportLabel(t.kind, t.public_no)}</span>
                      <StatusWord word={t.status_word} />
                      {fresh ? <span className={css.fresh}>{CONV_NEW_REPLY}</span> : null}
                      {urgent ? <span className={css.urgent}>Urgent</span> : null}
                      <SupportTime className={css.when} value={t.updated_at} />
                    </span>
                    <span className={css.subject}>{subject || 'Untitled'}</span>
                    {note ? <span className={css.note}>{note}</span> : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {state === 'idle' && tickets.length > rows.length ? (
          <button type="button" className={`${panel.btn} ${css.more}`} data-report-more="" onClick={onMore}>{CONV_MORE}</button>
        ) : null}
      </div>
      <div className={css.foot}>
        <button type="button" className={panel.btnBright} onClick={() => onWrite('problem')}>{NEW_REPORT}</button>
        <a className={css.link} href={REPORTS_HREF} onClick={onSupport}>
          {tickets.length > CONV_PAGE ? CONV_SEE_ALL : CONV_OPEN_PAGE}
        </a>
      </div>
    </div>
  )
}

// ── One message ──────────────────────────────────────────────────────────────────────────────────────────────────

function Message({ m, pictures, recording, receipt }) {
  const [showDiag, setShowDiag] = useState(false)
  const [bigId, setBigId] = useState(null)
  const { body, diag } = extractDiagnostics(m.message)
  const fromUs = m.sender_role === 'admin'
  return (
    <li className={css.msg} data-from={fromUs ? 'us' : 'you'}>
      <div className={css.msgMeta}>
        <span className={css.msgSender}>{fromUs ? (m.display_name ? `${m.display_name} · UCT support` : 'UCT support') : 'You'}</span>
        <SupportTime className={css.msgTime} value={m.created_at} />
      </div>
      {body ? <div className={css.msgText}>{body}</div> : null}
      {diag ? (
        <div className={css.diag}>
          <button type="button" className={css.diagToggle} aria-expanded={showDiag} onClick={() => setShowDiag((s) => !s)}>
            <UIcon name={showDiag ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
            {WHAT_WE_SENT}
          </button>
          {showDiag ? <pre className={css.diagCode}>{diag}</pre> : null}
        </div>
      ) : null}
      {pictures?.length > 0 ? (
        <div className={css.shots}>
          {pictures.map((a) => (
            <button key={a.id} type="button" className={css.shot} data-big={bigId === a.id ? '' : undefined}
              aria-expanded={bigId === a.id} aria-label={pictureName(a.filename)}
              onClick={() => setBigId(bigId === a.id ? null : a.id)}>
              <img src={a.url} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      ) : null}
      {recording ? <ClipChip recording={recording} /> : null}
      {receipt ? <div className={css.seen}><UIcon name="check" size={11} gold={false} /> {receipt}</div> : null}
    </li>
  )
}

// ── "How did we do?": one tap ────────────────────────────────────────────────────────────────────────────────────

function QuickRating({ ticketId, rating, onRated }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const changeRef = useRef(null)
  const groupRef = useRef(null)
  const moved = useRef('')            // where focus goes once the row has changed under it: 'change' | 'group'
  const showLine = Boolean(rating) && !editing
  useEffect(() => {
    const to = moved.current
    moved.current = ''
    if (to === 'change') changeRef.current?.focus({ preventScroll: true })
    else if (to === 'group') groupRef.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [showLine])
  async function rate(value) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const r = await fetch(`/api/auth/tickets/${ticketId}/rating`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // no comment is offered here, so none is sent: one written on the Support page is the server's to keep
        body: JSON.stringify({ rating: value }),
      })
      if (!r.ok) throw new Error(String(r.status))
      moved.current = 'change'
      setEditing(false)
      await onRated?.()
    } catch {
      moved.current = ''
      setError(RATE_FAILED)
    } finally {
      setBusy(false)
    }
  }
  if (showLine) {
    const label = RATING_OPTIONS.find((o) => o.value === rating)?.label || ''
    return (
      <div className={css.ask} data-thread-rated="">
        <span>{ratedLine(label)}</span>
        <button ref={changeRef} type="button" className={css.quiet}
          onClick={() => { moved.current = 'group'; setEditing(true) }}>{RATE_CHANGE}</button>
      </div>
    )
  }
  return (
    <div className={css.ask} data-thread-rate="">
      <span id={`rate-${ticketId}`}>{RATE_ASK}</span>
      <span ref={groupRef} className={css.askActions} role="group" aria-label={RATE_GROUP}>
        {RATING_OPTIONS.map((o) => (
          <button key={o.value} type="button" className={panel.btn} aria-pressed={rating === o.value}
            aria-disabled={busy ? 'true' : undefined} onClick={() => rate(o.value)}>{o.label}</button>
        ))}
      </span>
      {error ? <span role="alert" className={css.bad}>{error}</span> : null}
    </div>
  )
}

// ── One conversation ─────────────────────────────────────────────────────────────────────────────────────────────

function ThreadPage({ id, layout, onTicket }) {
  const [thread, setThread] = useState(null)
  const [pictures, setPictures] = useState({})
  const [recording, setRecording] = useState(null)    // { of, clip }: the recording of the report `of`, as the server has it
  const [state, setState] = useState('loading')       // 'loading' | 'idle' | 'missing' | 'error'
  const [reply, setReply] = useState(() => replyDraft(id))
  const [files, setFiles] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')                 // a line over the reply box ("Reopened. Tell us what you still see.")
  const [heard, setHeard] = useState('')               // said to a screen reader alone: an answer whose buttons left with it
  const [settle, setSettle] = useState(0)              // goes up when an answer took its own buttons away
  // pictures of replies that have gone, which did not upload: [{ id, file, previewUrl, messageId }], each waiting to
  // go under its own reply
  const [stuck, setStuck] = useState([])
  const [retrying, setRetrying] = useState(false)
  const [tries, setTries] = useState(0)                // goes up when a try leaves some behind: the line is said again
  const [jump, setJump] = useState(false)              // a reply came in while the member was reading further up
  const [newSaid, setNewSaid] = useState('')           // "New reply from support", for a screen reader
  const [dropping, setDropping] = useState(false)      // files are being dragged over the conversation
  const [fine] = useState(hasFinePointer)
  const pageRef = useRef(null)
  const scrollRef = useRef(null)
  const textRef = useRef(null)
  const fileRef = useRef(null)
  const replyNow = useRef(reply)                       // what the box holds now, for a send that lands after more was typed
  const sending = useRef(null)                         // the words on their way to the server, or null
  const loads = useRef(0)                              // how many loads have been asked for: only the newest is shown
  const nearEnd = useRef(true)                         // the member was at the newest message when they last scrolled
  const seenCount = useRef(0)                          // how many messages the conversation had when last drawn
  const latest = useRef({ thread: null, files: [], stuck: [] })
  useEffect(() => { latest.current = { thread, files, stuck } }, [thread, files, stuck])
  useEffect(() => () => releaseAll([...latest.current.files, ...latest.current.stuck]), [])

  const load = useCallback(({ quiet = false } = {}) => {
    // an older load that answers late must not cover a message that has just been sent
    loads.current += 1
    const mine = loads.current
    return Promise.all([
      fetch(`/api/auth/tickets/${id}`).then((r) => {
        if (r.status === 404) return 'missing'
        if (!r.ok) throw new Error(String(r.status))
        return r.json()
      }),
      fetch(`/api/auth/tickets/${id}/attachments`).then((r) => (r.ok ? r.json() : { attachments: [] })).catch(() => ({ attachments: [] })),
      fetchRecording(id),
    ])
      .then(([t, atts, clip]) => {
        if (mine !== loads.current) return
        if (t === 'missing') { setThread(null); setState('missing'); return }
        setThread(t)
        setState('idle')
        if (t?.ticket) {
          markSeen(t.ticket.id, t.ticket.updated_at)
          onTicket?.(t.ticket)
        }
        swrMutate(SUPPORT_UNREAD_KEY)   // opening it read our reply: the count in the Help menu and the nav catches up now
        const map = {}
        for (const a of atts?.attachments || []) (map[a.message_id] ||= []).push(a)
        setPictures(map)
        // one that did not answer this time keeps the one already shown
        if (clip) setRecording({ of: id, clip })
      })
      .catch(() => { if (!quiet && mine === loads.current) setState('error') })
  }, [id, onTicket])
  useEffect(() => { load() }, [load])
  // A recording goes up after the report's words, and takes a while: a conversation opened meanwhile shows it the
  // moment it has arrived.
  useEffect(() => {
    let gone = false
    const stop = onRecordingArrived((reportId) => {
      if (String(reportId) !== String(id)) return
      fetchRecording(id).then((clip) => { if (!gone && clip) setRecording({ of: id, clip }) })
    })
    return () => { gone = true; stop() }
  }, [id])
  const retry = () => { setState('loading'); load() }

  // While it is open, look for a new message or a change of status every 5 s, only while the app is visible.
  useEffect(() => {
    if (state === 'missing') return undefined        // it is gone: there is nothing to look for
    let stopped = false
    const tick = () => {
      if (!isAppVisible()) return
      fetch(`/api/auth/tickets/${id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (stopped || !d) return
          const prev = latest.current.thread
          // (attachment_count: a picture we attach to a reply arrives a moment after the reply, with no new message)
          const changed = !prev || d.messages?.length !== prev.messages?.length || d.ticket?.status !== prev.ticket?.status
            || d.ticket?.status_word !== prev.ticket?.status_word || d.ticket?.admin_seen_at !== prev.ticket?.admin_seen_at
            || d.ticket?.fix_confirmed !== prev.ticket?.fix_confirmed
            || (d.ticket?.attachment_count ?? null) !== (prev.ticket?.attachment_count ?? null)
          if (changed) load({ quiet: true })
        })
        .catch(() => { /* the next look tries again */ })
    }
    const timer = setInterval(tick, 5000)
    return () => { stopped = true; clearInterval(timer) }
  }, [id, load, state])

  // The newest message is the one in view as the conversation opens, and after the member's own reply. A reply of
  // OURS that arrives while it is open is said to a screen reader, and is followed down only when the member was
  // already at the newest message: someone reading further up keeps their place and gets a button to go there.
  const count = thread?.messages?.length || 0
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !count) return
    const before = seenCount.current
    seenCount.current = count
    const fresh = before > 0 && count > before ? thread.messages.slice(before) : []
    const fromUs = fresh.some((m) => m.sender_role === 'admin')
    const mine = fresh.some((m) => m.sender_role !== 'admin')
    if (fromUs) setNewSaid(NEW_REPLY_SPOKEN)
    if (!fromUs || mine || nearEnd.current) {
      el.scrollTop = el.scrollHeight
      nearEnd.current = true
      setJump(false)
      return
    }
    setJump(true)
    // only a change in how many messages there are is a reason to move (or not move) the conversation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count])
  // the line is taken back after a moment, so the next reply is a change a screen reader announces again
  useEffect(() => {
    if (!newSaid) return undefined
    const timer = setTimeout(() => setNewSaid(''), 4000)
    return () => clearTimeout(timer)
  }, [newSaid])
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX
    if (!nearEnd.current) return
    // they got there themselves: the button goes, and if it held focus the messages take it (never the page under)
    if (document.activeElement?.closest?.('[data-thread-jump]')) el.focus({ preventScroll: true })
    setJump(false)
  }
  /** "New reply": down to it, and the button goes. Focus is moved first, so it never falls to the page's body. */
  const toNewest = () => {
    const el = scrollRef.current
    ;(fine ? textRef.current : el)?.focus({ preventScroll: true })
    if (el) el.scrollTop = el.scrollHeight
    nearEnd.current = true
    setJump(false)
  }

  // With a keyboard, the reply box takes focus once the conversation is there (on a touch screen it would raise
  // the keyboard over the messages, so the messages keep it).
  const loaded = state === 'idle' && Boolean(thread)
  useEffect(() => {
    if (loaded && fine && document.activeElement === scrollRef.current) textRef.current?.focus({ preventScroll: true })
  }, [loaded, fine])
  // An answer whose buttons left with it: focus stays in the panel.
  useEffect(() => {
    if (!settle) return
    const dialog = pageRef.current?.closest('[role="dialog"]')
    if (dialog && dialog.contains(document.activeElement)) return
    const to = fine ? textRef.current : scrollRef.current
    ;(to || scrollRef.current)?.focus({ preventScroll: true })
  }, [settle, fine])

  // The draft a closed panel keeps is what has NOT gone: while a reply is on its way, only the words typed after it.
  // (A member who leaves before it answers and comes back finds an empty box, never the reply to send a second time.)
  const write = (value) => {
    replyNow.current = value
    setReply(value)
    setReplyDraft(id, sending.current == null ? value : restAfterSend(value, sending.current))
  }

  const addFiles = (picked) => {
    setError('')
    const additions = []
    let why = ''
    for (const f of picked) {
      if (!f.type.startsWith('image/')) { why = 'Only images can be attached.'; continue }
      if (!isAcceptedPicture(f)) { why = PICTURE_KIND_REFUSED; continue }
      if (f.size > MAX_ATTACHMENT_BYTES) { why = `"${f.name}" is over 5 MB.`; continue }
      additions.push({ id: Math.random().toString(36).slice(2), file: f, previewUrl: URL.createObjectURL(f) })
    }
    const room = Math.max(0, MAX_ATTACHMENTS - files.length)
    if (room < additions.length) {
      why = tooManyPictures(MAX_ATTACHMENTS)
      releaseAll(additions.slice(room))
    }
    if (why) setError(why)
    if (additions.length && room) setFiles([...files, ...additions.slice(0, room)])
  }
  const addNow = useRef(addFiles)
  useLayoutEffect(() => { addNow.current = addFiles })
  const removeFile = (fid) => {
    const gone = files.find((p) => p.id === fid)
    if (gone) releaseAll([gone])
    setFiles(files.filter((p) => p.id !== fid))
    textRef.current?.focus({ preventScroll: true })
  }
  // Pictures pasted while the conversation has focus, or dropped anywhere on it, go to the reply box (pictureDrop.js
  // watches the panel's own element; pasted words go into the box as they always did). Until the conversation is
  // there, a dropped file is refused instead of opening in the tab.
  useEffect(() => {
    const el = panelOf(pageRef.current)
    if (!el) return undefined
    const stop = watchPictures(el, {
      accepts: () => loaded,
      onFiles: (picked) => addNow.current(picked),
      onOver: (on) => { markDrop(el, on); setDropping(on) },
    })
    return () => { stop(); markDrop(el, false) }
  }, [loaded, layout])

  // Posting any member message to a closed conversation reopens it on the server. Resolves the new message's id and
  // the pictures that did not go up under it.
  async function post(text, withFiles) {
    const res = await fetch(`/api/auth/tickets/${id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    })
    if (!res.ok) {
      const refused = new Error(String(res.status))
      refused.status = res.status
      refused.why = await refusalLine(res)
      throw refused
    }
    const body = await res.json().catch(() => ({}))
    const messageId = body?.id || null
    if (!withFiles.length) return { messageId, failed: [] }
    return { messageId, failed: messageId ? await uploadEach(id, messageId, withFiles) : withFiles }
  }
  const empty = !reply.trim() && files.length === 0
  async function send() {
    if (busy || empty) return
    const words = reply
    const sentFiles = files
    setBusy(true)
    setError('')
    setSaid('')
    sending.current = words
    setReplyDraft(id, '')
    try {
      const { messageId, failed } = await post(words.trim() || PICTURE_ONLY_WORDS, sentFiles)
      sending.current = null
      // A picture that did not go up is not thrown away. The reply has gone, so it waits beside the box to go under
      // THAT reply ("Try again"). Where the server gave the reply no id there is nothing to put it under: it stays
      // in the box, for the next reply.
      const waiting = messageId ? failed : []
      const leftIn = messageId ? [] : failed
      releaseAll(sentFiles.filter((p) => !failed.includes(p)))
      // the box stays open while it sends: what was typed, and a picture added, meanwhile is the next reply
      setFiles((now) => now.filter((p) => !sentFiles.includes(p) || leftIn.includes(p)))
      if (waiting.length) setStuck((now) => [...now, ...waiting.map((p) => ({ ...p, messageId }))])
      if (leftIn.length) setError(`${picturesNotUploaded(leftIn.length)} ${picturesStillHere(leftIn.length)}`)
      write(restAfterSend(replyNow.current, words))
      await load({ quiet: true })
    } catch (e) {
      sending.current = null
      setReplyDraft(id, replyNow.current)             // it did not go: every word is a draft again
      // signed out (401): say so, instead of sending the member to try a send that cannot work
      setError(isSignedOut(e?.status) ? SIGNED_OUT_SEND : e?.why ? `${e.why} ${REPLY_KEPT}` : REPLY_FAILED)
    } finally {
      setBusy(false)
    }
  }
  async function act(run, failedLine) {
    if (busy) return
    setBusy(true)
    setError('')
    setHeard('')
    try {
      await run()
      await load({ quiet: true })
      setSettle((n) => n + 1)
    } catch (e) {
      setError(isSignedOut(e?.status) ? SIGNED_OUT_SEND : failedLine)
    } finally {
      setBusy(false)
    }
  }
  /** "Try again": each picture that did not upload goes under the reply it was sent with. Never a new message. */
  async function retryStuck() {
    if (retrying || !stuck.length) return
    const going = stuck
    setRetrying(true)
    const still = []
    for (const messageId of [...new Set(going.map((p) => p.messageId))]) {
      still.push(...await uploadEach(id, messageId, going.filter((p) => p.messageId === messageId)))
    }
    releaseAll(going.filter((p) => !still.includes(p)))
    setStuck((now) => now.filter((p) => !going.includes(p) || still.includes(p)))
    setRetrying(false)
    if (still.length) setTries((n) => n + 1)
    else {
      // the buttons that were pressed have gone with the pictures: say so, and keep focus in the panel
      setHeard(picturesRetried(going.length))
      setSettle((n) => n + 1)
    }
    if (still.length < going.length) await load({ quiet: true })
  }
  /** "Remove": they are let go of, and the reply stands as it was sent. */
  const dropStuck = () => {
    if (retrying) return
    releaseAll(stuck)
    setStuck([])
    setHeard('')
    setSettle((n) => n + 1)
  }
  const yesFixed = () => act(async () => {
    if (!(await confirmFixed(id))) throw new Error('fix')
    setHeard(FIX_YES_HEARD)
  }, FIX_YES_FAILED)
  const stillWrong = () => act(async () => { await post(STILL_WRONG_MESSAGE, []); setSaid(STILL_WRONG_NEXT) }, REOPEN_FAILED)
  const solved = () => act(async () => {
    const r = await fetch(`/api/auth/tickets/${id}/resolve`, { method: 'POST' })
    if (!r.ok) {
      const refused = new Error(String(r.status))
      refused.status = r.status
      throw refused
    }
  }, SOLVED_FAILED)
  const reopen = () => {
    const words = reply
    return act(async () => {
      await post(words.trim() || REOPEN_MESSAGE, [])
      write(restAfterSend(replyNow.current, words))
    }, REOPEN_FAILED)
  }

  if (!loaded) {
    return (
      <div ref={pageRef} className={css.page} data-layout={layout} data-report-page="thread">
        <div ref={scrollRef} className={css.scroll} tabIndex={-1} data-report-focus=""
          aria-busy={state === 'loading' ? 'true' : undefined}>
          {state === 'loading' ? <p className={css.empty} role="status">{THREAD_LOADING}</p>
            : state === 'missing' ? <p className={css.empty} role="alert">{THREAD_MISSING}</p>
              : (
                <div className={css.empty} role="alert">
                  <span>{THREAD_FAILED}</span>
                  <button type="button" className={panel.btn} onClick={retry}>{CONV_RETRY}</button>
                </div>
              )}
        </div>
      </div>
    )
  }

  const ticket = thread.ticket
  const head = splitUrgent(ticket.subject)
  const msgs = thread.messages || []
  // the report's recording sits under its first message (never one kept from another conversation)
  const clip = recording?.of === id ? recording.clip : null
  const clipUnder = recordingHolder(msgs, clip)
  const closed = isClosed(ticket)
  // "Seen by support" sits under the member's latest message once the team has opened the thread after it.
  const lastMine = [...msgs].reverse().find((m) => m.sender_role !== 'admin')
  const seen = Boolean(lastMine && ticket.admin_seen_at && String(ticket.admin_seen_at) >= String(lastMine.created_at))
  const awaitingMember = !closed && msgs.length > 0 && msgs[msgs.length - 1].sender_role === 'admin'
  const fixAsk = asksIfFixed(ticket)
  const off = busy ? 'true' : undefined
  return (
    <div ref={pageRef} className={css.page} data-layout={layout} data-report-page="thread">
      {/* named: on a touch screen this is what takes focus when the conversation opens and when an answer's
          buttons leave, and a screen reader says where that is */}
      <div ref={scrollRef} className={css.scroll} tabIndex={-1} role="region" onScroll={onScroll}
        aria-label={reportLabel(ticket.kind, ticket.public_no)} data-report-focus={fine ? undefined : ''}>
        <div className={css.threadHead}>
          <p className={css.kicker}>
            <StatusWord word={ticket.status_word} />
            {head.urgent ? <span className={css.urgent}>Urgent</span> : null}
            <SupportTime className={css.when} value={ticket.created_at} prefix="Opened " />
          </p>
          <h3 className={css.threadSubject}>{head.subject || 'Untitled'}</h3>
        </div>
        <ol className={css.messages} aria-label={THREAD_MESSAGES}>
          {msgs.map((m) => (
            <Message key={m.id} m={m} pictures={pictures[m.id]} recording={m.id === clipUnder ? clip : null}
              receipt={seen && m === lastMine ? SEEN_BY_SUPPORT : null} />
          ))}
        </ol>
        {fixAsk ? (
          <div className={css.ask} data-thread-fix="">
            <span>{FIX_ASK}</span>
            <span className={css.askActions}>
              <button type="button" className={panel.btnBright} data-lead="" aria-disabled={off} onClick={yesFixed}>{FIX_YES}</button>
              <button type="button" className={panel.btn} aria-disabled={off} onClick={stillWrong}>{FIX_NO}</button>
            </span>
          </div>
        ) : closed ? (
          <div className={css.ask} data-thread-closed="">
            <span>{closedLine(ticket)}</span>
            <button type="button" className={panel.btn} aria-disabled={off} onClick={reopen}>{REOPEN_LABEL}</button>
          </div>
        ) : awaitingMember ? (
          <div className={css.ask} data-thread-solved="">
            <span>{SOLVED_ASK}</span>
            <span className={css.askActions}>
              <button type="button" className={panel.btnBright} data-lead="" aria-disabled={off} onClick={solved}>{SOLVED_YES}</button>
              <button type="button" className={panel.btn}
                onClick={() => textRef.current?.focus({ preventScroll: true })}>{SOLVED_NO}</button>
            </span>
          </div>
        ) : null}
        {/* one question at a time: "How did we do?" waits until "Is it fixed for you?" has its answer */}
        {/* (a rating already given is a line, not a question: it stays where it was) */}
        {closed && (!fixAsk || ticket.rating) ? <QuickRating ticketId={ticket.id} rating={ticket.rating} onRated={() => load({ quiet: true })} /> : null}
      </div>
      {/* a reply came in while the member was reading further up: it takes no room, and goes once it is pressed */}
      {jump ? (
        <div className={css.jumpWrap}>
          <button type="button" className={css.jump} data-thread-jump="" onClick={toNewest}>{NEW_REPLY_JUMP}</button>
        </div>
      ) : null}
      <div className={css.composer}>
        <p role="status" className={css.said}>{said}</p>
        <p role="status" className={panel.srOnly} data-thread-heard="">{heard}</p>
        <p role="status" className={panel.srOnly} data-thread-new="">{newSaid}</p>
        {stuck.length > 0 ? (
          <div className={css.stuck} role="group" aria-label={PICTURES_STUCK_NAME} data-thread-stuck="">
            <ul className={css.thumbs}>
              {stuck.map((p) => <li key={p.id} className={css.thumb}><img src={p.previewUrl} alt="" /></li>)}
            </ul>
            {/* mounted again after a try that left some behind, so it is said again */}
            <p key={tries} role="alert" className={css.bad}>{picturesNotUploaded(stuck.length)}</p>
            <span className={css.stuckActions}>
              <button type="button" className={panel.btn} data-thread-retry="" aria-disabled={retrying ? 'true' : undefined}
                onClick={retryStuck}>{retrying ? PICTURES_RETRYING : PICTURES_RETRY}</button>
              <button type="button" className={css.quiet} data-thread-unstick="" aria-disabled={retrying ? 'true' : undefined}
                onClick={dropStuck}>{PICTURES_REMOVE}</button>
            </span>
          </div>
        ) : null}
        {files.length > 0 ? (
          <ul className={css.thumbs}>
            {files.map((p) => (
              <li key={p.id} className={css.thumb}>
                <img src={p.previewUrl} alt="" />
                <button type="button" className={css.thumbOff} aria-label={`Remove ${p.file.name}`} onClick={() => removeFile(p.id)}>
                  <span className={css.thumbX}><UIcon name="x" size={12} gold={false} /></span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <label className={panel.srOnly} htmlFor={`reply-${id}`}>{REPLY_LABEL}</label>
        <textarea ref={textRef} id={`reply-${id}`} className={css.reply} data-report-focus={fine ? '' : undefined}
          data-thread-reply="" value={reply} rows={2} maxLength={SUPPORT_MESSAGE_MAX} placeholder={REPLY_PLACEHOLDER}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            // an input method is still composing: the Enter is its own (Safari says so only with keyCode 229)
            if (fine && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              send()
            }
          }} />
        {/* over the foot of the reply box while files are dragged over the conversation; it takes no room */}
        <div className={css.replyNotes}>
          {dropping ? <span className={panel.dropLine} data-thread-drop-line="">{DROP_PICTURES_HERE}</span> : null}
        </div>
        {error ? <p role="alert" className={css.bad}>{error}</p> : null}
        <div className={css.replyRow}>
          <button type="button" className={css.attach} aria-label={ADD_PICTURES_NAME} title={ADD_PICTURES}
            onClick={() => fileRef.current?.click()}>
            <UIcon name="paperclip" size={16} gold={false} />
          </button>
          <input ref={fileRef} type="file" multiple accept={ACCEPTED_IMAGE_TYPES} hidden aria-label={ADD_PICTURES}
            onChange={(e) => { addFiles(Array.from(e.target.files || [])); e.target.value = '' }} />
          {fine ? <span className={css.keys}>{REPLY_KEYS}</span> : null}
          <button type="button" className={`${panel.btnBright} ${css.sendReply}`} data-thread-send=""
            aria-disabled={busy || empty ? 'true' : undefined} onClick={send}>
            {busy ? REPLY_SENDING : REPLY_SEND}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── The two pages ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 *   layout      the panel's layout word (useReportLayout.js)
 *   status      GET /api/support/status as the host has it, for the line that says what is known to be wrong
 *   onHead      ({ title, onBack }) => void: the frame's title, and where its Back button goes (null: no button)
 *   onWrite     (kind) => void: back to the form, to write a new one
 *   onNavigate  the router's navigate, for the link to the Support page
 */
export default function Conversations({ layout, status = null, onHead, onWrite, onNavigate, onClose }) {
  const [list, setList] = useState({ state: 'loading', tickets: [] })
  const [open, setOpen] = useState(null)          // the conversation on screen ({ id, kind, public_no }), or null: the list
  // how many of them the list shows: the newest CONV_PAGE, and as many again with each "Show more". Kept here, so
  // the list is as long as it was when the member comes back from a conversation.
  const [shown, setShown] = useState(CONV_PAGE)
  const rootRef = useRef(null)
  const cameFrom = useRef(null)                   // the conversation last open: its row takes focus when the list is back
  const grewFrom = useRef(-1)                     // the first row "Show more" brought, or -1

  // "Show more": the first row it brings takes focus (the button may have gone with the press), without scrolling:
  // the new rows open where the button was.
  const showMore = () => {
    grewFrom.current = shown
    setShown((n) => n + CONV_PAGE)
  }
  useEffect(() => {
    const at = grewFrom.current
    if (at < 0) return
    grewFrom.current = -1
    rootRef.current?.querySelectorAll('[data-ticket]')?.[at]?.focus({ preventScroll: true })
  }, [shown])

  const load = useCallback(() => (
    fetch('/api/auth/tickets')
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
      .then((d) => setList({ state: 'idle', tickets: Array.isArray(d) ? d : [] }))
      .catch(() => setList((s) => (s.tickets.length ? s : { state: 'error', tickets: [] })))
  ), [])
  useEffect(() => { load() }, [load])
  const retry = () => { setList({ state: 'loading', tickets: [] }); load() }

  const back = useCallback(() => {
    setOpen(null)
    load()            // what was just read is no longer "New reply", and its word may have moved
  }, [load])
  const openOne = (t) => {
    cameFrom.current = t.id
    setOpen({ id: t.id, kind: t.kind, public_no: t.public_no })
  }
  // The conversation as the server has it: its number names the frame even when the list had none.
  const onTicket = useCallback((t) => {
    setOpen((o) => (o && o.id === t.id && (o.kind !== t.kind || o.public_no !== t.public_no)
      ? { id: o.id, kind: t.kind, public_no: t.public_no } : o))
  }, [])

  const openId = open?.id ?? null
  const title = open ? reportLabel(open.kind, open.public_no) : REPORTS_TITLE
  useLayoutEffect(() => {
    onHead?.({ title, onBack: openId != null ? back : null })
  }, [title, openId, back, onHead])
  useLayoutEffect(() => () => onHead?.({ title: REPORTS_TITLE, onBack: null }), [onHead])

  // A page came on screen: it takes focus (the control that asked for it is gone). Back on the list, the row of
  // the conversation just read.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const row = openId == null && cameFrom.current != null
      ? root.querySelector(`[data-ticket="${String(cameFrom.current).replace(/"/g, '')}"]`) : null
    const to = row || root.querySelector('[data-report-focus]')
    to?.focus({ preventScroll: true })
  }, [openId])

  const toSupport = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button > 0) return   // a new tab is the member's call
    if (typeof onNavigate !== 'function') return
    e.preventDefault()
    onNavigate(REPORTS_HREF)
    onClose?.()
  }

  return (
    <div ref={rootRef} className={css.root}>
      {open ? <ThreadPage key={open.id} id={open.id} layout={layout} onTicket={onTicket} />
        : <ListPage layout={layout} status={status} list={list} shown={shown} onMore={showMore} onRetry={retry}
          onOpen={openOne} onWrite={onWrite} onSupport={toSupport} />}
    </div>
  )
}
