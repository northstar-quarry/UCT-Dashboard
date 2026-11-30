// app/src/components/chart/builder/comments/BarComments.jsx
//
// ⭐ H13 — COMMENTS ON A BAR OF A SHARED INDICATOR. Closed until opened. Pick a bar of this chart, read what the
// author and the members it is shared with said about it, add a comment. The author is offered "Ask for a fix":
// the comment goes into the assistant's box (`onPropose`), the author sends it, and the change that comes back is
// applied only when the author presses Apply, through the normal authoring door.
import { useCallback, useEffect, useRef, useState } from 'react'
import { barWhen, barTimeOf } from '../inspect/InspectBar'
import { commentsDoor, byWords, proposalText, MAX_COMMENT_CHARS } from './barCommentsDoor'
import styles from './BarComments.module.css'

const INTRADAY = new Set(['1', '5', '15', '30', '60'])

export default function BarComments({ defId, bars, tf = 'D', onPropose = null, door = commentsDoor, defaultOpen = false }) {
  const list = Array.isArray(bars) ? bars : []
  const [open, setOpen] = useState(defaultOpen)
  const [index, setIndex] = useState(null)
  const [thread, setThread] = useState({ status: 'idle', data: null, error: '' })
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const at = index === null ? list.length - 1 : Math.max(0, Math.min(list.length - 1, index))
  const barTime = barTimeOf(list[at])
  const label = barWhen(list[at], INTRADAY.has(String(tf)))
  const runId = useRef(0)

  const load = useCallback(() => {
    if (!open || !defId || barTime === null) return
    const id = runId.current + 1
    runId.current = id
    setThread((t) => ({ ...t, status: 'reading', error: '' }))
    Promise.resolve(door.list(defId, barTime))
      .then((data) => { if (runId.current === id) setThread({ status: 'done', data, error: '' }) })
      .catch((e) => { if (runId.current === id) setThread({ status: 'done', data: null, error: String((e && e.message) || e) }) })
  }, [open, defId, barTime, door])
  useEffect(() => { load() }, [load])

  const send = async (e) => {
    e.preventDefault()
    if (!text.trim() || sending) return
    setSending(true)
    setError('')
    try {
      await door.add(defId, barTime, text.trim())
      setText('')
      load()
    } catch (err) {
      setError(String((err && err.message) || err))
    } finally {
      setSending(false)
    }
  }
  const remove = async (id) => {
    setError('')
    try { await door.remove(defId, id); load() } catch (err) { setError(String((err && err.message) || err)) }
  }

  if (!defId || !list.length) return null
  const data = thread.data
  const comments = data && Array.isArray(data.comments) ? data.comments : []
  const canPropose = !!(data && data.canPropose) && typeof onPropose === 'function'
  return (
    <section className={styles.comments} data-testid="bar-comments">
      <button type="button" className={styles.head} aria-expanded={open} data-testid="bar-comments-toggle"
        onClick={() => setOpen((v) => !v)}>
        <span>Comments on a bar</span>
        <span className={styles.headHint}>{open ? 'Hide' : 'What you and the members it is shared with said'}</span>
      </button>
      {open && (
        <div className={styles.body}>
          <div className={styles.picker}>
            <button type="button" className={styles.step} aria-label="Earlier bar" disabled={at <= 0}
              data-testid="bar-comments-prev" onClick={() => setIndex(at - 1)}>◀</button>
            <input type="range" className={styles.range} min={0} max={list.length - 1} value={at}
              aria-label="Which bar" onChange={(e) => setIndex(Number(e.target.value))} />
            <button type="button" className={styles.step} aria-label="Later bar" disabled={at >= list.length - 1}
              data-testid="bar-comments-next" onClick={() => setIndex(at + 1)}>▶</button>
            <span className={styles.when} data-testid="bar-comments-when">{label}</span>
          </div>
          {data && Array.isArray(data.bars) && data.bars.length ? (
            <p className={styles.note} data-testid="bar-comments-count">
              {data.bars.length === 1 ? '1 bar of this indicator has comments.' : `${data.bars.length} bars of this indicator have comments.`}
            </p>
          ) : null}
          {thread.error ? <p className={styles.note} role="alert" data-testid="bar-comments-error">{thread.error}</p> : null}
          {thread.status === 'reading' && !data ? <p className={styles.note} role="status">Reading the comments…</p> : null}
          {data && !comments.length ? <p className={styles.note} data-testid="bar-comments-none">No comments on this bar yet.</p> : null}
          {comments.length ? (
            <ul className={styles.list} data-testid="bar-comments-list">
              {comments.map((c) => (
                <li key={c.id} className={styles.item} data-testid="bar-comment" data-by={c.by}>
                  <span className={styles.by}>{byWords(c.by)}</span>
                  <p className={styles.text}>{c.body}</p>
                  <span className={styles.actions}>
                    {canPropose ? (
                      <button type="button" className={styles.action} data-testid="bar-comment-propose"
                        onClick={() => onPropose(proposalText(label, c.body))}>Ask for a fix</button>
                    ) : null}
                    {c.canDelete ? (
                      <button type="button" className={styles.action} data-testid="bar-comment-delete"
                        onClick={() => remove(c.id)}>Delete</button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <form className={styles.form} onSubmit={send}>
            <textarea className={styles.input} rows={2} maxLength={MAX_COMMENT_CHARS} value={text}
              aria-label="Your comment on this bar" placeholder="What happened on this bar?" data-testid="bar-comment-input"
              onChange={(e) => setText(e.target.value)} />
            <button type="submit" className={styles.send} disabled={!text.trim() || sending}
              data-testid="bar-comment-send">{sending ? 'Adding…' : 'Add comment'}</button>
          </form>
          {error ? <p className={styles.note} role="alert" data-testid="bar-comments-send-error">{error}</p> : null}
          {canPropose ? (
            <p className={styles.limits}>Ask for a fix puts the comment in the assistant&rsquo;s box. Nothing changes until you send it and press Apply.</p>
          ) : null}
        </div>
      )}
    </section>
  )
}
