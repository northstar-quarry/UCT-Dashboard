// Records where the member is, for "Pick up where you left off" on their other devices (Lane Y4 / X5, owner D5
// 2026-12-20). Mounted once in Layout (lazy: nothing on first paint). Renders nothing.
//
// When: 2 s after the place settles (a route, the chart's symbol or timeframe, the Wire section on screen), and at
// once when the page is hidden (the app goes to the background, a tab is switched, the window closes). The same
// place is re-sent at most every 5 minutes. What: `lib/places.js` `placeFor`; the server rebuilds the URL from an
// allow-list and drops everything else (api/services/member_places.py).
//
// ⛔ Off for a member who switched it off: the server answers `reason: "off"` and this stops for the page's life (the
// next load asks again; switching it back on in Settings resumes it at once, `resumePlaceRecording`).
// ⛔ Never a request for a signed-out visitor, and never one per scroll: the Wire's section is read when a scroll
// has been quiet for the debounce.
import { useContext, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { AuthContext } from '../context/AuthContext'
import {
  PLACES_URL, RECORD_DEBOUNCE_MS, placeDeviceId, placeDeviceClass, placeFor, shouldSend, usePlaceDetail,
  wireSectionOnScreen, placeRecordingStopped, stopPlaceRecording,
} from '../lib/places'
import { WIRE_PATH } from '../lib/wireLink'


function send(place, { keepalive = false } = {}) {
  const device_id = placeDeviceId()
  if (!device_id || placeRecordingStopped()) return Promise.resolve(null)
  return fetch(PLACES_URL, {
    method: 'POST',
    credentials: 'same-origin',
    keepalive,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id, device_class: placeDeviceClass(), url: place.url, title: place.title }),
  }).then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (j && j.reason === 'off') stopPlaceRecording()
    return j
  }).catch(() => {
    // A write nobody waits on: a place that did not reach the server is simply not offered on the other devices,
    // and the next place is sent as usual. Nothing reads this result as an answer.
  })
}

// The recorder's state lives in one object the effects own (`st`): what is on screen, the pending debounce, the last
// place sent. Plain functions over it, so nothing reads a ref while rendering.
function placeNow(st) {
  const { loc, detail } = st
  let d = detail
  if (loc.pathname === WIRE_PATH) {
    const s = wireSectionOnScreen()
    if (s) d = { path: WIRE_PATH, anchor: s.anchor, anchorLabel: s.label }
  }
  return placeFor(loc, d, typeof document !== 'undefined' ? document.title : '')
}

function flush(st, opts) {
  clearTimeout(st.timer)
  st.timer = null
  const place = placeNow(st)
  const now = Date.now()
  if (placeRecordingStopped() || !shouldSend(place, st.last, now)) return
  st.last = { url: place.url, at: now }
  send(place, opts)
}

function schedule(st) {
  clearTimeout(st.timer)
  st.timer = setTimeout(() => flush(st), RECORD_DEBOUNCE_MS)
}

function recState(ref) {
  if (!ref.current) ref.current = { timer: null, last: null, loc: { pathname: '' }, detail: null }
  return ref.current
}

export default function PlaceRecorder() {
  const auth = useContext(AuthContext)
  const signedIn = !!auth?.user?.id
  const location = useLocation()
  const detail = usePlaceDetail()
  const stRef = useRef(null)
  const { pathname, search, hash } = location

  // A settled place: a route, a published detail (the chart's symbol / timeframe), the sign-in. Signed out, none of
  // these effects is armed, so nothing is ever sent.
  useEffect(() => {
    const st = recState(stRef)
    st.loc = { pathname, search, hash }
    st.detail = detail
    if (!signedIn) return undefined
    schedule(st)
    return () => clearTimeout(st.timer)
  }, [signedIn, pathname, search, hash, detail])

  // The Wire: the section on screen is the place, read once a scroll has been quiet for the debounce.
  useEffect(() => {
    if (!signedIn || pathname !== WIRE_PATH || typeof document === 'undefined') return undefined
    const st = recState(stRef)
    const onScroll = () => schedule(st)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, { capture: true })
  }, [signedIn, pathname])

  // Hidden (background, tab switch, window closing): record now, with keepalive so the request survives the page.
  useEffect(() => {
    if (!signedIn || typeof document === 'undefined') return undefined
    const st = recState(stRef)
    const onHide = (e) => {
      if (e?.type === 'pagehide' || document.visibilityState === 'hidden') flush(st, { keepalive: true })
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onHide)
    }
  }, [signedIn])

  return null
}
