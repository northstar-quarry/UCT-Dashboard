import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { COMING_SOON } from '../utils/comingSoon'
import { UPGRADE_PATH } from '../constants/freePages'
import AuthShell, { prefersReducedMotion } from '../components/auth/AuthShell'
import { holdSignIn, releaseSignIn } from '../components/auth/signInHold'
import PasswordField from './PasswordField'
import styles from './AuthForm.module.css'
import { memberHome } from '../lib/memberHome'
import { isMobileApp } from '../lib/nativeBridge'
import { takeSignedOutReason } from '../lib/signedOutReason'

/** How long the mark's success flare plays before the app opens (owner's pick, 2026-12-05). None for reduced motion. */
export const CELEBRATE_MS = 350

/** Where a `?next=` may send a member after signing in.
 *
 * ⛔ SAME-ORIGIN PATHS ONLY, and this is the whole check: a `next` that is not
 * an in-app absolute path is DISCARDED, never followed. `//evil.example` and
 * `https://evil.example` both start a URL a browser reads as another origin,
 * so "starts with a slash" alone is not sufficient and the second clause is
 * load-bearing. An open redirect on a login page is a credential-phishing
 * primitive, which is why this is a function with a name rather than a
 * condition inlined at the call site.
 */
export function safeNextPath(raw) {
  if (!raw || typeof raw !== 'string') return null
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  return raw
}

export default function Login() {
  const { login, verifyTotp } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  // 2FA: set when the password was right but the account wants a code too.
  const [challengeToken, setChallengeToken] = useState(null)
  const [code, setCode] = useState('')
  const [celebrating, setCelebrating] = useState(false)
  // (Lane X12) why this device was signed out, when the server said: read once
  const [signedOutWhy] = useState(() => takeSignedOutReason())

  // A correct log in: the mark flares for a moment, then the app opens.
  // ⛔ login()/verifyTotp() set the user before they return, and /login sits in PublicOnly: the submit HOLDS the sign-in
  // so PublicOnly does not redirect underneath the flare, and this page makes the one navigation (review #1).
  const timer = useRef(null)
  useEffect(() => () => { clearTimeout(timer.current); releaseSignIn() }, [])
  const go = (to) => {
    setCelebrating(true)
    const wait = prefersReducedMotion() ? 0 : CELEBRATE_MS
    timer.current = setTimeout(() => navigate(to, { replace: true }), wait)
  }

  const finishLogin = (data) => {
    // A flow that sent the member here to sign in gets them back. Added for the
    // Browser Capture handshake, whose authorization window would otherwise be
    // a dead end for a member not already signed in on this browser.
    const next = safeNextPath(params.get('next'))
    if (next) { go(next); return }
    // Dashboard is paid-only; a non-paid member lands on the upgrade screen
    // (owner ruling 2026-10-02: there are no free member pages).
    // ⛔ S9 CP1 FIX — was `role==='admin' || PAID_PLANS.includes(plan)`, a second
    // hand-typed copy of the paid check that DROPPED the active-trial clause
    // AuthContext.jsx's isPaid carries: a member on an active trial got routed to
    // the free page immediately after signing in. `paid_equiv` is the backend's
    // own authoritative answer (`_access_payload` -> `is_paid_plan or trial_active`,
    // the same chokepoint isPaid mirrors) straight off THIS response — never
    // re-derived, and never read from context, which would still be the
    // PRE-login value at this point in the render.
    // iOS app program (2026-12-19): the member's home is Today on a phone, tablet or in the app, Charts on desktop.
    go(data?.paid_equiv ? memberHome() : UPGRADE_PATH)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    holdSignIn()
    try {
      const data = await login(email, password)
      if (data?.requires_totp) {
        releaseSignIn()
        setChallengeToken(data.challenge_token)
        setCode('')
        return
      }
      finishLogin(data)
    } catch (err) {
      releaseSignIn()
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleTotpSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    holdSignIn()
    try {
      const data = await verifyTotp(challengeToken, code)
      finishLogin(data)
    } catch (err) {
      releaseSignIn()
      // An expired challenge means the password step has to happen again.
      if (err.status === 401 && /expired/i.test(err.message)) {
        setChallengeToken(null)
        setCode('')
      }
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const busy = (words) => <><span className={styles.spin} aria-hidden="true" />{words}…</>

  if (challengeToken) {
    return (
      <AuthShell celebrating={celebrating}>
        <h1 className={styles.title}>Two-factor check</h1>
        <p className={styles.subtitle}>
          Enter the 6-digit code from your authenticator app, or one of your backup codes.
        </p>

        {error && <div className={styles.error} role="alert">{error}</div>}

        <form onSubmit={handleTotpSubmit} className={styles.form}>
          <div className={styles.field}>
            <label htmlFor="totp" className={styles.label}>Code</label>
            <input
              id="totp"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`${styles.input} ${styles.code}`}
              required
              autoFocus
              autoComplete="one-time-code"
              inputMode="text"
              maxLength={12}
              placeholder="000000"
            />
          </div>
          <button type="submit" className={styles.submit} disabled={loading || celebrating || !code.trim()} aria-busy={loading || celebrating}>
            {loading ? busy('Checking') : 'Verify'}
          </button>
        </form>

        <p className={styles.switchText}>
          <button
            type="button"
            className={`${styles.switchLink} ${styles.linkButton}`}
            onClick={() => { setChallengeToken(null); setCode(''); setError('') }}
          >
            Back to password
          </button>
        </p>
      </AuthShell>
    )
  }

  return (
    <AuthShell celebrating={celebrating}>
      <h1 className={styles.title}>Welcome back</h1>
      <p className={styles.subtitle}>Log in to UCT Intelligence.</p>

      {signedOutWhy && !error && <div className={styles.error} role="status" data-testid="signed-out-why">{signedOutWhy}</div>}
      {error && <div className={styles.error} role="alert">{error}</div>}

      <form onSubmit={handleSubmit} className={styles.form}>
        <div className={styles.field}>
          <label htmlFor="login-email" className={styles.label}>Email</label>
          <input
            id="login-email"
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
        <PasswordField
          id="login-password"
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          aside={<Link to="/forgot-password" className={styles.forgotLink}>Forgot password?</Link>}
        />
        <button type="submit" className={styles.submit} disabled={loading || celebrating} aria-busy={loading || celebrating}>
          {loading ? busy('Logging in') : 'Log in'}
        </button>
      </form>

      {/* Pre-launch there is nothing to sign up for — point people at the
          waitlist on the holding page instead of a route that redirects. */}
      {/* ⛔ In the iPhone/iPad app the app is for members only: no launch list, no sign-up (both looped to
          /login there, behind NoSaleInApp: a dead control on the first screen App Review sees, audit rank 10).
          /help is public and sells nothing. Browsers and the desktop app keep the lines below. */}
      <p className={styles.switchText}>
        {isMobileApp() ? (
          <>UCT Intelligence is for members. Questions? <Link to="/help" className={styles.switchLink}>Help and support</Link></>
        ) : COMING_SOON ? (
          <>Not a member yet? <Link to="/" className={styles.switchLink}>Join the launch list</Link></>
        ) : (
          <>New to UCT? <Link to="/signup" className={styles.switchLink}>Create an account</Link></>
        )}
      </p>
    </AuthShell>
  )
}
