// app/src/lib/appViewport.js — the iPad app gets the TOUCH tier at every window size (iOS app, defect D1, 2026-12-19).
//
// WHY. The touch tier (tab bar, 44 pt targets, readable type, no hover-only controls) is `max-width: 1024px`
// (styles/breakpoints.js BP.tablet, copied into ~500 CSS media queries and read by every useBreakpoint hook). A
// 13" iPad is 1032 pt wide in portrait and 1376 pt in landscape (11": 1194/1210 landscape), so inside the app it
// got the DESKTOP UI: the left rail, 9-11 px text, hover and right-click controls.
//
// HOW, with no second authority. Inside the iOS / Android app only (nativeBridge.isMobileApp(): never a browser,
// never the desktop app), when the WINDOW is wider than BP.tablet, the layout viewport is set to BP.tablet CSS
// px (`<meta name="viewport" content="width=1024, ...">`) and WebKit scales it to the window: 1032 pt -> x1.008,
// 1376 pt -> x1.34 (13 px UI text reads at ~17.5 pt, the iOS body size). Every CSS media query, matchMedia and
// innerWidth then answers "touch" by themselves: the tier boundary stays ONE number (BP.tablet) and the app
// changes only the width that is measured against it. At or under BP.tablet (iPhone, iPad Split View / Slide
// Over / Stage Manager windows, 11" portrait) the original `width=device-width` stays, so nothing changes there.
//
// The window width is read in POINTS (visualViewport.width x visualViewport.scale), so it is measured the same
// before and after the switch: re-running is a no-op, and a window that shrinks (Split View) or rotates is
// re-decided on `resize`. Pinch zoom is off in the app (capacitor.config zoomEnabled false).
//
// CANVAS. WKWebView keeps devicePixelRatio at the screen scale under page scale, so a canvas (charts) sized by
// it would be stretched x1.34 and blurry; while scaled, devicePixelRatio answers screen scale x page scale (it
// is a [Replaceable] window attribute). Engines that already include the page scale give the same number.
import { BP } from '../styles/breakpoints'
import { isMobileApp } from './nativeBridge'

export const TOUCH_MAX_WIDTH = BP.tablet

/** The window width in points (CSS px at page scale 1), whatever the layout viewport is set to. */
export function windowWidthPt(win) {
  const vv = win.visualViewport
  if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.scale) && vv.scale > 0) return Math.round(vv.width * vv.scale)
  return Math.round(win.innerWidth || 0)
}

/** The viewport content for a window `widthPt` wide, from the page's own `base` content. */
export function viewportContentFor(base, widthPt) {
  if (!(widthPt > TOUCH_MAX_WIDTH)) return base
  const parts = String(base).split(',').map((s) => s.trim()).filter(Boolean)
    .filter((p) => !/^(width|initial-scale|minimum-scale|maximum-scale)\s*=/i.test(p))
  return [`width=${TOUCH_MAX_WIDTH}`, ...parts].join(', ')
}

/** Install in the phone / tablet app (main.jsx, before the app's modules render). Idempotent; never throws. */
export function installAppViewport(win = typeof window !== 'undefined' ? window : null) {
  try {
    if (!win || !win.document || !isMobileApp()) return false
    if (win.__uctAppViewport) return true
    const meta = win.document.querySelector('meta[name="viewport"]')
    if (!meta) return false
    const base = meta.getAttribute('content') || 'width=device-width, initial-scale=1.0'
    const screenScale = Number(win.devicePixelRatio) || 1 // read at page scale 1, before any switch
    const pageScale = () => {
      const s = win.visualViewport && win.visualViewport.scale
      return Number.isFinite(s) && s > 0 ? s : 1
    }
    let scaled = false
    try {
      Object.defineProperty(win, 'devicePixelRatio', {
        configurable: true,
        get: () => (scaled ? screenScale * pageScale() : screenScale),
      })
    } catch { /* a non-replaceable devicePixelRatio: canvases stay at screen scale */ }
    const apply = () => {
      const want = viewportContentFor(base, windowWidthPt(win))
      scaled = want !== base
      if (meta.getAttribute('content') !== want) meta.setAttribute('content', want)
    }
    apply()
    win.addEventListener('resize', apply)
    win.addEventListener('orientationchange', apply)
    win.__uctAppViewport = { apply, base }
    return true
  } catch {
    return false
  }
}

installAppViewport()
