/**
 * The Admin console's Support inbox (2026-12-10): member conversations and feedback, answered from one place.
 *
 * What a team member gets here, beside the thread itself:
 *   - who is waiting and for how long, oldest first, with a "Waiting" view and a search;
 *   - the member beside the conversation (plan, joined, their other conversations);
 *   - internal notes the member never sees, saved replies ({name} becomes the member's first name), screenshots inline,
 *     "Seen by member", and "Send and resolve" in one step;
 *   - the measured first-reply time and what members rated us;
 *   - feedback that can be answered: a reply opens a conversation in the member's Support page and emails them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import UIcon from '../ui/UIcon'
import Select from '../ui/Select'
import Textarea from '../ui/Textarea'
import { isAppVisible } from '../../lib/deskVisibility'
import { parseServerTime, timeAgo } from '../../lib/serverTime'
import s from './SupportInbox.module.css'

const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved' }
const PRIORITY_LABEL = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
const CATEGORY_LABEL = { bug: 'Broken', question: 'Question', account: 'Account', feature: 'Idea', other: 'Other', general: 'General' }
const RATING_LABEL = { 3: 'Great', 2: 'Okay', 1: 'Not good' }
const KIND_LABEL = { idea: 'Idea', bug: 'Something broken', praise: 'Praise', other: 'Other' }
const FILTERS = [
  { key: 'waiting', label: 'Waiting on us' },
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'resolved', label: 'Resolved' },
]

/** "12m", "3h", "2d": how long since a server stamp. */
export function waitedFor(stamp, now = Date.now()) {
  const t = parseServerTime(stamp)
  if (t == null || Number.isNaN(t)) return ''
  const min = Math.max(1, Math.round((now - t) / 60000))
  if (min < 60) return `${min}m`
  if (min < 48 * 60) return `${Math.round(min / 60)}h`
  return `${Math.round(min / 1440)}d`
}

/** A wait past a day reads late (the same line the Admin overview draws). */
export function isLongWait(stamp, now = Date.now()) {
  const t = parseServerTime(stamp)
  return t != null && now - t > 24 * 3600e3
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

async function postJSON(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(String(r.status))
  return r.json().catch(() => ({}))
}

// ── One conversation ─────────────────────────────────────────────────────────

export function TicketDrawer({ ticketId, onClose, onChanged, onOpenTicket, savedReplies, onSavedRepliesChanged }) {
  const [thread, setThread] = useState(null)
  const [state, setState] = useState('loading')   // loading | ready | missing
  const [attachments, setAttachments] = useState({})
  const [mode, setMode] = useState('reply')       // reply | note
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [savingAs, setSavingAs] = useState(null)  // null, or the name being typed for "Save as saved reply"
  const endRef = useRef(null)
  const threadRef = useRef(null)
  useEffect(() => { threadRef.current = thread }, [thread])

  const load = useCallback((quiet = false) => {
    if (!ticketId) return Promise.resolve()
    if (!quiet) setState('loading')
    return Promise.all([
      fetch(`/api/auth/admin/tickets/${ticketId}`).then(r => (r.ok ? r.json() : null)),
      fetch(`/api/auth/tickets/${ticketId}/attachments`).then(r => (r.ok ? r.json() : { attachments: [] })).catch(() => ({ attachments: [] })),
    ]).then(([t, atts]) => {
      if (!t) { setState('missing'); return }
      setThread(t)
      setState('ready')
      const map = {}
      for (const a of atts?.attachments || []) (map[a.message_id] ||= []).push(a)
      setAttachments(map)
    }).catch(() => { if (!quiet) setState('missing') })
  }, [ticketId])

  useEffect(() => { setText(''); setError(''); setMode('reply'); setSavingAs(null); load() }, [load])
  useEffect(() => { endRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }) }, [thread?.messages?.length])

  // A member writing while the drawer is open shows up within a few seconds; only while the app is visible.
  useEffect(() => {
    if (!ticketId) return undefined
    const iv = setInterval(() => {
      if (!isAppVisible()) return
      fetch(`/api/auth/admin/tickets/${ticketId}`).then(r => (r.ok ? r.json() : null)).then(d => {
        const prev = threadRef.current
        if (d && (!prev || d.messages?.length !== prev.messages?.length || d.ticket?.member_seen_at !== prev.ticket?.member_seen_at
          || d.ticket?.status !== prev.ticket?.status || d.ticket?.rating !== prev.ticket?.rating)) load(true)
      }).catch(() => {})
    }, 4000)
    return () => clearInterval(iv)
  }, [ticketId, load])

  // Escape closes the drawer. It is handled on the drawer itself (which takes focus when it opens), so it
  // needs no page-wide listener and cannot close it while focus is somewhere else on the page.
  const drawerRef = useRef(null)
  useEffect(() => { if (ticketId) drawerRef.current?.focus() }, [ticketId])

  async function setField(patch) {
    const t = thread.ticket
    try {
      await postJSON(`/api/auth/admin/tickets/${ticketId}/status`, { status: patch.status ?? t.status, priority: patch.priority ?? t.priority ?? 'normal' })
      await load(true)
      onChanged?.()
    } catch { setError('That change didn’t save. Try again.') }
  }

  async function send({ resolve = false } = {}) {
    const body = text.trim()
    if (!body || sending) return
    setSending(true)
    setError('')
    try {
      await postJSON(`/api/auth/admin/tickets/${ticketId}/reply`, { message: body, note: mode === 'note', resolve: mode === 'reply' && resolve })
      setText('')
      await load(true)
      onChanged?.()
    } catch {
      setError(mode === 'note' ? 'The note didn’t save. It is still in the box.' : 'The reply didn’t send. It is still in the box.')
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
          <p className={s.empty}>Loading the conversation…</p>
        ) : state === 'missing' ? (
          <p className={s.empty}>We couldn’t find that conversation.</p>
        ) : (
          <div className={s.drawerBody}>
            <h2 className={s.subject}>{t.subject}</h2>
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
                      <button type="button" className={s.linkBtn} onClick={() => onOpenTicket?.(o.id)}>{o.subject}</button>
                      <span className={s.faint}>{STATUS_LABEL[o.status] || o.status} · {timeAgo(o.created_at)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}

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
                Resolved by {t.resolved_by === 'member' ? 'the member' : 'us'}.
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
                          <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className={s.shot}><img src={a.url} alt="Screenshot" loading="lazy" /></a>
                        ))}
                      </div>
                    )}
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
                aria-label={mode === 'note' ? 'Internal note' : 'Reply to member'}
                className={`${s.input} ${mode === 'note' ? s.inputNote : ''}`}
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={mode === 'note' ? 'Only the team sees this. Nothing is emailed.' : `Write to ${firstName || 'the member'}. They get an email with a link.`}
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
                {mode === 'reply' && t.status !== 'resolved' && (
                  <button type="button" className={s.btn} onClick={() => send({ resolve: true })} disabled={sending || !text.trim()}>Send and resolve</button>
                )}
                <button type="button" className={s.btnPrimary} onClick={() => send()} disabled={sending || !text.trim()}>
                  {sending ? 'Sending…' : mode === 'note' ? 'Add note' : 'Send reply'}
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>
    </>
  )
}

// ── Feedback that can be answered ────────────────────────────────────────────

function FeedbackItem({ fb, onReplied, onOpenTicket }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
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
        ) : !open && fb.user_id ? (
          <button type="button" className={s.quiet} onClick={() => setOpen(true)}>Reply</button>
        ) : null}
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
  const [openId, setOpenId] = useState(null)
  const [feedback, setFeedback] = useState([])
  const [feedbackFilter, setFeedbackFilter] = useState('new')
  const [savedReplies, setSavedReplies] = useState([])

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

  const refreshAll = useCallback(() => { loadTickets(); onStatsChanged?.() }, [loadTickets, onStatsChanged])

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase()
    const f = filter || 'all'
    return sortForInbox(tickets).filter(t => {
      if (f === 'waiting' && !t.waiting_since) return false
      if (f !== 'waiting' && f !== 'all' && t.status !== f) return false
      if (!term) return true
      return `${t.subject} ${t.email || ''} ${t.display_name || ''}`.toLowerCase().includes(term)
    })
  }, [tickets, filter, q])
  const waitingCount = tickets.filter(t => t.waiting_since).length

  async function deleteSaved(id) {
    await fetch(`/api/auth/admin/support/saved-replies/${id}`, { method: 'DELETE' }).catch(() => {})
    loadSaved()
  }

  const fr = stats?.first_reply
  const sat = stats?.satisfaction
  const newFeedback = feedback.filter(f => (f.status || 'new') !== 'replied')
  const feedbackShown = feedbackFilter === 'new' ? newFeedback : feedback

  return (
    <div className={s.inbox}>
      <section className={s.card} aria-labelledby="inbox-title">
        <div className={s.cardHead}>
          <h2 id="inbox-title" className={s.cardTitle}>Conversations</h2>
          <button type="button" className={s.quiet} onClick={refreshAll} disabled={loading}>
            <UIcon name="refresh" size={12} gold={false} /> {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        <div className={s.stats}>
          <div className={`${s.stat} ${waitingCount ? s.statLate : ''}`}><span className={s.statVal}>{waitingCount}</span><span className={s.statLabel}>Waiting on us</span></div>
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
          <div className={s.filters} role="tablist" aria-label="Show">
            {FILTERS.map(f => (
              <button key={f.key} type="button" role="tab" aria-selected={(filter || 'all') === f.key}
                className={`${s.filter} ${(filter || 'all') === f.key ? s.filterOn : ''}`} onClick={() => setFilter(f.key)}>
                {f.label}{f.key === 'waiting' && waitingCount ? ` (${waitingCount})` : ''}
              </button>
            ))}
          </div>
          <input className={s.search} type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search subject or email" aria-label="Search conversations" />
        </div>
        {loading && tickets.length === 0 ? (
          <p className={s.empty}>Loading conversations…</p>
        ) : shown.length === 0 ? (
          <p className={s.empty}>{filter === 'waiting' ? 'Nobody is waiting on us. Nice.' : 'No conversations here.'}</p>
        ) : (
          <ul className={s.list}>
            {shown.map(t => (
              <li key={t.id}>
                <button type="button" className={s.row} onClick={() => setOpenId(t.id)} aria-label={`Open: ${t.subject}`}>
                  <span className={s.rowMain}>
                    <span className={s.rowSubject}>{t.subject}</span>
                    <span className={s.rowSub}>
                      <span className={s.mono}>{t.email || 'unknown member'}</span>
                      <span>{CATEGORY_LABEL[t.category] || t.category}</span>
                      <span>{t.message_count} msg</span>
                      {t.rating ? <span className={t.rating === 1 ? s.bad : t.rating === 3 ? s.good : undefined}>Rated {RATING_LABEL[t.rating].toLowerCase()}</span> : null}
                    </span>
                  </span>
                  <span className={s.rowSide}>
                    {t.waiting_since ? (
                      <span className={`${s.wait} ${isLongWait(t.waiting_since) ? s.waitLate : ''}`}>
                        Waiting {waitedFor(t.waiting_since)}
                      </span>
                    ) : (
                      <span className={`${s.pill} ${s[`pill_${t.status}`] || ''}`}>{STATUS_LABEL[t.status] || t.status}</span>
                    )}
                    {t.priority && t.priority !== 'normal' && <span className={`${s.prio} ${s[`prio_${t.priority}`] || ''}`}>{PRIORITY_LABEL[t.priority]}</span>}
                    <span className={s.faint}>{timeAgo(t.updated_at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={s.card} aria-labelledby="fb-title">
        <div className={s.cardHead}>
          <h2 id="fb-title" className={s.cardTitle}>Feedback</h2>
          <div className={s.filters} role="tablist" aria-label="Show feedback">
            <button type="button" role="tab" aria-selected={feedbackFilter === 'new'} className={`${s.filter} ${feedbackFilter === 'new' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('new')}>Not replied ({newFeedback.length})</button>
            <button type="button" role="tab" aria-selected={feedbackFilter === 'all'} className={`${s.filter} ${feedbackFilter === 'all' ? s.filterOn : ''}`} onClick={() => setFeedbackFilter('all')}>All feedback</button>
          </div>
        </div>
        <p className={s.lede}>From the Help menu’s Send feedback. A reply opens a conversation in the member’s Support page and emails them.</p>
        {feedbackShown.length === 0 ? (
          <p className={s.empty}>{feedbackFilter === 'new' ? 'Every piece of feedback has an answer.' : 'No feedback yet.'}</p>
        ) : (
          <ul className={s.fbList}>
            {feedbackShown.map(fb => (
              <FeedbackItem key={fb.id} fb={fb} onOpenTicket={setOpenId}
                onReplied={(tid) => { loadFeedback(); refreshAll(); if (tid) setOpenId(tid) }} />
            ))}
          </ul>
        )}
      </section>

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

      {openId && (
        <TicketDrawer ticketId={openId} onClose={() => setOpenId(null)} onChanged={refreshAll} onOpenTicket={setOpenId}
          savedReplies={savedReplies} onSavedRepliesChanged={loadSaved} />
      )}
    </div>
  )
}
