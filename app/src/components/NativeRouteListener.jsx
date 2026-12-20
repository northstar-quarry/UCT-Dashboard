// Inside the phone app: a link the app is opened with while it runs (a universal link / App Link, or a home-screen
// quick action, lib/quickActions.js) routes IN PLACE. Without a subscriber the shell's facade falls back to a full page
// load of the same path 2.5 s after the event, which is slow and drops the page's state. Null render; mounted only in
// the phone app (App.jsx). Server paths (/api/...) still load as a document.
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { onNativeRoute } from '../lib/nativeBridge'
import { routeInPlace } from '../lib/quickActions'

export default function NativeRouteListener() {
  const navigate = useNavigate()
  useEffect(() => onNativeRoute(({ path }) => routeInPlace(path, { navigate })), [navigate])
  return null
}
