import { useRef, useState, useCallback, useMemo } from 'react'
import { impact } from './haptics'
import { EDGE_GUARD_PX } from './useLongPress'

/* useSwipeAction — horizontal swipe-to-act on a row (touch only).
 *
 * Returns a live `offset` (px, for a translateX transform), the action the release would take now
 * (`pending`: 'left' | 'leftLong' | 'right' | null, for a hint) and pointer props to spread on the
 * element. Crossing `threshold` on release fires the matching callback; crossing `longThreshold`
 * to the left fires `onSwipeLeft(true)` (a long swipe, e.g. "set alert" past "flag").
 * Swipe is an accelerator: always keep a visible fallback (the row menu).
 *
 * It never fights the page (Lane Y5 / continuity analysis X9):
 *   - axis lock: the first LOCK_PX of travel decide. Mostly vertical = a scroll, and the gesture is
 *     abandoned for good (no offset, no action); only a mostly horizontal drag is a swipe.
 *   - a press that starts in the screen's left EDGE_GUARD_PX belongs to the iOS back-swipe.
 *   - the release click after a swipe is swallowed, so a swipe never also selects the row.
 * The element should carry `touch-action: pan-y` on touch, so the browser keeps vertical scrolling
 * and leaves horizontal travel to this hook.
 *
 *   const { offset, props } = useSwipeAction({ onSwipeLeft: () => flag() })
 *   <div {...props} style={{ transform: `translateX(${offset}px)` }} />
 */
export const LOCK_PX = 8

export default function useSwipeAction({
  onSwipeLeft, onSwipeRight, threshold = 60, longThreshold = 150, max = 180, enabled = true,
} = {}) {
  const st = useRef({ active: false, locked: null, x0: 0, y0: 0, dx: 0, swallow: false })
  const hasLeft = !!onSwipeLeft
  const hasRight = !!onSwipeRight
  const [offset, setOffset] = useState(0)

  const pendingFor = useCallback((dx) => {
    if (dx <= -longThreshold && hasLeft) return 'leftLong'
    if (dx <= -threshold && hasLeft) return 'left'
    if (dx >= threshold && hasRight) return 'right'
    return null
  }, [threshold, longThreshold, hasLeft, hasRight])

  const onPointerDown = useCallback((e) => {
    const s = st.current
    s.swallow = false
    if (!enabled || e.pointerType === 'mouse') return
    if (!(e.clientX >= EDGE_GUARD_PX)) return
    Object.assign(s, { active: true, locked: null, x0: e.clientX, y0: e.clientY, dx: 0 })
  }, [enabled])

  const onPointerMove = useCallback((e) => {
    const s = st.current
    if (!s.active) return
    const dx = e.clientX - s.x0
    const dy = e.clientY - s.y0
    if (s.locked == null) {
      if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) return
      s.locked = Math.abs(dx) > 1.5 * Math.abs(dy) ? 'x' : 'y'
      if (s.locked === 'y') { s.active = false; return }
    }
    // Only directions with an action move the row.
    let v = Math.max(-max, Math.min(max, dx))
    if (v < 0 && !hasLeft) v = 0
    if (v > 0 && !hasRight) v = 0
    s.dx = v
    setOffset(v)
  }, [max, hasLeft, hasRight])

  const finish = useCallback((e) => {
    const s = st.current
    if (!s.active) return
    s.active = false
    const dx = s.dx
    s.dx = 0
    setOffset(0)
    if (s.locked !== 'x') return
    s.swallow = true
    if (e?.type === 'pointercancel') return
    const what = pendingFor(dx)
    if (!what) return
    impact()
    if (what === 'right') onSwipeRight?.()
    else onSwipeLeft?.(what === 'leftLong')
  }, [pendingFor, onSwipeLeft, onSwipeRight])

  const onClickCapture = useCallback((e) => {
    if (!st.current.swallow) return
    st.current.swallow = false
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const props = useMemo(() => ({
    onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onClickCapture,
  }), [onPointerDown, onPointerMove, finish, onClickCapture])

  return { offset, pending: offset ? pendingFor(offset) : null, props }
}

/** Two prop bags on one element: each handler both bags name runs, first `a` then `b`. */
export function mergeHandlers(a, b) {
  if (!a) return b || {}
  if (!b) return a
  const out = { ...a, ...b }
  for (const k of Object.keys(a)) {
    if (typeof a[k] === 'function' && typeof b[k] === 'function') {
      const fa = a[k]; const fb = b[k]
      out[k] = (e) => { fa(e); fb(e) }
    }
  }
  return out
}
