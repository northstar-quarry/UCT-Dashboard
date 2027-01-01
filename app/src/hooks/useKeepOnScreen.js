// useKeepOnScreen — a menu or popup that opened past the screen's edge is moved back on (owner 12-07:
// four widget menus opened off the bottom of a 1280x720 screen; `tools/ui_space_audit.py` found them).
//
// After the popup renders it is measured. Past the bottom: it FLIPS above its anchor when there is
// room there, otherwise it slides up just enough to fit. Past the right edge: it slides left. Taller
// than the screen: it is capped and scrolls. The move is the CSS `translate` property, so it composes
// with however the popup positions itself (fixed, absolute, top or bottom anchored) and with any
// `transform` its own animation uses.
//
// Owner 12-31: a right-click menu low on the screen lost its foot ("that can never happen"). Every menu
// that opens at the pointer goes through here, and hooks/pointerMenusStayOnScreen.test.js holds them to it.
// A menu opened at the pointer has no anchor: it slides up just enough to be whole.
import { useLayoutEffect } from 'react'
import still from './still'

const EDGE = 8
const GAP = 4

/** The shift (px) that brings `r` on screen. Pure, for tests. `a` = the anchor's rect (optional). */
export function keepOnScreenShift(r, a, vw, vh) {
  let dx = 0
  let dy = 0
  if (r.right > vw - EDGE) dx = Math.max(EDGE - r.left, vw - EDGE - r.right)
  if (r.left + dx < EDGE) dx = EDGE - r.left
  if (r.bottom > vh - EDGE) {
    const flippedTop = a ? a.top - GAP - r.height : null
    if (a && flippedTop >= EDGE && r.top >= a.bottom - 1) dy = flippedTop - r.top      // open upward instead
    else dy = Math.max(EDGE - r.top, vh - EDGE - r.bottom)                              // slide up to fit
  }
  if (r.top + dy < EDGE) dy = EDGE - r.top                                              // nor past the top (a menu that opens upward)
  return { dx: Math.round(dx), dy: Math.round(dy), maxHeight: r.height > vh - EDGE * 2 ? vh - EDGE * 2 : null }
}

/** What an element can be seen through: the screen, less whatever scrolls or cuts off what stands inside it. */
export function seenThrough(el) {
  const win = el.ownerDocument.defaultView
  const seen = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(win.getComputedStyle(p).overflow)) continue
    const r = p.getBoundingClientRect()
    if (!r.width || !r.height) continue
    seen.left = Math.max(seen.left, r.left); seen.top = Math.max(seen.top, r.top)
    seen.right = Math.min(seen.right, r.right); seen.bottom = Math.min(seen.bottom, r.bottom)
  }
  return seen
}

/**
 * @param ref       the popup element
 * @param open      re-measure whenever this changes (pass the open flag / position)
 * @param anchorRef optional: the button it opened from (enables the flip)
 * @param inside    a popup that is NOT drawn on <body>: keep it inside the window or panel that would cut it off
 */
export default function useKeepOnScreen(ref, open, anchorRef = null, { inside = false } = {}) {
  useLayoutEffect(() => {
    const el = ref?.current
    if (!open || !el || typeof window === 'undefined') return
    still(el, () => {
      el.style.translate = ''
      let r = el.getBoundingClientRect()
      if (!r.width && !r.height) return
      const win = el.ownerDocument?.defaultView || window   // a chart can stand in a window of its own
      const room = inside ? seenThrough(el) : { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }
      const [vw, vh] = [room.right - room.left, room.bottom - room.top]
      if (r.height > vh - 16) {   // taller than the screen: cap it first, then place it
        el.style.maxHeight = `${vh - 16}px`
        el.style.overflowY = 'auto'
        r = el.getBoundingClientRect()
      }
      const a = anchorRef?.current?.getBoundingClientRect?.() || null
      const at = (x) => x && { left: x.left - room.left, right: x.right - room.left, top: x.top - room.top, bottom: x.bottom - room.top, height: x.height }
      const { dx, dy } = keepOnScreenShift(at(r), at(a), vw, vh)
      if (dx || dy) el.style.translate = `${dx}px ${dy}px`
    })
  })
}
