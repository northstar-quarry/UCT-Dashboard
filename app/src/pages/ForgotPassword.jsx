import { useState } from 'react'
import { Link } from 'react-router-dom'
import AuthShell from '../components/auth/AuthShell'
import styles from './AuthForm.module.css'

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || 'Something went wrong')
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
      <h1 className={styles.title}>Reset your password</h1>
      <p className={styles.subtitle}>Enter your email and we'll send you a link to set a new one.</p>

      {sent ? (
        <>
          <div className={styles.success} role="status">Check your email for a reset link.</div>
          <p className={styles.info}>
            If an account exists for <strong>{email}</strong>, an email with the link is on its way.
            It can take a minute; check your spam folder too.
          </p>
        </>
      ) : (
        <>
          {error && <div className={styles.error} role="alert">{error}</div>}
          <form onSubmit={handleSubmit} className={styles.form}>
            <div className={styles.field}>
              <label htmlFor="forgot-email" className={styles.label}>Email</label>
              <input
                id="forgot-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={styles.input}
                required
                autoFocus
                autoComplete="email"
                placeholder="you@example.com"
              />
            </div>
            <button type="submit" className={styles.submit} disabled={loading} aria-busy={loading}>
              {loading ? <><span className={styles.spin} aria-hidden="true" />Sending…</> : 'Send reset link'}
            </button>
          </form>
        </>
      )}

      <p className={styles.switchText}>
        Remembered it? <Link to="/login" className={styles.switchLink}>Back to log in</Link>
      </p>
    </AuthShell>
  )
}
