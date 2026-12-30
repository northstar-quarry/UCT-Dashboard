// app/src/components/community/ShareToFloor.jsx
// Reusable "Share to The Floor" action — drops a rich card into the live chat from
// anywhere in the dashboard (chart / journal trade / flow alert). The client sends
// only a REFERENCE; the server builds+redacts the card_json (community_cards.py).
// Renders nothing when the viewer has no live-chat access.
// A page with a menu of its own (the Journal's trade page) asks `useFloorChat()` and draws `FloorShareForm` in the window
// its menu opens, instead of a button here.
import { useState } from 'react'
import useSWR from 'swr'
import UIcon from '../ui/UIcon'
import styles from './ShareToFloor.module.css'
import Textarea from '../ui/Textarea'

const fetcher = (u) => fetch(u, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))
const CHANNEL = 'trading-floor'

function noteDoc(text) {
  const t = (text || '').trim()
  if (!t) return ''
  return JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })
}

/** Whether this member may post in the live chat. */
export function useFloorChat() {
  const { data: status } = useSWR('/api/community/status', fetcher)
  return Boolean(status?.chat_enabled)
}

function useFloorShare(card, { onShared, onDone }) {
  const [note, setNote] = useState('')
  const [state, setState] = useState('idle') // idle | sending | done | error
  const [err, setErr] = useState(null)
  const share = async () => {
    setState('sending'); setErr(null)
    try {
      const r = await fetch(`/api/community/chat/channels/${CHANNEL}/messages`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: noteDoc(note), card }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'That could not be shared. Try again.')
      setState('done')
      try { onShared?.() } catch { /* callback must never break the share */ }
      setTimeout(() => { setState('idle'); setNote(''); onDone?.() }, 1400)
    } catch (e) {
      setState('error'); setErr(e instanceof TypeError ? 'The server could not be reached. Try again.' : e.message)
    }
  }
  return { note, setNote, state, err, share }
}

/** The note and the button. The window around it is the caller's. */
export function FloorShareForm({ card, onShared = null, onClose, titled = true }) {
  const { note, setNote, state, err, share } = useFloorShare(card, { onShared, onDone: onClose })
  return (
    <>
      {titled && <div className={styles.popHead}>Share to <b>#{CHANNEL}</b></div>}
      <Textarea aria-label="Note" className={styles.note} placeholder={titled ? 'Add a note (optional)…' : `A note for #${CHANNEL} (optional)`}
        maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      {err && <div className={styles.err} role="alert">{err}</div>}
      <div className={styles.foot}>
        <button type="button" className={styles.cancel} onClick={onClose}>Cancel</button>
        <button type="button" className={styles.send} onClick={share} disabled={state === 'sending' || state === 'done'}>
          {state === 'done' ? 'Shared ✓' : state === 'sending' ? 'Sharing…' : 'Share'}
        </button>
      </div>
    </>
  )
}

export default function ShareToFloor({ card, label = 'Share to Floor', compact = false, direct = false, onShared = null }) {
  const chat = useFloorChat()
  const [open, setOpen] = useState(false)
  const { state, err, share } = useFloorShare(card, { onShared })
  if (!chat || !card) return null

  // direct mode: no note popover — one click shares (for tight spaces like table rows).
  if (direct) {
    return (
      <button className={compact ? styles.btnCompact : styles.btn}
        onClick={share} disabled={state === 'sending' || state === 'done'}
        title={err || 'Share to The Floor'}
        aria-label={compact ? (err || 'Share to The Floor') : undefined}>
        <UIcon name="community" size={compact ? 13 : 14} />
        {!compact && <span>{state === 'done' ? 'Shared' : state === 'sending' ? 'Sharing…' : label}</span>}
      </button>
    )
  }

  return (
    <div className={styles.wrap}>
      <button className={compact ? styles.btnCompact : styles.btn} onClick={() => setOpen((o) => !o)}
        title="Share to The Floor"
        aria-label={compact ? 'Share to The Floor' : undefined}>
        <UIcon name="community" size={compact ? 13 : 14} />
        {!compact && <span>{label}</span>}
      </button>
      {open && (
        <div className={styles.pop}><FloorShareForm card={card} onShared={onShared} onClose={() => setOpen(false)} /></div>
      )}
    </div>
  )
}
