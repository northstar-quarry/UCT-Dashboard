// Keyboard help for the Support inbox (2026-12-26). Both are called from an element's own onKeyDown: nothing here
// listens on the document or the window.

const STOPS = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])', 'textarea:not([disabled])',
  'summary', 'video[controls]', 'audio[controls]', '[tabindex]:not([tabindex="-1"])',
].join(', ')

/** Can Tab land on it? Not one taken out of the Tab order (the unchosen tabs of a row of tabs), not inside a folded
 *  block (only that block's own summary can), and not while hidden. */
function reachable(el) {
  if (Number(el.getAttribute('tabindex')) < 0) return false
  for (let fold = el.closest('details:not([open])'); fold; fold = fold.parentElement?.closest('details:not([open])')) {
    if (!(el.tagName === 'SUMMARY' && el.parentElement === fold)) return false
  }
  if (el.closest('[hidden], [inert]')) return false
  // Where the browser can say whether it is drawn at all, ask it (a hint a stylesheet hides on a phone).
  return typeof el.checkVisibility === 'function' ? el.checkVisibility() : true
}

/** What Tab can land on inside `box`, in order. */
export function tabStops(box) {
  return box ? [...box.querySelectorAll(STOPS)].filter(reachable) : []
}

/** Keeps Tab inside `box` (an open dialog): past the last stop it comes round to the first, and back the other way. */
export function keepTabInside(e, box) {
  if (e.key !== 'Tab' || !box) return
  const stops = tabStops(box)
  if (stops.length === 0) { e.preventDefault(); box.focus?.(); return }
  const first = stops[0]
  const last = stops[stops.length - 1]
  const at = document.activeElement
  const outside = !box.contains(at)
  if (e.shiftKey) {
    if (at === first || at === box || outside) { e.preventDefault(); last.focus() }
  } else if (at === last || outside) {
    e.preventDefault()
    first.focus()
  }
}

/** Left and Right (and Home and End) on a row of tabs: focus moves to that tab and it is chosen. Only one tab of the
 *  row is a Tab stop (the chosen one: tabIndex 0, the rest -1), so Tab leaves the row in one press. */
export function tabListKeys(e) {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step && e.key !== 'Home' && e.key !== 'End') return
  const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')]
  const at = tabs.indexOf(document.activeElement)
  if (at < 0 || tabs.length < 2) return
  e.preventDefault()
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (at + step + tabs.length) % tabs.length
  tabs[next].focus()
  tabs[next].click()
}
