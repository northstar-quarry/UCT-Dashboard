// app/src/components/voice/orbCoachmark.js: when the one-time "Meet Compass" card (FloatingOrb.jsx) is owed.
import { isMobileApp } from '../../lib/nativeBridge'

// The key itself is FloatingOrb's (it is declared there, in the persistence manifest's file list); it is passed in.
// App defect D16 (2026-12-20): inside the iOS / Android app the card never shows on the first days. App Review (and every
// new member) opens the app to read it first; a tip that arrives with the first screen is the first thing they have to
// dismiss. The app waits until the member has opened it on APP_COACHMARK_LAUNCH different days, by when they know the
// screens and the tip is news. Counted in the card's own key (no new storage: '1' = seen, as before; 'app:N:YYYY-MM-DD'
// = opened on N days, the last one that date), at most once per page load (a launch of the app shell is a page load).
export const APP_COACHMARK_LAUNCH = 3
let appLaunchCounted = false
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** Whether the "Meet Compass" card is still owed to this member: never seen, and (in the app) its day has come. */
export function coachmarkOwed(key, { storage = globalThis.localStorage, inApp = isMobileApp(), now = new Date() } = {}) {
  let raw = null
  try { raw = storage?.getItem(key) ?? null } catch { return false }
  const m = typeof raw === 'string' ? /^app:(\d+)(?::(\d{4}-\d{2}-\d{2}))?$/.exec(raw) : null
  if (raw != null && !m) return false                    // seen ('1', or any legacy value)
  if (!inApp) return true                                // a browser: shown on the first visit, as before
  let n = m ? Number(m[1]) || 0 : 0
  const today = localDay(now)
  if (!appLaunchCounted && (!m || m[2] !== today)) {
    appLaunchCounted = true
    n += 1
    try { storage?.setItem(key, `app:${n}:${today}`) } catch { /* storage off: never shown, never counted */ }
  }
  return n >= APP_COACHMARK_LAUNCH
}
/** Test seam: a fresh page load. */
export function __resetCoachmarkLaunchForTests() { appLaunchCounted = false }

