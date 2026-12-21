import { useRef, useCallback } from 'react'
import { haptic } from '../../lib/nativeBridge'

/* useLongPress — unified long-press (touch) + right-click (desktop) handler.
 *
 * One binding serves both inputs: spread the returned props onto any element.
 * Long-press fires after `ms` (500 by default, the iOS/Android menu timing) if the
 * pointer hasn't moved past `moveTolerance` (so it never fires mid-scroll).
 * Right-click fires immediately.
 *
 *   const lp = useLongPress((e) => openMenu(e))
 *   <div {...lp}>…</div>
 *
 * The handler receives the originating event; read clientX/clientY for anchor.
 *
 * Options:
 *   ms            hold time (500)
 *   moveTolerance px of travel that cancels the press (10): a scroll is never a press
 *   edgeGuard     px from the screen's LEFT edge where a touch press never starts (0 = off).
 *                 A held press does not fight the iOS back-swipe (that swipe moves, and
 *                 movement cancels the press); swipes use EDGE_GUARD_PX (useSwipeAction).
 *   filter(e)     optional: return false to ignore this press (and this right-click),
 *                 e.g. only a ticker chip inside an article body
 *
 * Android Chrome fires its own `contextmenu` on a held touch. Without the guard in
 * onContextMenu below the menu opened twice (once from that event, once from the
 * timer). iOS never fires it, so the timer is the only path there.
 */
export const LONG_PRESS_MS = 500
export const EDGE_GUARD_PX = 20

function makeBindings(state, getHandler, getOpts) {
  const clear = () => {
    if (state.timer) { clearTimeout(state.timer); state.timer = null }
  }
  const fire = (ev) => {
    state.fired = true
    try { navigator.vibrate?.(10) } catch { /* noop */ }
    haptic('light')   // the iOS/Android app (Safari has no navigator.vibrate); a no-op elsewhere
    getHandler()?.(ev)
  }
  const onPointerDown = (e) => {
    // Every new press clears the fired flag FIRST — before the mouse early
    // return — so a stale flag from a cancelled touch press can never swallow
    // an unrelated later click (see onClickCapture below).
    state.fired = false
    state.el = e.currentTarget || null
    // Only long-press for touch/pen; mouse uses native contextmenu (right-click)
    if (e.pointerType === 'mouse') return
    const { ms = LONG_PRESS_MS, edgeGuard = 0, filter = null } = getOpts() || {}
    if (edgeGuard > 0 && Number.isFinite(e.clientX) && e.clientX < edgeGuard) return
    if (filter && !filter(e)) return
    state.start = { x: e.clientX, y: e.clientY }
    // React clears a synthetic event's currentTarget once the handler returns, and the press fires
    // later: hand the handler a still-valid snapshot (the anchor point and the element it was on).
    const snap = {
      type: 'longpress', pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY,
      target: e.target, currentTarget: e.currentTarget, nativeEvent: e.nativeEvent || e,
      button: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
      preventDefault() {}, stopPropagation() {},
    }
    clear()
    state.timer = setTimeout(() => { state.timer = null; fire(snap) }, ms)
  }
  const onPointerMove = (e) => {
    if (!state.timer) return
    const { moveTolerance = 10 } = getOpts() || {}
    const dx = Math.abs(e.clientX - state.start.x)
    const dy = Math.abs(e.clientY - state.start.y)
    if (dx > moveTolerance || dy > moveTolerance) clear()
  }
  const onPointerUp = () => clear()
  const onPointerCancel = () => clear()
  const onContextMenu = (e) => {
    const { filter = null } = getOpts() || {}
    if (filter && !filter(e)) return
    // The press state belongs to the element it started on (a binder shares one state across a list).
    const same = !state.el || !e.currentTarget || state.el === e.currentTarget
    if (!same) { clear(); state.fired = false; getHandler()?.(e); return }
    // A touch press already fired its menu (Android sends contextmenu after): one menu only.
    if (state.fired) { e.preventDefault?.(); return }
    // Android's own long-press contextmenu arrived before our timer: open now, once.
    if (state.timer) {
      clear()
      e.preventDefault?.()
      fire(e)
      return
    }
    // Desktop right-click — fire immediately
    getHandler()?.(e)
  }
  // A FIRED long-press releases into a synthetic click — without this, the
  // element's own onClick (select a row, open a popup) fires UNDER the menu
  // the press just opened. Swallow exactly that release-click: the flag is
  // only true between firing and the next press, and right-click never sets
  // it, so taps and mouse clicks are untouched.
  const onClickCapture = (e) => {
    if (!state.fired) return
    state.fired = false
    e.preventDefault()
    e.stopPropagation()
  }
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onContextMenu, onClickCapture }
}

const newState = () => ({ timer: null, start: { x: 0, y: 0 }, fired: false, el: null })

/** Stable props (created once per element): the newest handler and options are read at event time. */
export default function useLongPress(handler, opts = {}) {
  const handlerRef = useRef(handler)
  const optsRef = useRef(opts)
  handlerRef.current = handler
  optsRef.current = opts
  const props = useRef(null)
  if (!props.current) props.current = makeBindings(newState(), () => handlerRef.current, () => optsRef.current)
  return props.current
}

/* useLongPressBinder — the same press for many elements rendered in a loop (tabs, list
 * rows), where a hook per element is not possible. One press is in flight at a time,
 * so the elements share one state:
 *
 *   const lpFor = useLongPressBinder()
 *   tabs.map((t) => <div {...lpFor((e) => openTabMenu(e, t))} />)
 */
export function useLongPressBinder(opts = {}) {
  const stateRef = useRef(null)
  if (!stateRef.current) stateRef.current = newState()
  const optsRef = useRef(opts)
  optsRef.current = opts
  return useCallback((handler) => makeBindings(stateRef.current, () => handler, () => optsRef.current), [])
}
