/**
 * "Notice to members" (2026-12-26): one line the owner can post when something is wrong ("Charts are slow right now.
 * We are on it."). Every member reads it at the top of the Help menu, above the report box and on the Support page,
 * so a member about to report the same thing sees that we know. It clears itself after 24 hours, and "Take down"
 * removes it at once.
 *
 * A card of the Support inbox that reads its own data (a chunk of its own, like the two beside it). Nothing here
 * posts by itself: the notice goes up when he presses Post.
 *
 *   GET    /api/auth/admin/support/notice   -> { notice: { text, posted_at, expires_at } | null, hours, max }
 *   POST   /api/auth/admin/support/notice   { text }  -> { notice }
 *   DELETE /api/auth/admin/support/notice   -> { ok }
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { mutate as swrMutate } from 'swr'
import { SUPPORT_STATUS_KEY } from '../../hooks/useSupportStatus'
import { timeAgo } from '../../lib/serverTime'
import { NOTICE_URL, clearsIn } from './memberNoticeCopy'
import s from './MemberNotice.module.css'

const NOTICE_MIN = 3
const POST_FAILED = 'It didn’t post. Try again.'
const DOWN_FAILED = 'It didn’t come down. Try again.'
const NOT_THIS_ACCOUNT = 'This account can’t post a notice.'

export default function MemberNotice() {
  const [state, setState] = useState({ loaded: false, notice: null, hours: 24, max: 160 })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState({ text: '', bad: false })
  const inputRef = useRef(null)
  const alive = useRef(true)
  // set on mount as well as cleared on unmount: a mount that is torn down and made again (React's strict mode does
  // that once in development) must not leave the card believing it is gone, with "Posting…" on the button for good
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const id = useId()

  const load = useCallback(() => (
    fetch(NOTICE_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive.current || !d) return
        setState({ loaded: true, notice: d.notice || null, hours: Number(d.hours) || 24, max: Number(d.max) || 160 })
      })
      .catch(() => { /* the card stays as it is; the next load tries again */ })
  ), [])
  useEffect(() => { load() }, [load])

  // What members read is the public status: it is asked for again at once, so the owner's own Help menu shows it.
  const changed = () => { swrMutate(SUPPORT_STATUS_KEY) }

  const words = text.replace(/\s+/g, ' ').trim()
  const ready = words.length >= NOTICE_MIN && words.length <= state.max
  async function post(e) {
    e?.preventDefault?.()
    if (busy || !ready) return
    setBusy(true)
    setSaid({ text: '', bad: false })
    try {
      const r = await fetch(NOTICE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: words }) })
      if (!r.ok) {
        const detail = r.status === 400 ? (await r.json().catch(() => ({})))?.detail : ''
        throw Object.assign(new Error(String(r.status)), { line: r.status === 403 ? NOT_THIS_ACCOUNT : typeof detail === 'string' && detail ? `${detail}.` : POST_FAILED })
      }
      const d = await r.json().catch(() => ({}))
      if (!alive.current) return
      setState((st) => ({ ...st, notice: d.notice || null }))
      setText('')
      setSaid({ text: 'Posted. Members see it now.', bad: false })
      changed()
    } catch (err) {
      if (alive.current) setSaid({ text: err?.line || POST_FAILED, bad: true })
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  async function takeDown() {
    if (busy) return
    setBusy(true)
    setSaid({ text: '', bad: false })
    try {
      const r = await fetch(NOTICE_URL, { method: 'DELETE' })
      if (!r.ok) throw Object.assign(new Error(String(r.status)), { line: r.status === 403 ? NOT_THIS_ACCOUNT : DOWN_FAILED })
      if (!alive.current) return
      setState((st) => ({ ...st, notice: null }))
      setSaid({ text: 'Taken down.', bad: false })
      changed()
      inputRef.current?.focus({ preventScroll: true })     // the button that was pressed is gone
    } catch (err) {
      if (alive.current) setSaid({ text: err?.line || DOWN_FAILED, bad: true })
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const { notice, hours, max } = state
  return (
    <section id="member-notice" className={s.card} aria-labelledby={`${id}-title`} data-member-notice="">
      <h2 id={`${id}-title`} className={s.title}>Notice to members</h2>
      <p className={s.lede}>
        One line every member sees at the top of the Help menu, above the report box and on the Support page.
        It clears itself after {hours} hours. It can be read without signing in, like a status page, so write
        nothing here that is not for everyone.
      </p>
      {notice ? (
        <div className={s.live} data-member-notice-live="">
          <p className={s.liveText}>{notice.text}</p>
          <p className={s.liveMeta}>Showing now. Posted {timeAgo(notice.posted_at)}, clears itself {clearsIn(notice.expires_at)}.</p>
          <button type="button" className={s.btn} onClick={takeDown} disabled={busy}>Take down</button>
        </div>
      ) : state.loaded ? <p className={s.none}>No notice is showing.</p> : null}
      <form className={s.form} onSubmit={post}>
        <label className={s.label} htmlFor={`${id}-text`}>{notice ? 'Replace it with' : 'New notice'}</label>
        <div className={s.row}>
          <input ref={inputRef} id={`${id}-text`} className={s.input} type="text" value={text} maxLength={max}
            placeholder="Charts are slow right now. We are on it." autoComplete="off"
            aria-describedby={`${id}-count`} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className={s.primary} disabled={busy || !ready}>{busy ? 'Posting…' : notice ? 'Replace' : 'Post'}</button>
        </div>
        <p id={`${id}-count`} className={s.count}>{words.length} of {max}</p>
      </form>
      <p role={said.bad ? 'alert' : 'status'} className={`${s.said} ${said.bad ? s.bad : ''}`}>{said.text}</p>
    </section>
  )
}
