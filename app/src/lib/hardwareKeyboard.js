// Is a hardware keyboard attached? (Lane Y5 / continuity analysis X9: shortcut hints only when an iPad has one.)
//
// No browser API answers this, so the FIRST key a soft keyboard cannot send decides it: any key while nothing
// editable has focus (an on-screen keyboard only exists over a text field), a Cmd/Ctrl/Alt combination, or Tab,
// Escape or an arrow. From then on <html data-hw-keyboard> is set for the session and touch-tier CSS may show the
// key hints it hides (`:global(html[data-hw-keyboard]) .keys`). A desktop never needs it: its hints are not hidden.

const SOFT_CANNOT_SEND = new Set(['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
const subs = new Set()
let seen = false

function editable(el) {
  if (!el || el === document.body) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function isHardwareKeyEvent(e) {
  if (!e || e.isComposing) return false
  if (e.metaKey || e.ctrlKey || e.altKey) return true
  if (SOFT_CANNOT_SEND.has(e.key)) return true
  return !editable(e.target)
}

function onKey(e) {
  if (seen || !isHardwareKeyEvent(e)) return
  seen = true
  try { document.documentElement.setAttribute('data-hw-keyboard', '') } catch { /* no document */ }
  for (const fn of subs) { try { fn(true) } catch { /* a subscriber's bug is its own */ } }
  window.removeEventListener('keydown', onKey, true)
}

let installed = false
export function installHardwareKeyboardDetect() {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('keydown', onKey, true)
}

export function hasHardwareKeyboard() { return seen }
export function subscribeHardwareKeyboard(fn) { subs.add(fn); return () => subs.delete(fn) }

export function __resetHardwareKeyboardForTest() {
  seen = false
  installed = false
  subs.clear()
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey, true)
  try { document.documentElement.removeAttribute('data-hw-keyboard') } catch { /* no document */ }
}
