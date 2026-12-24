import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from '../../context/AuthContext'
import { prefersReducedMotion, fullIntroDue, markFullIntroPlayed } from './introStorage'
import { isMobileApp } from '../../lib/nativeBridge'
import { isCompactHeaderRoute } from '../../pages/journal-2-0/lib/compactHeaderRoute'
import useFocusTrap from '../mobile/useFocusTrap'
import UTMark from '../brand/UTMark'
import Mark3D from '../brand/Mark3D'
import { MARK3D_FRAME } from '../brand/mark3dGeometry'
import styles from './IntroAnimation.module.css'

// THE WEEKLY INTRO IS G8 (owner's pick, 2026-12-05, from the localhost gallery's round 4): the course's 3D mark, huge
// and dim behind "Welcome back, <name>", turning with the courses' sway. At FACE_AT it turns on to face you; at FLY_AT
// it brightens and flies onto the sidebar's logo (the same mark: brand/Mark3D, live in both places) while the app shows
// through. The parchment film it replaces ran 9.3 s.
//   0.0 s  the mark fades in to 35%, turning (the flat vector face shows at once; the 3D mark takes over a frame later)
//   0.5 s  the greeting fades in
//   2.2 s  the mark turns to face you
//   2.5 s  the greeting goes, the backdrop clears, the mark brightens and flies onto the sidebar logo (1.2 s)
//   3.45 s the sidebar's still takes over under it; the flying mark fades off (0.25 s)
//   3.9 s  done
export const TOTAL_RUNTIME_MS = 3900
export const FACE_AT_MS = 2200
export const FLY_AT_MS = 2500
const FACE_MS = 500
export const FLY_MS = 1200
// The flight's last 250 ms hand the mark to the sidebar: its crisp still returns beneath and the flying mark fades off
// it (a live canvas shrunk to 46 px aliases, and its floor shadow would sit beside the logo).
export const HANDOFF_MS = 250
const REDUCED_MOTION_RUNTIME_MS = 1600
// S12 (audit 2026-11-05, M9): every load that is not the weekly film gets a 0.6 s fade.
export const QUICK_FADE_MS = 600

const DATE_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric' })
/** Today as the member's market knows it: the Eastern date, e.g. "Saturday, December 5". */
export function introDateLine(date = new Date()) { return DATE_FMT.format(date) }

/** Where the mark's box must go so the sidebar logo's square of the mark's frame (`crop`, fractions of the frame
 *  side; brand/Mark3D's MARK3D_FRAME, the whole box) lands exactly on `nav`. With transform-origin 0 0: `translate(x, y) scale(scale)`.
 *  null when there is no visible logo to land on (phones, where the sidebar is not shown). */
export function flightTransform(box, nav, crop) {
  if (!nav || !(nav.width > 0) || !(box?.width > 0)) return null
  const side = nav.width / crop.side
  const cx = nav.left + nav.width / 2
  const cy = nav.top + nav.height / 2
  return { x: cx - crop.cx * side - box.left, y: cy - crop.cy * side - box.top, scale: side / box.width }
}

function visibleBrandLogo() {
  const el = typeof document !== 'undefined' ? document.querySelector('[data-brand-logo]') : null
  if (!el) return null
  const r = el.getBoundingClientRect()
  const vw = window.innerWidth || 0
  const vh = window.innerHeight || 0
  if (!(r.width > 0) || r.right <= 0 || r.bottom <= 0 || (vw && r.left >= vw) || (vh && r.top >= vh)) return null
  return r
}

export default function IntroAnimation() {
  const { user, loading } = useAuth()
  const [phase, setPhase] = useState('idle')
  const [live, setLive] = useState(false)   // the live 3D mark has drawn its first frame
  const stageRef = useRef(null)
  const markRef = useRef(null)
  const fadeRef = useRef(null)
  const hostRef = useRef(null)
  const timerRef = useRef(null)
  // The address the page LOADED at: the intro now waits for sign-in, and by then the member may have navigated.
  const loadedPathRef = useRef(typeof window !== 'undefined' ? window.location.pathname : '')

  const firstName = user?.display_name?.trim().split(/\s+/)[0] || ''
  const greeting = firstName ? `Welcome back, ${firstName}` : 'Welcome back'
  const reducedMotion = prefersReducedMotion()

  const finish = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setPhase('done')
  }, [])

  // S12 (audit 2026-11-05, M9): the film plays in full ONCE A WEEK PER DEVICE (Eastern Time days, introStorage.js);
  // every other load OF THE NOTEBOOK gets a 0.6 s fade that never blocks a press. ⚰️ It was once per day (owner decision
  // 2026-10-08). Internal route changes don't remount App, so neither replays during in-app navigation. Reduced
  // motion keeps its own short still version on the weekly gate, and skips the fade (a fade is motion).
  useEffect(() => {
    if (phase !== 'idle') return
    if (loading) return
    // (2026-12-05) members only: the intro greets by name ("Welcome back, Pat"). A signed-out visitor (the log-in and
    // sign-up pages have their own mark) waits here, and the intro plays as they sign in, which also keeps an expired
    // session from spending the week's film on the log-in page.
    if (!user) return
    // ⭐ iOS app program (owner decision 2026-12-19, "intro never at app launch"): inside the iPhone/Android app the
    // native launch screen covers boot and the app opens straight to content, on every launch and every time iOS
    // reloads the web view. Mobile web keeps the film at most once a week per device (introStorage.js), and the
    // 0.6 s fade only on a Notebook load.
    if (isMobileApp()) { setPhase('done'); return }
    if (!fullIntroDue()) {
      // Fix round 1 (review Minor 12): the 0.6 s fade is the phone Notebook mockup's (M9), so it plays on a load of the
      // Notebook only; any other page between two films opens straight to the app, as it did. Read from the address
      // the page LOADED at -- the intro never replays on in-app navigation.
      const onNotebook = typeof window !== 'undefined' && isCompactHeaderRoute(loadedPathRef.current)
      setPhase(reducedMotion || !onNotebook ? 'done' : 'fading')
      return
    }
    markFullIntroPlayed()
    setPhase('playing')
  }, [phase, loading, user, reducedMotion])

  useEffect(() => {
    if (phase !== 'playing' && phase !== 'fading') return
    const runtime = phase === 'fading' ? QUICK_FADE_MS : reducedMotion ? REDUCED_MOTION_RUNTIME_MS : TOTAL_RUNTIME_MS
    timerRef.current = setTimeout(finish, runtime)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [phase, reducedMotion, finish])

  // The film proper: the live mark, its turn to face you, and the flight onto the sidebar logo. The sidebar's still
  // hides while this plays (html[data-intro-mark], NavBar.module.css) so there are never two marks on screen.
  const film = phase === 'playing' && !reducedMotion
  useEffect(() => {
    if (!film) return undefined
    const root = document.documentElement
    root.setAttribute('data-intro-mark', '')
    let ctl = null
    let gone = false
    const started = performance.now()
    import('./introMarkScene').then(({ mountIntroMark }) => {
      if (gone || !hostRef.current) return
      // Arrived after the turn to face (a slow connection): the flat face, already facing you, plays the part, so the
      // mark never swaps to a live one mid-turn and lands edge-on.
      if (performance.now() - started >= FACE_AT_MS) return
      ctl = mountIntroMark(hostRef.current, () => { if (!gone) setLive(true) })
    }).catch(() => {})   // the module failed to load: the flat face plays the part
    const timers = [
      setTimeout(() => ctl?.face(FACE_MS), FACE_AT_MS),
      setTimeout(() => {
        const el = markRef.current
        if (!el || typeof el.animate !== 'function') return
        const t = flightTransform(el.getBoundingClientRect(), visibleBrandLogo(), MARK3D_FRAME)
        if (t) {
          el.animate(
            [{ transform: 'none', opacity: 0.35 }, { transform: `translate(${t.x}px, ${t.y}px) scale(${t.scale})`, opacity: 1 }],
            { duration: FLY_MS, easing: 'cubic-bezier(0.65, 0, 0.25, 1)', fill: 'forwards' },
          )
        } else {
          el.animate([{ opacity: 0.35, transform: 'none' }, { opacity: 0, transform: 'scale(0.85)' }],
            { duration: 600, easing: 'ease-in', fill: 'forwards' })
        }
      }, FLY_AT_MS),
      setTimeout(() => {
        root.removeAttribute('data-intro-mark')
        // the app is showing now: a press goes to it, not to the overlay's skip
        if (stageRef.current) stageRef.current.style.pointerEvents = 'none'
        const el = fadeRef.current
        if (el && typeof el.animate === 'function') el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: HANDOFF_MS, fill: 'forwards' })
      }, FLY_AT_MS + FLY_MS - HANDOFF_MS),
    ]
    return () => {
      gone = true
      timers.forEach(clearTimeout)
      ctl?.dispose()
      root.removeAttribute('data-intro-mark')
    }
  }, [film])

  // CAPTURE phase on window: the intro is a full-screen takeover, so its skip
  // keys must run before any component handler can stopPropagation them away
  // (e.g. the Desk search input owns Escape while focused — a bubble-phase
  // listener here would be swallowed). Capture fires first by construction,
  // making the skip immune to that whole class of bug. Keys we don't handle
  // pass through untouched (no preventDefault/stopPropagation).
  //
  // A skip key is CONSUMED, not merely handled first. Running in capture only
  // guaranteed we went first — the event still travelled on to everything
  // underneath, so ONE Escape did two things. On a deep link
  // (/calendar?earnings=NVDA) the modal opens behind the intro, and the Escape
  // that dismissed the intro also reached EarningsModal's window keydown
  // listener → onClose() → the ?earnings param stripped: the symbol in a
  // shared link vanished before the member ever saw it. stopImmediatePropagation
  // (not plain stopPropagation) because a keystroke whose target IS window
  // dispatches at AT_TARGET, where only the immediate form stops a sibling
  // listener on that same node.
  useEffect(() => {
    if (phase !== 'playing') return
    const handleKey = (e) => {
      if (stageRef.current?.style.pointerEvents === 'none') return   // handed over: a key goes to the app, as a press does (a Space typed into a note was lost)
      if (e.key === 'Escape' || e.key === 'Enter' || e.code === 'Space') {
        e.preventDefault()
        e.stopImmediatePropagation()
        finish()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [phase, finish])

  // A2R-01 (a11y second review, 2026-10-01): this overlay is `position: fixed`
  // at z-index 99999, fully opaque, over the whole app — and had NO trap. The
  // overlay's own "Skip" button being the first Tab stop on a fresh load is
  // correct and expected (an interstitial's own door goes first); what was
  // missing is what happens on the SECOND Tab. Escape/Enter/Space are already
  // caught in capture above and dismiss the intro from anywhere, but a bare
  // Tab was never intercepted, so it walked straight past Skip into the real
  // app's chrome (the Notebook's own skip link, among everything else) while
  // the overlay still covered the screen for up to 9.3s (1.6s reduced-motion)
  // — focus landing on an element a sighted keyboard user cannot see, which is
  // the "lands BEHIND the overlay" case, not the "skip comes first" one. The
  // shared trap (`components/mobile/useFocusTrap.js`, the same one dialogs in
  // this app already use) confines Tab/Shift+Tab to the overlay's one
  // focusable control until a skip key or the timer finishes it; the
  // reduced-motion branch has none, so the trap's own "nothing focusable —
  // keep focus on the container" path applies there instead.
  useFocusTrap(phase === 'playing', stageRef)

  if (phase === 'fading') {
    // Decoration only: hidden from assistive tech, and never in the way of a press (pointer-events: none).
    return (
      <div className={`${styles.overlay} ${styles.quickFade}`} aria-hidden="true" data-intro-fade="">
        <div className={styles.brandStack}>
          <Mark3D className={styles.compassMark} size={180} />
        </div>
      </div>
    )
  }

  if (phase !== 'playing') return null

  if (reducedMotion) {
    return (
      <div className={`${styles.overlay} ${styles.reducedMotion}`} onClick={finish} ref={stageRef} tabIndex={-1} role="dialog" aria-label="Welcome">
        <div className={styles.brandStack}>
          <Mark3D className={styles.compassMark} size={180} />
        </div>
        <div className={styles.welcomeReducedMotion}>
          <span className={styles.welcomeLineSmall}>{greeting}</span>
          <span className={styles.dateLine} data-intro-date="">{introDateLine()}</span>
        </div>
      </div>
    )
  }

  return (
    <div
      className={`${styles.overlay} ${styles.playing}`}
      onClick={finish}
      ref={stageRef}
      role="dialog"
      aria-label="Welcome"
    >
      <div className={styles.backdrop} />
      <button
        type="button"
        className={styles.skipBtn}
        onClick={(e) => { e.stopPropagation(); finish() }}
        aria-label="Skip intro"
      >
        Skip
      </button>

      <div className={styles.mark} ref={markRef} aria-hidden="true">
        <div className={styles.markFade} ref={fadeRef}>
          <div className={`${styles.markStill} ${live ? styles.markStillGone : ''}`} data-intro-mark-still="">
            <UTMark size="100%" />
          </div>
          <div className={styles.markLive} ref={hostRef} />
        </div>
      </div>

      <div className={styles.hello}>
        <p className={styles.helloLine}>{greeting}</p>
        <p className={styles.dateLine} data-intro-date="">{introDateLine()}</p>
      </div>
    </div>
  )
}
