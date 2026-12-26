// The member's own conversations, inside the report panel (2026-12-26): the list, and one of them with its reply
// box. A member reads our reply and answers it where they are, without leaving the page they were on. The Support
// page (pages/Support.jsx) shows the same conversations with the same rules: both read lib/supportThread.js, and
// both talk to the same routes, so neither can say something the other does not.
//
// A lazy chunk of its own (ReportPanel.jsx asks for it the first time the list is opened).
// The frame is the panel's: this file says what its title is, and where Back goes, through `onHead`.
// Focus: a page that comes on screen takes focus itself (the control that asked for it is gone), and so does an
// answer whose buttons leave with it ("Yes, it's fixed"). It never falls to the page under the panel.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mutate as swrMutate } from 'swr'
import UIcon from '../ui/UIcon'
import { SUPPORT_UNREAD_KEY } from '../../hooks/useSupportUnread'
import { isAppVisible } from '../../lib/deskVisibility'
import { timeAgo } from '../../lib/serverTime'
import { SUPPORT_MESSAGE_MAX, refusalLine } from '../../lib/supportLimits'
import {
  ACCEPTED_IMAGE_TYPES, FIX_ASK, FIX_NO, FIX_YES, FIX_YES_FAILED, FIX_YES_HEARD, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES,
  RATING_OPTIONS, STILL_WRONG_MESSAGE, STILL_WRONG_NEXT, asksIfFixed, closedLine, confirmFixed, extractDiagnostics,
  fetchRecording, hasFinePointer, hasNewReply, isClosed, markSeen, recordingHolder, releaseAll, reportNote, restAfterSend,
  splitUrgent, uploadAll,
} from '../../lib/supportThread'
import { knownIssueLine } from './knownIssue'
import ClipChip from './recording/ClipChip'
import { replyDraft, setReplyDraft } from './reportDraft'
import { onRecordingArrived } from './reportOutbox'
import {
  CONV_EMPTY, CONV_LOADING, CONV_LOAD_FAILED, CONV_NEW, CONV_NEW_REPLY, CONV_OPEN_PAGE, CONV_RETRY, RATE_ASK,
  RATE_CHANGE, RATE_FAILED, RATE_GROUP, REOPEN_FAILED, REOPEN_LABEL, REOPEN_MESSAGE, REPLY_ADD_PICTURES, REPLY_FAILED,
  REPLY_KEPT, REPLY_KEYS, REPLY_LABEL, REPLY_PLACEHOLDER, REPLY_SEND, REPLY_SENDING, REPORTS_HREF, REPORTS_TITLE,
  SEEN_BY_SUPPORT, SOLVED_ASK, SOLVED_FAILED, SOLVED_NO, SOLVED_YES, THREAD_FAILED, THREAD_LOADING, THREAD_MESSAGES,
  THREAD_MISSING, ratedLine, reportLabel, uploadFailedLine,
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

// ── The list ─────────────────────────────────────────────────────────────────────────────────────────────────────

function ListPage({ layout, status, list, onRetry, onOpen, onWrite, onSupport }) {
  const { state, tickets } = list
  return (
    <div className={css.page} data-layout={layout} data-report-page="list">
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
            {tickets.map((t) => {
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
                      <span className={css.when}>{timeAgo(t.updated_at)}</span>
                    </span>
                    <span className={css.subject}>{subject || 'Untitled'}</span>
                    {note ? <span className={css.note}>{note}</span> : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className={css.foot}>
        <button type="button" className={panel.btnBright} onClick={() => onWrite('problem')}>{CONV_NEW}</button>
        <a className={css.link} href={REPORTS_HREF} onClick={onSupport}>{CONV_OPEN_PAGE}</a>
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
        <span className={css.msgTime}>{timeAgo(m.created_at)}</span>
      </div>
      {body ? <div className={css.msgText}>{body}</div> : null}
      {diag ? (
        <div className={css.diag}>
          <button type="button" className={css.diagToggle} aria-expanded={showDiag} onClick={() => setShowDiag((s) => !s)}>
            <UIcon name={showDiag ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
            Diagnostic info
          </button>
          {showDiag ? <pre className={css.diagCode}>{diag}</pre> : null}
        </div>
      ) : null}
      {pictures?.length > 0 ? (
        <div className={css.shots}>
          {pictures.map((a) => (
            <button key={a.id} type="button" className={css.shot} data-big={bigId === a.id ? '' : undefined}
              aria-expanded={bigId === a.id} aria-label={`Screenshot ${a.filename || ''}`.trim()}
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
  const [fine] = useState(hasFinePointer)
  const pageRef = useRef(null)
  const scrollRef = useRef(null)
  const textRef = useRef(null)
  const fileRef = useRef(null)
  const replyNow = useRef(reply)                       // what the box holds now, for a send that lands after more was typed
  const sending = useRef(null)                         // the words on their way to the server, or null
  const loads = useRef(0)                              // how many loads have been asked for: only the newest is shown
  const latest = useRef({ thread: null, files: [] })
  useEffect(() => { latest.current = { thread, files } }, [thread, files])
  useEffect(() => () => releaseAll(latest.current.files), [])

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
          const changed = !prev || d.messages?.length !== prev.messages?.length || d.ticket?.status !== prev.ticket?.status
            || d.ticket?.status_word !== prev.ticket?.status_word || d.ticket?.admin_seen_at !== prev.ticket?.admin_seen_at
            || d.ticket?.fix_confirmed !== prev.ticket?.fix_confirmed
          if (changed) load({ quiet: true })
        })
        .catch(() => { /* the next look tries again */ })
    }
    const timer = setInterval(tick, 5000)
    return () => { stopped = true; clearInterval(timer) }
  }, [id, load, state])

  // The newest message is the one in view: as it opens, and as one arrives.
  const count = thread?.messages?.length || 0
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && count) el.scrollTop = el.scrollHeight
  }, [count])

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
      if (f.size > MAX_ATTACHMENT_BYTES) { why = `"${f.name}" is over 5 MB.`; continue }
      additions.push({ id: Math.random().toString(36).slice(2), file: f, previewUrl: URL.createObjectURL(f) })
    }
    const room = Math.max(0, MAX_ATTACHMENTS - files.length)
    if (room < additions.length) {
      why = `Up to ${MAX_ATTACHMENTS} screenshots.`
      releaseAll(additions.slice(room))
    }
    if (why) setError(why)
    if (additions.length && room) setFiles([...files, ...additions.slice(0, room)])
  }
  const removeFile = (fid) => {
    const gone = files.find((p) => p.id === fid)
    if (gone) releaseAll([gone])
    setFiles(files.filter((p) => p.id !== fid))
    textRef.current?.focus({ preventScroll: true })
  }
  const onPaste = (e) => {
    const items = Array.from(e.clipboardData?.items || [])
      .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .filter(Boolean)
    if (items.length) { e.preventDefault(); addFiles(items) }
  }

  // Posting any member message to a closed conversation reopens it on the server.
  async function post(text, withFiles) {
    const res = await fetch(`/api/auth/tickets/${id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    })
    if (!res.ok) {
      const refused = new Error(String(res.status))
      refused.why = await refusalLine(res)
      throw refused
    }
    const body = await res.json().catch(() => ({}))
    return body.id && withFiles.length ? uploadAll(id, body.id, withFiles) : 0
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
      const failed = await post(words.trim() || '(screenshot attached)', sentFiles)
      sending.current = null
      releaseAll(sentFiles)
      // the box stays open while it sends: what was typed, and a picture added, meanwhile is the next reply
      setFiles((now) => now.filter((p) => !sentFiles.includes(p)))
      write(restAfterSend(replyNow.current, words))
      if (failed) setError(uploadFailedLine(failed))
      await load({ quiet: true })
    } catch (e) {
      sending.current = null
      setReplyDraft(id, replyNow.current)             // it did not go: every word is a draft again
      setError(e?.why ? `${e.why} ${REPLY_KEPT}` : REPLY_FAILED)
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
    } catch {
      setError(failedLine)
    } finally {
      setBusy(false)
    }
  }
  const yesFixed = () => act(async () => {
    if (!(await confirmFixed(id))) throw new Error('fix')
    setHeard(FIX_YES_HEARD)
  }, FIX_YES_FAILED)
  const stillWrong = () => act(async () => { await post(STILL_WRONG_MESSAGE, []); setSaid(STILL_WRONG_NEXT) }, REOPEN_FAILED)
  const solved = () => act(async () => {
    const r = await fetch(`/api/auth/tickets/${id}/resolve`, { method: 'POST' })
    if (!r.ok) throw new Error(String(r.status))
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
      <div ref={scrollRef} className={css.scroll} tabIndex={-1} role="region"
        aria-label={reportLabel(ticket.kind, ticket.public_no)} data-report-focus={fine ? undefined : ''}>
        <div className={css.threadHead}>
          <p className={css.kicker}>
            <StatusWord word={ticket.status_word} />
            {head.urgent ? <span className={css.urgent}>Urgent</span> : null}
            <span className={css.when}>Opened {timeAgo(ticket.created_at)}</span>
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
      <div className={css.composer}>
        <p role="status" className={css.said}>{said}</p>
        <p role="status" className={panel.srOnly} data-thread-heard="">{heard}</p>
        {files.length > 0 ? (
          <ul className={css.thumbs}>
            {files.map((p) => (
              <li key={p.id} className={css.thumb}>
                <img src={p.previewUrl} alt="" />
                <button type="button" className={css.thumbOff} aria-label={`Remove ${p.file.name}`} onClick={() => removeFile(p.id)}>
                  <UIcon name="x" size={12} gold={false} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <label className={panel.srOnly} htmlFor={`reply-${id}`}>{REPLY_LABEL}</label>
        <textarea ref={textRef} id={`reply-${id}`} className={css.reply} data-report-focus={fine ? '' : undefined}
          data-thread-reply="" value={reply} rows={2} maxLength={SUPPORT_MESSAGE_MAX} placeholder={REPLY_PLACEHOLDER}
          onChange={(e) => write(e.target.value)} onPaste={onPaste}
          onKeyDown={(e) => {
            // an input method is still composing: the Enter is its own (Safari says so only with keyCode 229)
            if (fine && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              send()
            }
          }} />
        {error ? <p role="alert" className={css.bad}>{error}</p> : null}
        <div className={css.replyRow}>
          <button type="button" className={css.attach} aria-label={REPLY_ADD_PICTURES} onClick={() => fileRef.current?.click()}>
            <UIcon name="paperclip" size={16} gold={false} />
          </button>
          <input ref={fileRef} type="file" multiple accept={ACCEPTED_IMAGE_TYPES} hidden aria-label={REPLY_ADD_PICTURES}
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
  const rootRef = useRef(null)
  const cameFrom = useRef(null)                   // the conversation last open: its row takes focus when the list is back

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
        : <ListPage layout={layout} status={status} list={list} onRetry={retry} onOpen={openOne} onWrite={onWrite}
          onSupport={toSupport} />}
    </div>
  )
}
