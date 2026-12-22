// The iOS app's status bar follows the site's theme (iOS app program PR-11). The shell takes
// 'DARK' (light text, for a dark page) or 'LIGHT' (dark text, for a light page): uct-ios
// bridge statusBar.setStyle. A no-op in a browser and the desktop app.
import { setStatusBarStyle } from './nativeBridge'
import { THEME_CACHE_KEY } from '../styles/appThemes'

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

// ── theme-color (top-tier audit #14) ─────────────────────────────────────────
// `<meta name="theme-color">` tints the browser's (and Android's) bars. It was a hard-coded dark #0a0a0c, so the
// Light theme got a dark bar. It now follows the APPLIED theme: the page's own `--bg` after Layout sets the theme
// (base themes from tokens.css, catalog themes from their inline tokens), never a restated colour table. The colour is
// also kept beside the cached theme so index.html's first-paint script can set it before React (styles/appThemes.js).

export function themeColorFor(el) {
  try { return getComputedStyle(el).getPropertyValue('--bg').trim() || null } catch { return null }
}

let lastColor = null
export function syncThemeColor(el, doc = typeof document !== 'undefined' ? document : null) {
  const color = el && doc ? themeColorFor(el) : null
  if (!color) return null
  if (color !== lastColor || doc.querySelector('meta[name="theme-color"]')?.getAttribute('content') !== color) {
    let meta = doc.querySelector('meta[name="theme-color"]')
    if (!meta) { meta = doc.createElement('meta'); meta.setAttribute('name', 'theme-color'); doc.head.appendChild(meta) }
    meta.setAttribute('content', color)
    lastColor = color
  }
  try {
    const c = JSON.parse(localStorage.getItem(THEME_CACHE_KEY) || 'null')
    if (c && c.dataTheme === el.dataset?.theme && c.bg !== color) localStorage.setItem(THEME_CACHE_KEY, JSON.stringify({ ...c, bg: color }))
  } catch { /* private mode / quota: the first paint keeps the html default */ }
  return color
}

export function _resetThemeColorForTests() { lastColor = null }
