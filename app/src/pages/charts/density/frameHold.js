import { useLayoutEffect } from 'react'

// ⛔ (2026-12-09) The hover-reveal bars (boardDensity.css) stay open while the member is using them: a keyboard focus
// inside the widget, or one of its menus open. That was `.uct-frame:has(:focus-visible)` and
// `.uct-frame:has([aria-haspopup][aria-expanded='true'])`, a `:has()` over a whole widget, which the browser re-checks on
// every change inside it (hasOverBoardSubtree.test.js: the 246 ms typed-press recalc). The frame names the state itself
// instead: `data-uct-hold` on the frame, set here from focus events and the one attribute a menu trigger flips.

/** True when the frame should keep its bars open: a focus-visible element or an open menu trigger inside it. */
export function frameHeld(el) {
  if (!el) return false
  const f = el.ownerDocument?.activeElement
  let focused = false
  if (f && f !== el && el.contains(f)) {
    try { focused = f.matches(':focus-visible') } catch { focused = false }
  }
  return focused || !!el.querySelector("[aria-haspopup][aria-expanded='true']")
}

/** Keeps `data-uct-hold` on the element in step with frameHeld(). No-op when off. */
export function useFrameHold(ref, on) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!on || !el) return undefined
    const sync = () => {
      if (frameHeld(el)) el.setAttribute('data-uct-hold', '')
      else el.removeAttribute('data-uct-hold')
    }
    // focusout fires before the new element has focus: read after it lands
    const later = () => queueMicrotask(sync)
    el.addEventListener('focusin', sync)
    el.addEventListener('focusout', later)
    let mo = null
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(sync)
      mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['aria-expanded'] })
    }
    sync()
    return () => {
      el.removeEventListener('focusin', sync)
      el.removeEventListener('focusout', later)
      mo?.disconnect()
      el.removeAttribute('data-uct-hold')
    }
  }, [ref, on])
}
