/* motion.js — the motion that CSS alone cannot do (top-tier audit round 2, lane M).
 *
 *   sheetExit / sheetEnter  a Sheet's close animates like its open, from wherever the panel is (mid-drag, mid-open,
 *                           springing back), with a flick's speed carried into it; reopening it while it leaves takes
 *                           it back from where it is.
 *   dragStart / dragMove / dragEnd   a bottom sheet's drag (grip or header): a flick dismisses on speed as well as
 *                           distance, the way iOS sheets do.
 *   crossFade               a tab switch crossfades the page (View Transitions, 150 ms; styles/viewTransitions.css).
 *
 * ⛔ LOADED AFTER FIRST PAINT, NEVER IN THE ENTRY CHUNK (motionLoader.js). The Notebook's first-open byte budget is
 *    promotion-gating; this file costs it nothing, so the logic lives HERE and Sheet.jsx only calls it. Until it has
 *    loaded a sheet closes at once and a drag dismisses on distance alone, exactly as before: nothing waits for it.
 * ⛔ StrictMode (development only) detaches and reattaches a ref right after mounting: the exit's copy is then taken
 *    straight back by sheetEnter from the open's first frame, which looks the same as the open. Production has no
 *    such detach.
 * ⛔ MOTION ONLY, NEVER WITHHOLDING. Nothing here delays a paint: an open renders its content in its first frame (the
 *    CSS slide moves content that is already there), and a close removes the real sheet at once (focus, the page's
 *    `inert`, the scroll lock and Back are all released in that same commit, Sheet.jsx). What animates away is a COPY.
 * ⛔ Reduce Motion: no copy, no animation (the close is instant, as the CSS open is under tokens.css's rule).
 */
import styles from './Sheet.module.css'

const EXIT_MS = 200
// A copy of a very large sheet (a long list) costs more than its 200 ms is worth: that one closes at once.
const MAX_NODES = 1500
const ACCEL = 'cubic-bezier(.4,0,1,1)'     // leaving on its own: speeds up as it goes, like the open's ease-out reversed
const CARRY = 'cubic-bezier(.2,.6,.35,1)'  // leaving from a flick: starts at the finger's speed, then settles
const leaving = new WeakMap()              // a Sheet instance (its key) -> its copy still on the way out
const flung = new WeakMap()                // a Sheet instance -> the speed of the flick that is dismissing it
const finger = { y: 0, t: 0, v: 0 }        // the drag in progress (one finger drags one sheet at a time)

export const reducedMotion = () => {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches } catch { return false }
}

const offsetY = (t) => {
  try { return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0 } catch { return 0 }
}

/**
 * The sheet's backdrop is leaving the DOM (called from its ref cleanup, while it is still connected). Draw a copy in
 * its place and animate the copy away, carrying the speed of the flick that dismissed it (dragEnd), if one did.
 * Returns the animation, or null when the close is instant.
 */
export function sheetExit(backdrop, key) {
  const velocity = flung.get(key) || 0
  flung.delete(key)
  const panel = backdrop?.firstElementChild
  const cls = backdrop?.classList
  // The docked iPad panel is a pane beside the page, not a sheet over it: it opens and closes at once.
  if (!panel?.animate || !backdrop.isConnected || !cls.contains(styles.backdrop) || cls.contains(styles.docked)
    || reducedMotion()) return null
  const from = backdrop.querySelectorAll('*')
  if (from.length > MAX_NODES) return null
  // Where the panel IS right now (a drag offset, the open's slide still running, a spring-back): the copy starts there.
  const at = getComputedStyle(panel).transform
  const copy = backdrop.cloneNode(true)
  const ghost = copy.firstElementChild
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.style.pointerEvents = 'none'
  // The class's open animations must not play again on the copy.
  copy.style.animation = 'none'
  ghost.style.animation = 'none'
  ghost.style.transition = 'none'
  ghost.style.transform = at === 'none' ? '' : at
  // Not a dialog, not the top sheet, not a sheet body any more (Sheet's Escape/Tab test, statusBarTap, tests).
  for (const el of [ghost, ...copy.querySelectorAll('[data-sheet-panel],[data-sheet-body]')]) {
    el.removeAttribute('role')
    el.removeAttribute('aria-modal')
    el.removeAttribute('data-sheet-panel')
    el.removeAttribute('data-sheet-body')
  }
  // Radio circles of one name are one group: a named copy would take the choice away from the real ones.
  for (const el of copy.querySelectorAll('input[type="radio"][name]')) el.removeAttribute('name')
  backdrop.after(copy)
  // A copy is a fresh DOM: scroll positions and canvas pixels are not part of it.
  const to = copy.querySelectorAll('*')
  for (let i = 0; i < from.length; i++) {
    const a = from[i]
    const b = to[i]
    if (!b) break
    if (a.scrollTop || a.scrollLeft) { b.scrollTop = a.scrollTop; b.scrollLeft = a.scrollLeft }
    if (a.tagName === 'CANVAS') { try { b.getContext('2d')?.drawImage(a, 0, 0) } catch { /* a WebGL or tainted canvas */ } }
  }

  const slide = !cls.contains(styles.modal)
  let duration = EXIT_MS
  let easing = ACCEL
  if (slide && velocity > 0.3) {
    // The rest of the way at the speed the finger let go with, never slower than the plain exit.
    const left = Math.max(0, ghost.offsetHeight - offsetY(at))
    duration = Math.round(Math.max(90, Math.min(EXIT_MS, left / velocity)))
    easing = CARRY
  }
  const opts = { duration, easing, fill: 'forwards' }
  const anim = ghost.animate(slide ? { transform: 'translateY(100%)' } : { opacity: 0, transform: 'scale(0.97)' }, opts)
  // The scrim fades; the panel itself stays opaque as it slides (a modal fades with its scale, the mirror of `pop`).
  copy.animate({ backgroundColor: 'transparent' }, opts)
  let done = false
  const remove = () => {
    if (done) return
    done = true
    copy.remove()
    if (leaving.get(key)?.copy === copy) leaving.delete(key)
  }
  anim.finished.then(remove, remove)
  // A hidden page may not advance its animations: the copy never outlives its exit by much.
  setTimeout(remove, duration + 400)
  if (key) leaving.set(key, { copy, ghost })
  return anim
}

/**
 * The sheet `key` opened again while its copy was still leaving (a quick second tap): the real panel takes over from
 * where the copy is, instead of sliding up from the bottom behind it.
 */
export function sheetEnter(backdrop, key) {
  const was = key && leaving.get(key)
  if (!was) return false
  leaving.delete(key)
  const { copy, ghost } = was
  if (!copy.isConnected) return false
  const panel = backdrop?.firstElementChild
  const cs = getComputedStyle(ghost)
  const at = cs.transform
  const opacity = cs.opacity
  const scrim = getComputedStyle(copy).backgroundColor
  copy.remove()
  if (!panel?.animate) return false
  // The class's open animations start from fully closed: stop them (a cancelled CSS animation does not restart).
  for (const a of [...(backdrop.getAnimations?.() || []), ...(panel.getAnimations?.() || [])]) a.cancel()
  const opts = { duration: EXIT_MS, easing: 'cubic-bezier(.16,1,.3,1)' }
  panel.animate([{ transform: at === 'none' ? 'none' : at, opacity }, { transform: 'none', opacity: 1 }], opts)
  backdrop.animate([{ backgroundColor: scrim }, {}], opts)
  return true
}

/** A drag starts on the grip or the header. false: not from a field (typing, selecting text). */
export function dragStart(e, key) {
  if (e.target?.closest?.('input,textarea,select,[contenteditable]')) return false
  finger.t = 0
  finger.v = 0
  // A sheet still sliding in is caught by the finger: its open animation ends now instead of fighting the drag.
  key?.current?.getAnimations?.().forEach((a) => a.finish())
  return true
}

/** Each move: the finger's speed from the last two moves (px/ms), and the pointer captured once it has really moved. */
export function dragMove(e, diff) {
  const el = e.currentTarget
  if (Math.abs(diff) > 4 && el && !el.hasPointerCapture?.(e.pointerId)) el.setPointerCapture?.(e.pointerId)
  if (finger.t && e.timeStamp > finger.t) finger.v = (e.clientY - finger.y) / (e.timeStamp - finger.t)
  finger.y = e.clientY
  finger.t = e.timeStamp
}

/** The release: dismiss far enough (unless flung back up) or on a downward flick, as iOS sheets do. */
export function dragEnd(e, distance, key) {
  // A finger that stopped before letting go has no speed left.
  const v = e?.timeStamp - finger.t < 100 ? finger.v : 0
  finger.t = 0
  const dismiss = (distance > 110 && v > -0.3) || (distance > 20 && v > 0.5)
  if (dismiss && v > 0) flung.set(key, v)
  else flung.delete(key)
  return dismiss
}

// The longest a tab switch waits for its page before the fade runs anyway (a chunk still loading): the old page stays
// on screen meanwhile, exactly as without the fade (the navigation is a React transition), and the new one then simply
// appears. ⛔ Never longer: during a View Transition's update the screen shows a snapshot.
const PAGE_WAIT_MS = 250

/**
 * A tab switch: `go()` navigates, inside a View Transition whose root crossfade is 150 ms (styles/viewTransitions.css).
 * The new snapshot is taken once the page has committed (<main>'s own children change) or PAGE_WAIT_MS has passed.
 * Returns false, having done nothing, without the API or under Reduce Motion: the caller then navigates plainly.
 */
export function crossFade(go) {
  if (typeof document.startViewTransition !== 'function' || reducedMotion()) return false
  const main = document.getElementById('main-content')
  document.startViewTransition(() => new Promise((resolve) => {
    let timer = 0
    let seen = null
    const done = () => { seen?.disconnect(); clearTimeout(timer); resolve() }
    if (main && typeof MutationObserver === 'function') {
      seen = new MutationObserver(done)
      seen.observe(main, { childList: true }) // the page's own nodes are <main>'s children (Layout.jsx)
    }
    timer = setTimeout(done, PAGE_WAIT_MS)
    go()
  }))
  return true
}
