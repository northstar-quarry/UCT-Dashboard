import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'

export default function VerifyPending() {
  const { user, logout } = useAuth()
  const [sent, setSent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleResend = async () => {
    setError('')
    setLoading(true)
    setSent(false)
    try {
      const res = await fetch('/api/auth/resend-verification', { method: 'POST' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || 'Failed to resend')
      }
      setSent(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell>
      <h1 className={styles.title}>Verify your email</h1>
      <p className={styles.info}>
        We sent a link to <strong>{user?.email}</strong>. Open it to activate your account.
        If you don't see it, check your spam folder.
      </p>

      {sent && <div className={styles.success} role="status">Sent. Check your inbox.</div>}
      {error && <div className={styles.error} role="alert">{error}</div>}

      <div className={styles.form}>
        <button type="button" className={styles.submit} onClick={handleResend} disabled={loading} aria-busy={loading}>
          {loading ? <><span className={styles.spin} aria-hidden="true" />Sending…</> : 'Send the email again'}
        </button>
      </div>

      <p className={styles.switchText}>
        Wrong account? <Link to="/" onClick={logout} className={styles.switchLink}>Log out</Link>
      </p>
    </AuthShell>
  )
}
