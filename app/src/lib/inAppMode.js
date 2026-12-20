// app/src/lib/inAppMode.js — stamps `html[data-native="<platform>"]` inside the iPhone / Android app (iOS app program,
// 2026-12-19), so CSS can key on the app (status-bar insets, app-only rules) before first paint.
//
// The authority is `lib/nativeBridge.js` (isMobileApp / nativePlatform, iOS PR-1): this module only stamps its
// answer. The desktop app (window.uctDesktop) is never stamped: its rules are the browser's.
import { isMobileApp, nativePlatform } from './nativeBridge'

/** Stamp `html[data-native]` (main.jsx, before render). Idempotent; never throws. */
export function stampInAppMode(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || !isMobileApp()) return false
  try { doc.documentElement.setAttribute('data-native', nativePlatform()) } catch { return false }
  return true
}
