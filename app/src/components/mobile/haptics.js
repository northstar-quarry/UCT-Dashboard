/* Tiny haptics helper: one place every haptic cue goes through. Use sparingly:
 * on commit/selection, never on scroll or every tap.
 *
 * Inside the iOS app (capability `haptics`, lib/nativeBridge.js) the cue is the shell's real Taptic
 * Engine feedback: iOS has no navigator.vibrate, so before this a phone member felt nothing.
 * Everywhere else it is navigator.vibrate exactly as before, and a no-op where that is missing
 * (desktop, iOS Safari, the desktop app).
 */
import { hasNativeCapability, haptic } from '../../lib/nativeBridge'

const canVibrate = () =>
  typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'

// nativeKind: lib/nativeBridge.js haptic() words. pattern: the web navigator.vibrate pattern.
function fire(nativeKind, pattern) {
  if (hasNativeCapability('haptics')) {
    haptic(nativeKind)
    return true
  }
  if (!canVibrate()) return false
  try { return navigator.vibrate(pattern) } catch { return false }
}

export const tap = () => fire('selection', 10)            // light selection/toggle
export const light = () => fire('light', 8)               // a pull-to-refresh arming, a snap into place
export const impact = () => fire('medium', 18)            // swipe-action / long-press open
export const success = () => fire('success', [10, 40, 12])
export const warn = () => fire('warning', [22, 60, 22])

export default { tap, light, impact, success, warn }
