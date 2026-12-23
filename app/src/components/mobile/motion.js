/* motion.js — the motion that CSS alone cannot do (top-tier audit round 2, lane M).
 *
 *   sheetExit / sheetEnter  a Sheet's close animates like its open, from wherever the panel is (mid-drag, mid-open,
 *                           springing back), with a flick's speed carried into it; reopening it while it leaves takes
 *                           it back from where it is.
 *
 * ⛔ LOADED AFTER FIRST PAINT, NEVER IN THE ENTRY CHUNK (motionLoader.js). The Notebook's first-open byte budget is
 *    promotion-gating; this file costs it nothing. Until it has loaded a sheet closes at once, exactly as before:
 *    nothing ever waits for it.
 * ⛔ MOTION ONLY, NEVER WITHHOLDING. Nothing here delays a paint: an open renders its content in its first frame (the
 *    CSS slide moves content that is already there), and a close removes the real sheet at once (focus, the page's
 *    `inert`, the scroll lock and Back are all released in that same commit, Sheet.jsx). What animates away is a COPY.
 * ⛔ Reduce Motion: no copy, no animation (the close is instant, as the CSS open is under tokens.css's rule).
 */

const EXIT_MS = 200
// A copy of a very large sheet (a long list) costs more than its 200 ms is worth: that one closes at once.
const MAX_NODES = 1500
const ACCEL = 'cubic-bezier(.4,0,1,1)'     // leaving on its own: speeds up as it goes, like the open's ease-out reversed
const CARRY = 'cubic-bezier(.2,.6,.35,1)'  // leaving from a flick: starts at the finger's speed, then settles
const leaving = new WeakMap()              // a Sheet instance (its key) -> its copy still on the way out

export const reducedMotion = () => {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches } catch { return false }
}

const offsetY = (t) => {
  try { return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0 } catch { return 0 }
}

/**
 * The sheet's backdrop is leaving the DOM (called from its ref cleanup, while it is still connected). Draw a copy in
 * its place and animate the copy away. `velocity` is the release speed of a drag-dismiss in px/ms (0 otherwise).
 * Returns the animation, or null when the close is instant.
 */
export function sheetExit(backdrop, key, velocity = 0) {
  const kind = backdrop?.dataset?.sheetVariant
  const panel = backdrop?.firstElementChild
  if (!panel?.animate || !backdrop.isConnected || !kind || kind === 'docked' || reducedMotion()) return null
  const from = backdrop.querySelectorAll('*')
  if (from.length > MAX_NODES) return null
  // Where the panel IS right now (a drag offset, the open's slide still running, a spring-back): the copy starts there.
  const at = getComputedStyle(panel).transform
  const copy = backdrop.cloneNode(true)
  const ghost = copy.firstElementChild
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.removeAttribute('data-sheet-variant')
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

  const slide = kind !== 'modal'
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
