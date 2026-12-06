import { useState } from 'react'
import { Link, useSearchParams, useNavigate } from 'react-router-dom'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'
import PasswordField from './PasswordField'

export default function ResetPassword() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const token = searchParams.get('token')

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (password.length < 8) {
      setError('Use at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError("The two passwords don't match.")
      return
    }
    setLoading(true)
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, new_password: password }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || 'Reset failed')
      }
      setSuccess(true)
      setTimeout(() => navigate('/login', { replace: true }), 2000)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (!token) {
    return (
      <AuthShell>
        <h1 className={styles.title}>This link doesn't work</h1>
        <p className={styles.info}>The password reset link is missing or incomplete. Ask for a new one and use the newest email.</p>
        <p className={styles.switchText}>
          <Link to="/forgot-password" className={styles.switchLink}>Request a new link</Link>
        </p>
      </AuthShell>
    )
  }

  return (
    <AuthShell>
      <h1 className={styles.title}>Set a new password</h1>
      <p className={styles.subtitle}>Choose a new password for your account.</p>

      {success ? (
        <div className={styles.success} role="status">Your password is reset. Taking you to log in…</div>
      ) : (
        <>
          {error && <div className={styles.error} role="alert">{error}</div>}
          <form onSubmit={handleSubmit} className={styles.form}>
            <PasswordField
              id="reset-password"
              label="New password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              autoFocus
              minLength={8}
              lengthHint
            />
            <PasswordField
              id="reset-confirm"
              label="Confirm new password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              minLength={8}
            />
            <button type="submit" className={styles.submit} disabled={loading} aria-busy={loading}>
              {loading ? <><span className={styles.spin} aria-hidden="true" />Saving…</> : 'Save new password'}
            </button>
          </form>
        </>
      )}

      <p className={styles.switchText}>
        <Link to="/login" className={styles.switchLink}>Back to log in</Link>
      </p>
    </AuthShell>
  )
}
