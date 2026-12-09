// useKeepOnScreen — a menu or popup that opened past the screen's edge is moved back on (owner 12-07:
// four widget menus opened off the bottom of a 1280x720 screen; `tools/ui_space_audit.py` found them).
//
// After the popup renders it is measured. Past the bottom: it FLIPS above its anchor when there is
// room there, otherwise it slides up just enough to fit. Past the right edge: it slides left. Taller
// than the screen: it is capped and scrolls. The move is the CSS `translate` property, so it composes
// with however the popup positions itself (fixed, absolute, top or bottom anchored) and with any
// `transform` its own animation uses.
import { useLayoutEffect } from 'react'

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
  return { dx: Math.round(dx), dy: Math.round(dy), maxHeight: r.height > vh - EDGE * 2 ? vh - EDGE * 2 : null }
}

/**
 * @param ref       the popup element
 * @param open      re-measure whenever this changes (pass the open flag / position)
 * @param anchorRef optional: the button it opened from (enables the flip)
 */
export default function useKeepOnScreen(ref, open, anchorRef = null) {
  useLayoutEffect(() => {
    const el = ref?.current
    if (!open || !el || typeof window === 'undefined') return
    el.style.translate = ''
    let r = el.getBoundingClientRect()
    if (!r.width && !r.height) return
    if (r.height > window.innerHeight - 16) {   // taller than the screen: cap it first, then place it
      el.style.maxHeight = `${window.innerHeight - 16}px`
      el.style.overflowY = 'auto'
      r = el.getBoundingClientRect()
    }
    const a = anchorRef?.current?.getBoundingClientRect?.() || null
    const { dx, dy } = keepOnScreenShift(r, a, window.innerWidth, window.innerHeight)
    if (dx || dy) el.style.translate = `${dx}px ${dy}px`
  })
}
