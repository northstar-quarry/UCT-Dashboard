import { useCallback, useEffect, useRef, useState } from 'react'
import useSWR from 'swr'
import TileCard from '../../../components/TileCard'
import ConfirmModal from './ConfirmModal'
import LoadFailed from './LoadFailed'
import CopyRow from './connectors/CopyRow'
import c from './connectors/connections.module.css'

/**
 * Settings → Personal API: make, see and revoke the tokens an iPhone Shortcut (or any other tool) uses to add to the Notebook.
 *
 * ⛔ THE TOKEN IS SHOWN ONCE. The server keeps only its digest and never lists it again, so this card holds the freshly made
 * value in component state only, says plainly that it will not be shown again, and forgets it on Done.
 *
 * ⛔ DARK MEANS ABSENT. While `NOTEBOOK_PERSONAL_API_ENABLED` is off every route answers 404, and this card renders nothing at
 * all. Nor BEFORE that answer: a first request still in flight, or one that failed with anything but a 404, leaves the gate
 * unknown and the card absent. But this browser REMEMBERS that it has seen the gate ON (`uct.nb.personalApi.gateSeen`, cleared
 * again by a 404), and for a member who has, a failed first read says so instead of making the card vanish from their Settings.
 *
 * Revoking works for a member whose plan lapsed (the server does not paid-gate list or revoke); only making a new token needs
 * a paid plan.
 */

export const PERSONAL_API_URL = '/api/j2/personal/tokens'
const GATE_SEEN_KEY = 'uct.nb.personalApi.gateSeen'
function gateSeen() {
  try { return localStorage.getItem(GATE_SEEN_KEY) === '1' } catch { return false }
}
function rememberGate(data) {
  if (data === undefined) return
  try {
    if (data?.dark) localStorage.removeItem(GATE_SEEN_KEY)
    else localStorage.setItem(GATE_SEEN_KEY, '1')
  } catch { /* private mode: the card falls back to the unknown-gate rule */ }
}

export async function personalApiFetcher(u) {
  const r = await fetch(u, { credentials: 'include' })
  if (r.status === 404) return { dark: true }
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}

// The sentences of these routes are written for the member (how many tokens there may be, a name that is too long).
async function detailOf(res, fallback) {
  if (![400, 409, 429, 503].includes(res.status)) return fallback
  try {
    const d = await res.json()
    return typeof d?.detail === 'string' ? d.detail : fallback
  } catch {
    return fallback
  }
}

function when(iso) {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
  })
}

export default function PersonalApiCard() {
  const { data, error, isLoading, mutate } = useSWR(PERSONAL_API_URL, personalApiFetcher, { revalidateOnFocus: false })
  const [label, setLabel] = useState('')
  const [making, setMaking] = useState(false)
  const [made, setMade] = useState(null)          // {token, label} — shown once
  const [asking, setAsking] = useState(null)      // the token about to be revoked
  const [message, setMessage] = useState(null)
  const [seenBefore] = useState(gateSeen)
  const nameField = useRef(null)
  // A token without a name cannot be told apart in the list on the day the right one has to be revoked.
  const named = label.trim().length > 0
  useEffect(() => { rememberGate(data) }, [data])

  const make = useCallback(async (e) => {
    e?.preventDefault?.()
    if (!label.trim()) return
    setMaking(true); setMessage(null)
    try {
      const res = await fetch(PERSONAL_API_URL, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim() }),
      })
      if (!res.ok) {
        setMessage(res.status === 402
          ? 'Making a Personal API token needs a paid plan.'
          : await detailOf(res, 'Could not make a token. Try again.'))
        return
      }
      const d = await res.json()
      setMade({ token: d.token, label: d.label })
      setLabel('')
      await mutate()
    } catch {
      setMessage('Could not make a token. Try again.')
    } finally {
      setMaking(false)
    }
  }, [label, mutate])

  const revoke = async () => {
    setMessage(null)
    try {
      const res = await fetch(`${PERSONAL_API_URL}/${encodeURIComponent(asking.id)}`, {
        method: 'DELETE', credentials: 'include',
      })
      if (!res.ok && res.status !== 404) throw new Error(String(res.status))   // 404: it was revoked already
      await mutate()
    } catch {
      setMessage(`Could not revoke “${asking.label}”. It still works. Try again.`)
    }
  }

  // No answer yet, or a first answer that was not a 404: the gate is unknown, unless this browser has seen it ON before.
  if (data?.dark) return null
  if (data === undefined && !(error && seenBefore)) return null
  const tokens = data?.tokens || []

  return (
    <TileCard icon="bolt" title="Connect apps & shortcuts (Personal API)">
      <p className={c.lead}>
        With a token, an iPhone Shortcut or another tool can make notes and add to a note or to today&rsquo;s daily note.
        It cannot read your notes, see your trades or sign in as you.
      </p>
      <LoadFailed compact what="your tokens" error={error} onRetry={() => mutate()} />

      {made ? (
        <div role="status" data-testid="personal-api-new-token">
          <p className={c.name}>Your new token{made.label ? `: ${made.label}` : ''}</p>
          <p className={c.lead}>Copy it now. For your security it will not be shown again.</p>
          <CopyRow value={made.token} label="Your new Personal API token" what="token" />
          <div className={c.foot}><button type="button" className={c.btn} onClick={() => setMade(null)}>Done</button></div>
        </div>
      ) : (
        !isLoading && !error && (
          <form className={c.copy} onSubmit={make}>
            <input
              className={c.input} value={label} maxLength={80} placeholder="Name, e.g. iPhone" aria-label="Token name"
              ref={nameField} onChange={(e) => setLabel(e.target.value)}
            />
            <button type="submit" className={c.btn} disabled={making || !named}>{making ? 'Making…' : 'Make a token'}</button>
          </form>
        )
      )}
      {message && <p className={c.said} data-level="3" role="alert">{message}</p>}

      <ul className={c.rows}>
        {tokens.map((t) => (
          <li key={t.id} className={c.row} data-testid="personal-api-token">
            <div className={c.who}>
              <span className={c.name}>{t.label}</span>
              <span className={c.note}>
                {when(t.createdAt) && <span>Made {when(t.createdAt)}</span>}
                <span>{t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : 'Not used yet'}</span>
                {t.expired ? <span data-level="2">Expired, it no longer works</span> : when(t.expiresAt) && <span>Works until {when(t.expiresAt)}</span>}
              </span>
            </div>
            <button type="button" className={c.plain} aria-label={`Revoke ${t.label}`} onClick={() => setAsking(t)}>Revoke</button>
          </li>
        ))}
      </ul>

      {asking && (
        <ConfirmModal
          title={<span className={c.asked}>{`Revoke “${asking.label}”?`}</span>}
          body="Shortcuts and tools that use this token stop working at once. This cannot be undone."
          confirmLabel="Revoke" tone="danger" onConfirm={revoke} onClose={() => setAsking(null)} fallbackFocus={nameField}
        />
      )}
    </TileCard>
  )
}
