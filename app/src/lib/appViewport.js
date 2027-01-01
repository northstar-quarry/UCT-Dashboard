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
//
// THE 1% RULE (2027-01-01: a dark strip 8 pt wide down the right edge of every screen, 13" iPad Pro held upright).
// WebKit's UI process shows a scale the page asks for only when it differs from the zoom already on screen by MORE
// than 1% (WKWebViewIOS.mm `_updateScrollViewForTransaction:` -> `scalesAreEssentiallyEqual`, 0.01; the same in every
// release from iOS 16 on). A page loads at zoom 1, so in a window up to 1% wider than the touch tier the scale asked
// for here was never shown: 1032 / 1024 = 1.0078. The page stayed 1024 pt wide at zoom 1 in a 1032 pt window, and
// the shell's own background filled the other 8 pt. A window 1035 pt or wider is past the 1% and was always right.
// So AT LOAD, in such a window, the viewport is set in two steps: first with an initial scale 2% over the one wanted
// (more than 2% from zoom 1: shown), and one painted frame later the viewport as it always was (2% from the first
// step: shown). Both steps lay the page out at the same width, so only the zoom differs for that one frame. If no
// frame is painted between the steps, WebKit sees the second one alone and the result is what it was before.
// Only the engine that has the rule does this: WebKit on iPhone / iPad, known by a CSS property no other engine has.
// Every other engine gets the one step it always got (the Android app, and the emulation the checks run in).
// Read from WebKit's source and from the app's pictures; NOT yet seen working in the real app.
import { BP } from '../styles/breakpoints'
import { isMobileApp } from './nativeBridge'

export const TOUCH_MAX_WIDTH = BP.tablet

/** The widest window-to-layout ratio WebKit would leave at zoom 1: its 1%, and a quarter more to stay clear of it. */
const DROPPED = 1.0125
/** The first step's scale over the wanted one. */
const KICK = 1.02
/** The second step never waits longer than this for two frames (a page that is not being painted gets none). */
export const KICK_MAX_MS = 1000

/** The first step's initial scale for a window `widthPt` wide; 0 when WebKit shows the wanted scale as asked. */
export function kickScaleFor(widthPt) {
  const s = widthPt / TOUCH_MAX_WIDTH
  return s > 1 && s <= DROPPED ? Math.round(s * KICK * 1000) / 1000 : 0
}

/** Does this engine have the 1% rule? WebKit on iPhone / iPad is the one engine with `-webkit-touch-callout`. */
function hasScaleRule(win) {
  try {
    return typeof win.requestAnimationFrame === 'function' && !!win.CSS && win.CSS.supports('-webkit-touch-callout', 'none')
  } catch {
    return false
  }
}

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
    let kicking = false // between the two steps a resize (the first step fires one) must not end the first early
    const apply = () => {
      if (kicking) return
      const want = viewportContentFor(base, windowWidthPt(win))
      scaled = want !== base
      if (meta.getAttribute('content') !== want) meta.setAttribute('content', want)
    }
    const kick = hasScaleRule(win) ? kickScaleFor(windowWidthPt(win)) : 0
    if (kick) {
      kicking = true
      scaled = true
      const second = viewportContentFor(base, windowWidthPt(win))
      meta.setAttribute('content', second.replace(/^width=\d+/, `$&, initial-scale=${kick}`))
      const end = () => {
        if (!kicking) return
        kicking = false
        apply()
      }
      win.requestAnimationFrame(() => win.requestAnimationFrame(end))
      win.setTimeout(end, KICK_MAX_MS)
    } else {
      apply()
    }
    win.addEventListener('resize', apply)
    win.addEventListener('orientationchange', apply)
    win.__uctAppViewport = { apply, base }
    return true
  } catch {
    return false
  }
}

installAppViewport()
