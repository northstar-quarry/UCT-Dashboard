// Is a hardware keyboard attached? (Lane Y5 / continuity analysis X9: shortcut hints only when an iPad has one.)
//
// No browser API answers this, so the first key pressed while NOTHING EDITABLE has focus decides it: an on-screen
// keyboard only exists over a text field, so it can never send one. From then on <html data-hw-keyboard> is set for
// the session and touch-tier CSS may show the key hints it hides (`:global(html[data-hw-keyboard]) .keys`). A desktop
// never needs it: its hints are not hidden.
//
// The key is heard through the shortcut registry (TERM-063: no raw key listeners), as the OBSERVER
// `device.hardwareKeyboard`, declared `inEditable: false` — the registry's own focus guard is what leaves a key typed
// into a text field (what a soft keyboard does) out.
import { registerShortcuts } from '../pages/command/shortcutRegistry'

const subs = new Set()
let seen = false
let off = null

function onHardwareKey() {
  if (seen) return
  seen = true
  try { document.documentElement.setAttribute('data-hw-keyboard', '') } catch { /* no document */ }
  for (const fn of subs) { try { fn(true) } catch { /* a subscriber's bug is its own */ } }
  if (off) { off(); off = null }
}

/** Idempotent: the first caller installs it, every later call is a no-op (and none after a key decided it). */
export function installHardwareKeyboardDetect() {
  if (off || seen || typeof window === 'undefined') return
  off = registerShortcuts({ 'device.hardwareKeyboard': onHardwareKey })
}

export function hasHardwareKeyboard() { return seen }
export function subscribeHardwareKeyboard(fn) { subs.add(fn); return () => subs.delete(fn) }

export function __resetHardwareKeyboardForTest() {
  seen = false
  if (off) { off(); off = null }
  subs.clear()
  try { document.documentElement.removeAttribute('data-hw-keyboard') } catch { /* no document */ }
}
