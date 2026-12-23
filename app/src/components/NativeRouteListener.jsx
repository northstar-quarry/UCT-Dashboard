// Inside the phone app (mounted by Layout in a shell with the `quick-actions` capability; off first load). Null render.
//
// 1. A link the app is opened with while it runs (a universal link / App Link, or a home-screen quick action) routes
//    IN PLACE. Without a subscriber the shell's facade falls back to a full page load of the same path 2.5 s after the
//    event, which is slow and drops the page's state. Server paths (/api/...) still load as a document. On a touch
//    screen `/research/SYM` opens the ticker hub over the current page instead (lib/hubLink.js hubLinkHere).
// 2. A home-screen quick action's one-shot `qa=` (lib/quickActions.js) is applied once per navigation (the location key:
//    the same action twice is two navigations), then stripped like the chart deep link (history.state kept), so a reload
//    or Back is not a second instruction. Search opens the palette (Layout's gate, which opens as soon as its chunk
//    lands); Alerts opens the bell's list.
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { onNativeRoute } from '../lib/nativeBridge'
import { applyQuickAction, routeInPlace } from '../lib/quickActions'
import { hubLinkHere } from '../lib/hubLink'

export default function NativeRouteListener({ paletteRef }) {
  const navigate = useNavigate()
  const location = useLocation()
  // Lane P: on a touch screen a link to `/research/SYM` (an alert's universal link) opens the ticker hub over this
  // page, as a tapped notification does (NativePushTapRouter, lib/hubLink.js). A ref: the page it opens over is the
  // one the member is on THEN.
  const hereRef = useRef(location)
  hereRef.current = location
  useEffect(() => onNativeRoute((e) => routeInPlace(hubLinkHere(e?.path, hereRef.current), { navigate })), [navigate])
  useEffect(() => {
    applyQuickAction(location, { openPalette: () => paletteRef?.current?.open() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])
  return null
}
