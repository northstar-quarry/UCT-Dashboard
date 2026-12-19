// app/src/lib/inAppMode.js — "are we inside the UCT iPhone/Android app?" (iOS app program, 2026-12-19).
//
// ⚠️ A STAND-IN, deliberately trivial. Lane A's `lib/nativeBridge.js` (website-build-spec §3: getNativeBridge /
// nativePlatform / isNativeApp / isMobileApp) is the real authority and REPLACES this module when it lands: swap the
// imports to `isMobileApp()` and delete this file. Until then this reads the same object the shell injects at document
// start (`window.uctNative = { platform, bridgeVersion, capabilities, ... }`) with the same validity test, so the
// two can never disagree about a given page. The desktop app (`window.uctDesktop`) is NOT an "app" here: its rules are
// the browser's.
const MOBILE_PLATFORMS = new Set(['ios', 'android'])

/** True inside the iOS/Android app shell. Never throws. */
export function isMobileAppShell(win = typeof window !== 'undefined' ? window : null) {
  try {
    const n = win?.uctNative
    return Boolean(n) && MOBILE_PLATFORMS.has(n.platform) && Number.isFinite(n.bridgeVersion)
      && Array.isArray(n.capabilities)
  } catch {
    return false
  }
}

/** Stamp `html[data-native="<platform>"]` before first paint so CSS can key on it (main.jsx). Idempotent. */
export function stampInAppMode(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || !isMobileAppShell()) return false
  try { doc.documentElement.setAttribute('data-native', window.uctNative.platform) } catch { return false }
  return true
}
