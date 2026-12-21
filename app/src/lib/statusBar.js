// The iOS app's status bar follows the site's theme (iOS app program PR-11). The shell takes
// 'DARK' (light text, for a dark page) or 'LIGHT' (dark text, for a light page): uct-ios
// bridge statusBar.setStyle. A no-op in a browser and the desktop app.
import { setStatusBarStyle } from './nativeBridge'

/** 'LIGHT' for the light theme family, 'DARK' for every other (OLED, Graphite, dark catalog themes). */
export function statusBarStyleFor(el) {
  return el?.dataset?.theme === 'light' ? 'LIGHT' : 'DARK'
}

let last = null
export function syncStatusBar(el) {
  const style = statusBarStyleFor(el)
  if (style === last) return style
  last = style
  setStatusBarStyle(style)
  return style
}

export function _resetStatusBarForTests() { last = null }
