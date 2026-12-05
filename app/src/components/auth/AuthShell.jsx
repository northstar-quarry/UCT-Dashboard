import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import UTMark from '../brand/UTMark'
import AuthMark from './AuthMark'
import form from '../../pages/AuthForm.module.css'
import s from './AuthShell.module.css'

/** The sign-in screens' frame (owner's pick "D5", 2026-12-05; docs/superpowers/specs/2026-12-05-auth-signature-design.md):
 *  a UCT Signature window, with the compass mark huge and alive behind it.
 *
 *  ⭐ The mark's intro (a focus pull) plays ONCE PER VISIT. Moving from Log in to Create account to Forgot password
 *  remounts this shell, and replaying the intro on every one of those would be a show nobody asked to see twice. */
const INTRO_KEY = 'uct.authIntro'

/** True when the member asked their device for less motion. A browser without matchMedia counts as no preference. */
export function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && !!window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Has this visit not seen the intro yet? Reads only. Blocked storage (Safari private mode) answers "seen": the page
 *  must never fail to render over an animation. */
function introPending() {
  if (prefersReducedMotion()) return false
  try {
    return window.sessionStorage.getItem(INTRO_KEY) !== '1'
  } catch {
    return false
  }
}

function markIntroPlayed() {
  try { window.sessionStorage.setItem(INTRO_KEY, '1') } catch { /* storage blocked: nothing to remember */ }
}

/** Claim the intro: true the first time in a visit, false after. */
export function takeIntro() {
  const pending = introPending()
  if (pending) markIntroPlayed()
  return pending
}

export default function AuthShell({ children, celebrating = false }) {
  // ⛔ Read in the initializer, written in an effect: StrictMode runs initializers twice in development, and a
  // read-and-write initializer would answer "played" to its own second call and never show the intro.
  const [intro] = useState(introPending)
  useEffect(() => { if (intro) markIntroPlayed() }, [intro])

  return (
    <div className={`${form.page} ${s.root}`}>
      <AuthMark intro={intro} celebrating={celebrating} />
      <div className={s.column}>
        <div className={s.window} data-testid="auth-window">
          <Link to="/" className={s.lockup}>
            <UTMark size={28} className={s.lockupMark} />
            <span>Uncharted Territory</span>
          </Link>
          {children}
        </div>
        <nav className={s.below} aria-label="Legal">
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </nav>
      </div>
    </div>
  )
}
