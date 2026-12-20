// What a signed-in member WITHOUT access sees inside the iOS / Android app, where the web's
// subscribe page may not show (lib/billingMode.js). App Store rules for a sign-in app with no
// purchases: no price, no trial, no buy button, no link or words pointing to where to buy.
// What it must offer instead: Sign out, and Delete account (Guideline 5.1.1(v)), because a member
// without access cannot reach Settings (AuthGuard sends them here).
//
// Delete account uses the same request as Settings -> Delete account (POST /api/auth/request-deletion:
// password re-entry + the typed sentence), so there is one deletion door.
import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'
import { scheduledCopy } from '../lib/accountDeletion'

const SENTENCE = 'delete my account'

export default function NoAccessInApp() {
  const { user, isPaid, loading, logout } = useAuth()
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [requested, setRequested] = useState(false)

  if (loading) return null
  if (!user) return <Navigate to="/login" replace />
  if (isPaid) return <Navigate to="/charts" replace />

  async function signOut() {
    await logout()
    navigate('/login', { replace: true })
  }

  async function requestDeletion(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/auth/request-deletion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, reason: '', confirmation: confirmation.trim() }),
      })
      if (!r.ok) {
        const err = await r.json().catch(() => ({}))
        const detail = typeof err.detail === 'string' ? err.detail : err.detail?.message
        setError(detail || 'Could not send the request. Nothing was deleted.')
      } else {
        // iOS PR-7b: with self-serve deletion on, the same request schedules it (or deletes now).
        const body = await r.json().catch(() => ({}))
        setRequested(body.scheduled_for ? { at: body.scheduled_for, status: body.status } : true)
        setPassword('')
        setConfirmation('')
      }
    } catch {
      setError('Could not reach the server. Nothing was sent; try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <h1 className={styles.title}>No access on this account</h1>
      <p className={styles.subtitle}>
        {user?.email ? <>Signed in as <strong>{user.email}</strong>. </> : null}
        This account doesn&apos;t include access to UCT Intelligence.
      </p>

      {requested ? (
        <p className={styles.success} role="status">
          {requested?.status === 'completed'
            ? 'Your account and its data have been deleted.'
            : requested?.at ? scheduledCopy(requested.at)
              : <>Deletion requested. We&apos;ll email you when it&apos;s done.</>}
        </p>
      ) : deleting ? (
        <form className={styles.form} onSubmit={requestDeletion} data-testid="no-access-delete-form">
          <p className={styles.hint}>
            Deleting your account removes your journal, watchlists, notes and settings. This can&apos;t be undone.
          </p>
          <label className={styles.label} htmlFor="na-password">Password</label>
          <input
            id="na-password" className={styles.input} type="password" autoComplete="current-password"
            value={password} onChange={(e) => setPassword(e.target.value)} required
          />
          <label className={styles.label} htmlFor="na-confirm">Type <code>{SENTENCE}</code> to confirm</label>
          <input
            id="na-confirm" className={styles.input} type="text" autoComplete="off"
            value={confirmation} onChange={(e) => setConfirmation(e.target.value)} required
          />
          {error && <div className={styles.error} role="alert">{error}</div>}
          <button
            type="submit" className={styles.submit}
            disabled={busy || !password || confirmation.trim().toLowerCase() !== SENTENCE}
          >
            {busy ? 'Sending…' : 'Delete account'}
          </button>
          {/* Two-factor members confirm with a code: the full page asks for it. */}
          <a href="/account/delete" className={styles.linkButton}>Use two-factor? Delete from the full page</a>
          <button type="button" className={styles.linkButton} onClick={() => { setDeleting(false); setError('') }}>
            Cancel
          </button>
        </form>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 20 }}>
        <button type="button" className={styles.submit} onClick={signOut}>Sign out</button>
        {!deleting && !requested && (
          <button type="button" className={styles.linkButton} onClick={() => setDeleting(true)}>
            Delete account
          </button>
        )}
      </div>
    </AuthShell>
  )
}
