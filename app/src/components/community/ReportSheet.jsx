// app/src/components/community/ReportSheet.jsx
//
// The ONE way a member reports something on The Floor or in chat (iOS app program PR-5,
// App Store Guideline 1.2). It replaced two `window.prompt` + `window.alert` pairs, which a
// phone app's web view shows as a bare system box (or not at all), and it is the first
// Report door the Floor ever had.
//
// A reason (one tap), an optional note (500 characters), and a plain promise: a moderator
// reviews every report within 24 hours. The server side (who sees it, auto-hide, the 24-hour
// reminder) is api/services/ugc_reports.py.
//
// `canBlock` shows "Also block this member" (iOS PR-6, UGC_BLOCK_ENABLED): the sheet then hands
// `{ blocked: true }` to `onDone` after blocking, and the caller hides that member's content.
import { useEffect, useId, useState } from 'react'
import Sheet from '../mobile/Sheet'
import Radio from '../ui/Radio'
import Checkbox from '../ui/Checkbox'
import Textarea from '../ui/Textarea'
import styles from './ReportSheet.module.css'

// Mirrors community_store.REPORT_CATEGORIES (tests/test_ugc_reports.py holds the server pair
// equal; ReportSheet.test.jsx holds this list to those keys).
export const REPORT_REASONS = [
  { key: 'spam', label: 'Spam or scam / pump' },
  { key: 'harassment', label: 'Harassment or bullying' },
  { key: 'hate', label: 'Hate speech' },
  { key: 'sexual', label: 'Sexual content' },
  { key: 'violence', label: 'Violence or self-harm' },
  { key: 'impersonation', label: 'Impersonation' },
  { key: 'other', label: 'Something else' },
]

export const NOTE_MAX = 500
export const CONFIRMATION = 'Thanks — a moderator reviews every report within 24 hours.'

const NOUN = { thread: 'post', post: 'comment', message: 'message' }

async function postJson(url, body, method = 'POST') {
  const res = await fetch(url, {
    method, credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `Error ${res.status}`)
  return data
}

export function reportRequest(target, category, reason) {
  if (target.kind === 'message') {
    return ['/api/community/chat/reports', { message_id: target.id, category, reason }]
  }
  const key = target.kind === 'thread' ? 'thread_id' : 'post_id'
  return ['/api/community/reports', { [key]: target.id, category, reason }]
}

export default function ReportSheet({ open, target, authorId, canBlock = false, onClose, onDone }) {
  const uid = useId()
  const [category, setCategory] = useState('')
  const [note, setNote] = useState('')
  const [block, setBlock] = useState(false)
  const [state, setState] = useState('idle') // idle | sending | done
  const [err, setErr] = useState('')

  // A fresh sheet for each item: never carry one report's reason into the next.
  useEffect(() => {
    if (open) { setCategory(''); setNote(''); setBlock(false); setState('idle'); setErr('') }
  }, [open, target?.kind, target?.id])

  if (!target) return null
  const noun = NOUN[target.kind] || 'post'

  const submit = async () => {
    if (!category || state === 'sending') return
    setState('sending'); setErr('')
    try {
      const [url, body] = reportRequest(target, category, note.trim())
      await postJson(url, body)
      let blocked = false
      if (block && canBlock && authorId) {
        try {
          await postJson(`/api/community/blocks/${encodeURIComponent(authorId)}`)
          blocked = true
        } catch { /* the report stands even if the block fails */ }
      }
      setState('done')
      onDone?.({ blocked })
    } catch (e) {
      setState('idle')
      setErr(e.message || 'The report did not send. Try again.')
    }
  }

  const footer = state === 'done' ? (
    <div className={styles.foot}>
      <button type="button" className={styles.primary} onClick={onClose}>Done</button>
    </div>
  ) : (
    <div className={styles.foot}>
      <button type="button" className={styles.secondary} onClick={onClose}>Cancel</button>
      <button type="button" className={styles.primary} onClick={submit}
        disabled={!category || state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Send report'}
      </button>
    </div>
  )

  return (
    <Sheet open={open} onClose={onClose} title={`Report this ${noun}`} labelledByTitle
      footer={footer} maxWidth={460}>
      {state === 'done' ? (
        <div className={styles.done} role="status">
          <p className={styles.doneText}>{CONFIRMATION}</p>
          {block && canBlock && <p className={styles.sub}>You won&apos;t see this member&apos;s posts any more.</p>}
        </div>
      ) : (
        <div className={styles.body}>
          <fieldset className={styles.reasons}>
            <legend className={styles.legend}>What is wrong with it?</legend>
            {REPORT_REASONS.map((r) => (
              <label key={r.key} className={`${styles.reason} ${category === r.key ? styles.chosen : ''}`}>
                <Radio name={`${uid}-reason`} value={r.key} checked={category === r.key}
                  onChange={() => setCategory(r.key)} className={styles.radio} />
                <span>{r.label}</span>
              </label>
            ))}
          </fieldset>
          <label className={styles.noteLabel} htmlFor={`${uid}-note`}>Anything a moderator should know? (optional)</label>
          <Textarea id={`${uid}-note`} className={styles.note} rows={3} maxLength={NOTE_MAX}
            value={note} onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))} />
          <div className={styles.count}>{note.length}/{NOTE_MAX}</div>
          {canBlock && authorId && (
            <label className={styles.blockRow}>
              <Checkbox checked={block} onChange={(e) => setBlock(e.target.checked)} />
              <span>Also block this member</span>
            </label>
          )}
          <p className={styles.sub}>A moderator reviews every report within 24 hours. The member is not told who reported them.</p>
          {err && <p className={styles.err} role="alert">{err}</p>}
        </div>
      )}
    </Sheet>
  )
}
