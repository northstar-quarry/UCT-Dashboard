// useKeyboardVisible — infers a soft keyboard from a >150px visualViewport height drop.
//
// ⛔ BEFORE YOU DELETE THIS AS "REDUNDANT WITH useTextInputFocus": read this block. Increment 3
// added `hub/useTextInputFocus.js`, which reads focus directly, and `HubRoot.jsx:272` ORs the two
// (`keyboardVisible || textInputFocused || viewportHidden`). The stated reason for keeping BOTH
// was a sentence in `hub/useTextInputFocus.js:15-17` — "a soft keyboard can also cover the pad
// when focus is somewhere this hook cannot see (a cross-origin iframe)" — and that sentence had
// never been measured. It has now been, twice over, and the answer is not what the sentence says.
//
// MEASURED 2026-09-10 (Increment 4 Stream E; Playwright, 390x844, two local origins, the SHIPPED
// `isTextEntry` extracted from its own file and evaluated in the page — see the recorded table in
// `hub/iframeFocusBlindSpot.test.jsx`):
//
//   * chromium AND webkit: with a text field inside a CROSS-ORIGIN iframe genuinely holding focus
//     (confirmed from inside the frame), the parent's `document.activeElement` is the IFRAME
//     element and `isTextEntry` returns FALSE. The focus hook is blind. Claim SUPPORTED.
//   * ⭐ and it is blind to a SAME-ORIGIN iframe too, identically. The origin is not what blinds
//     it — any nested browsing context does. Cross-origin merely removes the workaround: the
//     parent can read a same-origin frame's `contentDocument.activeElement` and gets `null` for a
//     cross-origin one. So the justification is wider than it was written, not narrower.
//
// ⛔ WHAT IS STILL UNMEASURED: whether a soft keyboard actually RISES in that case and takes more
// than the 150px threshold below. That needs a real touch device with a real keyboard — jsdom has
// no viewport, a headless engine has no keyboard (visualViewport read 844 of 844 throughout), and
// the device path is shut while BrowserStack AUTOMATE quota is expired. Filed OPEN, not resolved
// by argument. "The focus hook is blind there" is not the same claim as "a keyboard rises there".
//
// REACHABILITY TODAY: app/src renders exactly two iframes. `NoteVideoHero.jsx:66` is a YouTube
// embed on notebook notes (a shipped hub mode since B10) whose default player has no text field;
// `OptionsFlow_admin.jsx:22` is a TradingView `widgetembed` with `symboledit=1` — a real text
// entry in a cross-origin frame — in a file with zero importers. So the mechanism is real and the
// product does not exercise it yet. That argues for leaving the OR alone: the next embed that
// ships with a search box switches the case on with no change here.
//
// ⚠️ AND THIS HOOK IS NOT HUB-LOCAL. `components/MobileNav.jsx:49` consumes it too, so removing
// it was never a joystick-hub decision to make alone.
//
// ⚠️ TWO DEFECTS OBSERVED WHILE MEASURING (Stream E owned this file for a measurement, not a rewrite):
//   1. FIXED 2026-12-27 (iPad app): `fullHeight` was captured ONCE at mount, so a rotation made every later
//      comparison relative to a stale baseline. Measured (WebKit, the iPad app's 1024-wide layout viewport):
//      portrait 1365 -> landscape 768 read as a 597px "keyboard", so MobileNav hid the top bar (Search, the bell)
//      AND the tab bar for as long as the iPad stayed sideways. Now the baseline is kept PER ORIENTATION (the
//      device's, never the viewport's aspect, which a soft keyboard can flip) and only ever grows.
//   2. there is no initial sync — mount with the keyboard already up and this reports false until
//      the next `resize` event, which may never come.
import { useState, useEffect } from 'react'

/** 'landscape' | 'portrait' of the DEVICE: screen.orientation, else iOS's legacy window.orientation (+-90 sideways),
 *  else the screen's own sides. Never the viewport's aspect: a keyboard that shrinks the viewport can make it wide. */
export function deviceOrientation(win = window) {
  try {
    const t = win.screen && win.screen.orientation && win.screen.orientation.type
    if (typeof t === 'string' && t) return t.startsWith('landscape') ? 'landscape' : 'portrait'
  } catch { /* not readable here */ }
  const o = Number(win.orientation)
  if (win.orientation != null && Number.isFinite(o)) return Math.abs(o) === 90 ? 'landscape' : 'portrait'
  const sc = win.screen
  return sc && sc.width > sc.height ? 'landscape' : 'portrait'
}

export default function useKeyboardVisible() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    // Use visualViewport API (best support on iOS/Android)
    const vv = window.visualViewport
    if (!vv) return

    const threshold = 150 // keyboard is at least 150px
    // The full (keyboard-down) height, one per device orientation: first seen as the window's height, raised by any
    // taller visual viewport (a toolbar that collapsed). A soft keyboard lowers only the visual viewport, so it never
    // lowers a baseline; a rotation reads its own.
    const fullHeight = { [deviceOrientation()]: window.innerHeight }

    const handleResize = () => {
      const k = deviceOrientation()
      if (!(k in fullHeight)) fullHeight[k] = window.innerHeight
      if (vv.height > fullHeight[k]) fullHeight[k] = vv.height
      setVisible((fullHeight[k] - vv.height) > threshold)
    }

    vv.addEventListener('resize', handleResize)
    return () => vv.removeEventListener('resize', handleResize)
  }, [])

  return visible
}
