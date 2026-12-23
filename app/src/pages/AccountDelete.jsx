// /account/delete — delete your account, in the app or on the web (iOS app program PR-7b;
// App Store Guideline 5.1.1(v): deletion starts in the app, needs no support ticket or email, and
// erases the account, not just deactivates it). Reachable by every signed-in member, paid or
// not (AuthGuard lets this path through), from Settings -> Delete account, the in-app no-access
// screen and the site banner.
//
// With ACCOUNT_SELF_DELETE_ENABLED on, the request schedules the deletion (ACCOUNT_DELETION_GRACE_DAYS,
// default 30), signs the member out everywhere and stops renewal; signing back in shows the date and
// a Cancel deletion button. Off, it files the old support-ticket request.
import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { clearOfflinePages, clearSystemSearch } from '../lib/nativeBridge'
import { useAuth } from '../context/AuthContext'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'
import {
  SENTENCE, scheduledCopy, fetchDeletionStatus, requestDeletion, cancelDeletion,
} from '../lib/accountDeletion'
import { PurchaseSurface } from '../lib/billingMode'

export default function AccountDelete() {
  const { user, loading, logout } = useAuth()
  const [status, setStatus] = useState(undefined)   // undefined = loading
  const [reason, setReason] = useState('')
  const [password, setPassword] = useState('')
  const [totpCode, setTotpCode] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)           // {kind: 'scheduled'|'deleted'|'ticket'|'canceled', at}

  useEffect(() => {
    if (!user) return
    let live = true
    fetchDeletionStatus().then((s) => { if (live) setStatus(s || { enabled: false, request: null }) })
    return () => { live = false }
  }, [user])

  if (loading) return null
  if (!user && !done) return <Navigate to="/login" replace />
  if (status === undefined && !done) return null

  const selfServe = !!status?.enabled
  const scheduled = status?.request && ['scheduled', 'running', 'failed'].includes(status.request.status)
    ? status.request : null

  async function submit(e) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const r = await requestDeletion({ selfServe, password, totpCode, reason })
      if (!selfServe) setDone({ kind: 'ticket' })
      else if (r.status === 'completed') setDone({ kind: 'deleted' })
      else setDone({ kind: 'scheduled', at: r.scheduled_for })
      setPassword(''); setTotpCode(''); setConfirmation('')
      // The server signed this device out with every other one: drop the client's copy too.
      // (uct-ios v11) ...and the phone app's offline copy of their pages, even if the sign-out below cannot run;
      // (uct-ios v13) ...and their stocks in the phone's search (Spotlight, launcher shortcuts).
      if (selfServe) { clearOfflinePages(); clearSystemSearch(); try { await logout() } catch { /* already signed out */ } }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    setBusy(true); setError('')
    try {
      await cancelDeletion()
      setDone({ kind: 'canceled' })
      setStatus((s) => ({ ...s, request: null }))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    const text = {
      scheduled: `${scheduledCopy(done.at)} You have been signed out on every device.`,
      deleted: 'Your account and its data have been deleted, and your subscription is cancelled.',
      ticket: 'Deletion requested. We\u2019ll email you when it\u2019s done.',
      canceled: 'Deletion cancelled. Your account stays, and your subscription renews as before.',
    }[done.kind]
    return (
      <AuthShell>
        <h1 className={styles.title}>{done.kind === 'canceled' ? 'Your account stays' : 'Account deletion'}</h1>
        <p className={styles.success} role="status">{text}</p>
      </AuthShell>
    )
  }

  if (scheduled) {
    return (
      <AuthShell>
        <h1 className={styles.title}>Your account is scheduled for deletion</h1>
        <p className={styles.subtitle} role="status">{scheduledCopy(scheduled.scheduled_for)}</p>
        {error && <div className={styles.error} role="alert">{error}</div>}
        <button type="button" className={styles.submit} onClick={cancel} disabled={busy}>
          {busy ? 'Cancelling…' : 'Cancel deletion'}
        </button>
      </AuthShell>
    )
  }

  const days = status?.grace_days
  return (
    <AuthShell>
      <h1 className={styles.title}>Delete your account</h1>
      <p className={styles.subtitle}>
        {user?.email ? <>Signed in as <strong>{user.email}</strong>. </> : null}
        This erases your journal, notes, watchlists, alerts, settings and broker connections, and cancels your
        subscription with no refund. Posts on The Floor stay, shown as from a former member.
        {selfServe && (days > 0
          ? ` Your account and data are permanently deleted within ${days} days. Nothing is erased before then: sign in and press Cancel deletion to keep your account.`
          : ' It happens at once and can\u2019t be undone.')}
        {/* QA pass 1 (2026-12-20): inside the phone app no payment service is named (App Store 3.1.1 / Play payments);
            the member still learns that outside billing is theirs to stop. */}
        <PurchaseSurface fallback={' If you pay for a plan outside this app, cancel that billing where you started it.'}>
          {' '}If you pay through Whop, cancel that billing on Whop.
        </PurchaseSurface>
      </p>
      <form className={styles.form} onSubmit={submit} data-testid="account-delete-form">
        <label className={styles.label} htmlFor="ad-reason">Why are you leaving? (optional)</label>
        <textarea
          id="ad-reason" className={styles.input} rows={3} maxLength={2000}
          value={reason} onChange={(e) => setReason(e.target.value)}
        />
        <label className={styles.label} htmlFor="ad-password">Password</label>
        <input
          id="ad-password" className={styles.input} type="password" autoComplete="current-password"
          value={password} onChange={(e) => setPassword(e.target.value)} required
        />
        {selfServe && status?.totp_enabled && (
          <>
            <label className={styles.label} htmlFor="ad-totp">Two-factor code</label>
            <input
              id="ad-totp" className={styles.input} inputMode="numeric" autoComplete="one-time-code"
              value={totpCode} onChange={(e) => setTotpCode(e.target.value)} required
            />
          </>
        )}
        <label className={styles.label} htmlFor="ad-confirm">Type <code>{SENTENCE}</code> to confirm</label>
        <input
          id="ad-confirm" className={styles.input} type="text" autoComplete="off"
          value={confirmation} onChange={(e) => setConfirmation(e.target.value)} required
        />
        {error && <div className={styles.error} role="alert">{error}</div>}
        <button
          type="submit" className={styles.submit}
          disabled={busy || !password || confirmation.trim().toLowerCase() !== SENTENCE
            || (selfServe && status?.totp_enabled && !totpCode.trim())}
        >
          {busy ? 'Sending…' : 'Delete my account'}
        </button>
      </form>
    </AuthShell>
  )
}
