// The phone's text size inside the iPhone and Android apps (uct-ios bridge v8, capability `text-size`; lane A1).
//
// A member who set a larger text size on their phone (iOS Dynamic Type, Android "Font size") gets larger type here
// too, the way a native app follows it, but in a CONTROLLED way:
//  - the shell reports one number (1 = the phone's default size; iOS Extra Large = 1.12, Android 1.3 = 1.3);
//  - we clamp it to TEXT_SCALE_MIN..TEXT_SCALE_MAX, the range the layouts hold (tab bar, sheets, buttons);
//  - only the TYPE TOKENS scale (`--text-xs` .. `--text-3xl`, `--text-read`, and `--control-font` through them:
//    styles/tokens.css "System text size"). Dense tables and chart labels that use literal px stay exactly as dense,
//    the same doctrine as the phone comfort scale, and canvas charts never change.
// Android used to multiply EVERY font by the font scale itself (WebView text zoom), which is what broke layouts at
// large sizes; the v8 shell turns that off, so this is the one place the scale applies.
//
// A browser, the desktop app and an older phone app: nothing happens (no capability). There is no in-app text-size
// setting today; if one is added, it should call applyTextScale with its own value and stop following the phone.
import { getSystemTextSize, hasNativeCapability, onSystemTextSizeChange } from './nativeBridge'

export const TEXT_SCALE_MIN = 0.9
export const TEXT_SCALE_MAX = 1.25
/** The last scale this device applied: the next launch paints with it at once, so the page never jumps. */
export const TEXT_SCALE_KEY = 'uct.systemTextScale.v1'
export const TEXT_SCALE_ATTR = 'data-text-scale'
export const TEXT_SCALE_VAR = '--uct-text-scale'

/** The phone's scale as the page applies it: clamped, two decimals; anything unusable is 1. */
export function clampTextScale(scale) {
  const s = Number(scale)
  if (!Number.isFinite(s) || s <= 0) return 1
  return Math.round(Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, s)) * 100) / 100
}

/** Apply a scale to the document: `html[data-text-scale]` + `--uct-text-scale`; 1 removes both. Returns what applied. */
export function applyTextScale(scale, root = typeof document !== 'undefined' ? document.documentElement : null) {
  const s = clampTextScale(scale)
  if (!root) return s
  if (s === 1) {
    root.removeAttribute(TEXT_SCALE_ATTR)
    root.style.removeProperty(TEXT_SCALE_VAR)
  } else {
    root.setAttribute(TEXT_SCALE_ATTR, String(s))
    root.style.setProperty(TEXT_SCALE_VAR, String(s))
  }
  return s
}

function remember(storage, s) {
  try { storage?.setItem(TEXT_SCALE_KEY, String(s)) } catch { /* storage off: the next launch asks again */ }
}

/**
 * Follow the phone's text size for this page's life. Called once from main.jsx, before the first render. Returns an
 * unsubscribe. A no-op without the `text-size` capability.
 */
export function installSystemTextSize({ storage = globalThis.localStorage, root } = {}) {
  if (!hasNativeCapability('text-size')) return () => {}
  try {
    const cached = storage?.getItem(TEXT_SCALE_KEY)
    if (cached != null) applyTextScale(Number(cached), root)
  } catch { /* storage off */ }
  const follow = (r) => {
    if (!r || typeof r !== 'object') return
    remember(storage, applyTextScale(r.scale, root))
  }
  getSystemTextSize().then(follow, () => {})
  return onSystemTextSizeChange(follow)
}
