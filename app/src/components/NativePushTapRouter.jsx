// X1 (2026-12-20): a tapped notification opens its screen INSIDE the running page (router navigate), not by
// reloading the whole site. Until this the site never subscribed to `push.onTap`, so the phone shell's own
// fallback (`location.assign(origin + path)`, the uct-ios bridge) ran after a 2.5 s grace: every tap was a
// cold page load. Now a price alert lands on `/charts?sym=…&alert=<id>` in the page already open (warm tap), and
// Back returns to the screen the member was on.
//
// Capability-gated, never platform-named: `onPushTap` is a no-op wherever `native-push` is not reported (a browser,
// the desktop app, an older shell), so this mounts everywhere. A tap that arrived before the page subscribed (a cold
// start) is queued by the shell and delivered on subscribe.
import { useEffect, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { onPushTap } from '../lib/nativeBridge'
import { safeInternalPath } from '../utils/safeInternalPath'
import { hubLinkHere } from '../lib/hubLink'

export function pushTapPath(event, origin) {
  return safeInternalPath(event && event.path, origin)
}

export default function NativePushTapRouter() {
  // ONE subscription for the page's life: `navigate` changes identity on every navigation, and re-subscribing would
  // hand the shell a new listener each time (a tap between the two would find none and reload the page).
  const navigateRef = useRef(null)
  navigateRef.current = useNavigate()
  // Lane Y4: a catalyst / news / filing alert (`/today?hub=SYM`) opens the hub over the page the member is on
  // (a warm tap), not a trip to Today (lib/hubLink.js). A cold start is on its first page, Today in the app.
  const hereRef = useRef(null)
  hereRef.current = useLocation()
  useEffect(() => onPushTap((e) => {
    const path = pushTapPath(e, window.location.origin)
    if (path) navigateRef.current?.(hubLinkHere(path, hereRef.current))
  }), [])
  return null
}
