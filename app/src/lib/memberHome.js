// app/src/lib/memberHome.js — where a signed-in, paid member lands (iOS app program, 2026-12-19).
//
// Owner decision: the phone and tablet (mobile web AND the app) open to Today, the member's own dashboard; desktop keeps
// Charts, unchanged. Read at the moment of the redirect (a click or a sign-in), which is the one place a JS width read is
// right: the CSS-first rule is about layout at first paint, and nothing here paints.
import { isMobileApp } from './nativeBridge'

export const TOUCH_HOME = '/today'
export const DESKTOP_HOME = '/charts'

export function memberHome(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return DESKTOP_HOME
  if (win === (typeof window !== 'undefined' ? window : undefined) && isMobileApp()) return TOUCH_HOME
  try {
    return win.matchMedia && win.matchMedia('(max-width: 1024px)').matches ? TOUCH_HOME : DESKTOP_HOME
  } catch {
    return DESKTOP_HOME
  }
}
