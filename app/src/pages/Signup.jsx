import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AuthShell from '../components/auth/AuthShell'
import PasswordField from './PasswordField'
import styles from './AuthForm.module.css'

export default function Signup() {
  const { signup } = useAuth()
  const [searchParams] = useSearchParams()
  const referralCode = searchParams.get('ref') || ''

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      await signup(email, password, displayName || undefined, referralCode || undefined)
      // Signup complete — AuthContext will redirect to dashboard
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell>
      <h1 className={styles.title}>Create your account</h1>
      <p className={styles.subtitle}>It takes a minute. You'll choose your plan next.</p>

      {error && <div className={styles.error} role="alert">{error}</div>}

      <form onSubmit={handleSubmit} className={styles.form}>
        <div className={styles.field}>
          <label htmlFor="signup-name" className={styles.label}>
            <span>Name <span className={styles.optional}>(optional)</span></span>
          </label>
          <input
            id="signup-name"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className={styles.input}
            placeholder="How you'd like to be known"
            autoComplete="name"
            autoFocus
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="signup-email" className={styles.label}>Email</label>
          <input
            id="signup-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={styles.input}
            required
            autoComplete="email"
            placeholder="you@example.com"
          />
        </div>
        <PasswordField
          id="signup-password"
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={8}
          lengthHint
        />
        <button type="submit" className={styles.submit} disabled={loading} aria-busy={loading}>
          {loading ? <><span className={styles.spin} aria-hidden="true" />Creating your account…</> : 'Create account'}
        </button>
        <p className={styles.legal}>
          By creating an account you agree to the <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy policy</Link>.
        </p>
      </form>

      <p className={styles.switchText}>
        Already a member? <Link to="/login" className={styles.switchLink}>Log in</Link>
      </p>
    </AuthShell>
  )
}
