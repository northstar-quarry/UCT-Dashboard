// useKeyboardVisible — infers a soft keyboard from a visualViewport height drop of more than 150 points, and only
// while something that can type holds focus (2026-12-30; until then: any >150px drop). How it decides: the block
// above the code.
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
//      ⚰️ THAT FIX DID NOT HOLD IN THE REAL APP. Seen 2026-12-29 (iPad simulator, the App Store screenshot capture,
//      Today turned to landscape): the top bar's banner sat its own height above the screen and there was no tab
//      bar, for as long as the iPad stayed sideways. No navigation at all, and Search out of reach. It had been
//      checked in WebKit emulation, where the new size and the new orientation value arrive together. In the app
//      they do not (read from WebKit's source, not measured in the app):
//        * a plain WKWebView, which the app is, resizes the page when its own bounds change, at the START of the
//          turn (WKWebViewIOS.mm `setBounds:` -> `_frameOrBoundsMayHaveChanged` -> `_dispatchSetViewLayoutSize`);
//        * it tells the page the new orientation only from `_windowDidRotate:` (UIWindowDidRotateNotification, the
//          END of the turn). `screen.orientation`, `window.orientation` and `orientationchange` all come from that
//          one call (WebPageProxyIOS.mm `setDeviceOrientation`). A browser that drives the turn itself hands over
//          both in one update (`_beginAnimatedResizeWithUpdates:`), which is why emulation and Safari looked right.
//      So the resize was read under the OLD orientation's baseline: portrait's 1365 against landscape's 768, a 597px
//      "keyboard". Nothing resized again when the orientation value caught up and this hook listened to nothing
//      else, so the answer stayed. Turning back then wrote portrait's height into the LANDSCAPE baseline, which only
//      ever grew: from the second turn on, landscape was wrong until a reload.
//      Not the cause, as far as the source shows: "the visual viewport resizes before `innerHeight` has changed".
//      Both are read off the page's one frame view (LocalDOMWindow.cpp `innerHeight`, VisualViewport.cpp `update`),
//      and the late orientation value explains what was seen without it. The rail holds that order anyway, and
//      `innerHeight` is no longer read at all.
//   2. there is no initial sync — mount with the keyboard already up and this reports false until
//      the next `resize` event, which may never come. STILL TRUE for the keyboard itself (2026-12-30): the page is
//      now read once at mount, but that reading can only learn the window's shape. A keyboard is known by a drop.
//
// HOW IT DECIDES NOW (2026-12-30; rail: useKeyboardVisible.rotation.test.js). No orientation value is read, and no
// height is kept from one window shape for another. A reading is the visual viewport's own three numbers, which
// WebKit updates as one (width, height, scale): the window's width and the visible height, both in POINTS (x scale),
// so the iPad app's 1024-wide page, a zoomed page and a phone all read alike.
//   * Nothing that can type holds focus (no text field, no editable region, no embedded frame): no keyboard can be
//     up. The answer is "no", and the height just read IS this window's full height. A turn, Split View and a
//     Stage Manager resize are all only that.
//   * Something that can type holds focus, and the window is as wide as at the last reading (a keyboard never
//     changes the width): a keyboard is up when the visible height is more than 150 points under the full height.
//   * It holds focus and the width changed (a turn, or the window re-sized, while typing): the answer carries over.
//     A keyboard that was up is still up, and its full height is not known until the view grows by a keyboard's
//     worth; one that was not up has not come, so the new height is the full height.
//   * It cannot stay wrong. While the answer is "up", focus is looked at once a second; after two looks in a row with
//     nothing that can type, the page is read again and the first rule ends it. (Two looks, never the instant focus
//     leaves: a press on a form's own Send takes focus before its click, and bars that came back under the finger
//     took the click. hub/useTextInputFocus.js, PRESS_SETTLE_MS.) The app needs it: its shell can stop shrinking the
//     page after a turn made while typing (Capacitor Keyboard, `setKeyboardHeight`: an unchanged height returns
//     early, and the turn itself puts the web view back to full size), and then no resize says the keyboard left.
//   Known and left: an iPad with a hardware keyboard, typing, whose Stage Manager window is made SHORTER at the same
//   width, reads as a keyboard until the field lets go (plus up to two seconds). The page cannot tell the two apart.
//
// WHY NOT THE APP SHELL'S OWN KEYBOARD EVENTS (Capacitor's `keyboardWillShow` / `keyboardDidHide` on `window`). They
// are not in the shell's contract (the uct-ios repo's contract/bridge.json has no keyboard capability, and
// lib/nativeBridge.js is this site's one door to a shell), they could not be tried in the real app from here, and a
// hide that never arrives is a latch of its own. If the shell ever offers a contracted keyboard capability, read it
// here for the app and keep this for browsers.
import { useState, useEffect } from 'react'
import { isTextEntry } from '../hub/useTextInputFocus'

/** A keyboard covers at least this much of the window, in points (the old 150px: the same number at scale 1). */
export const KEYBOARD_MIN = 150
/** While the answer is "up", how often focus is looked at. Two looks in a row with nothing typing end it. */
export const FOCUS_CHECK_MS = 1000

/** Can what holds focus raise a keyboard? A text field or an editable region; and an embedded frame, because the page
 *  cannot see what is focused inside one (hub/iframeFocusBlindSpot.test.jsx). */
export function canType(doc = typeof document !== 'undefined' ? document : null) {
  let el = doc ? doc.activeElement : null
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
  return !!el && (el.tagName === 'IFRAME' || isTextEntry(el))
}

/** One reading of the page: who holds focus, the window's width and the visible height (both in points). */
function readKeyboardView(win = window) {
  const vv = win.visualViewport
  const scale = Number(vv.scale) > 0 ? Number(vv.scale) : 1
  return { typing: canType(win.document), w: (Number(vv.width) || 0) * scale, h: (Number(vv.height) || 0) * scale }
}

/** Before the first reading. */
export const NO_KEYBOARD = Object.freeze({ w: null, free: 0, low: 0, up: false })

/**
 * The answer after one more reading. Pure: `prev` is what the last call returned.
 *   w     the window's width at that reading
 *   free  the visible height with no keyboard at that width (Infinity: not known, we turned with the keyboard up)
 *   low   the lowest height seen at that width since `free` was last known
 *   up    the answer: a keyboard covers the page
 */
export function nextKeyboardState(prev, { typing, w, h }) {
  if (!typing) return { w, free: h, low: h, up: false }
  const sameWidth = prev.w != null && Math.abs(w - prev.w) < 2
  if (!sameWidth) return { w, free: prev.up ? Infinity : h, low: h, up: prev.up }
  const low = Math.min(prev.low, h)
  const free = prev.free === Infinity ? (h - low > KEYBOARD_MIN ? h : Infinity) : Math.max(prev.free, h)
  return { w, free, low, up: free - h > KEYBOARD_MIN }
}

export default function useKeyboardVisible() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    // Use visualViewport API (best support on iOS/Android)
    const vv = window.visualViewport
    if (!vv) return

    let state = NO_KEYBOARD
    let watch = 0
    let idle = 0
    const read = () => {
      state = nextKeyboardState(state, readKeyboardView(window))
      setVisible(state.up)
      if (state.up && !watch) {
        idle = 0
        watch = setInterval(look, FOCUS_CHECK_MS)
      } else if (!state.up && watch) {
        clearInterval(watch)
        watch = 0
      }
    }
    // Only while the answer is "up": nothing that can type, twice in a row, and the page is read again.
    const look = () => {
      idle = canType(document) ? 0 : idle + 1
      if (idle >= 2) read()
    }

    read()
    vv.addEventListener('resize', read)
    return () => {
      vv.removeEventListener('resize', read)
      if (watch) clearInterval(watch)
    }
  }, [])

  return visible
}
