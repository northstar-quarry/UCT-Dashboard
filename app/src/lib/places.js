// ── The member's places: "Pick up where you left off" (Lane Y4 / continuity spec X5 §3.4, owner D5 2026-12-20) ──
//
// Every device records where the member is (a page, the chart's symbol and timeframe, the Wire section on screen) to
// `/api/me/places`, and Today on ANOTHER device offers it back: "On your computer · NVDA 1D chart · 12m ago". What
// is stored, for how long and the opt-out: api/services/member_places.py (the server REBUILDS the URL from an
// allow-list, so nothing in a query string that is not a view parameter is ever kept).
//
// This module holds the pure parts and the small "place detail" store pages publish to (the chart's symbol is not in
// its URL: the deep link is stripped once applied). The recorder: components/PlaceRecorder.jsx. The card:
// pages/today/PickUpCard.jsx. The switch: pages/settings/PlacesCard.jsx.

import { useSyncExternalStore } from 'react'
import { chartsLinkPath, CHARTS_PATH } from './chartDeepLink'
import { WIRE_PATH, WIRE_SECTION_PREFIX } from './wireLink'

export const PLACES_URL = '/api/me/places'
export const PLACES_SETTINGS_URL = '/api/me/places/settings'
/** This device's random id (device-local by design: it names the device). */
export const PLACE_DEVICE_KEY = 'uct.placeDevice'
/** The newest place the member dismissed on Today, per device (the card returns when a newer one exists). */
export const PICKUP_DISMISSED_KEY = 'uct.pickup.dismissedAt'
/** How many rows the Today card had the last time this device drew it (0 to 3): the room it keeps while it loads. */
export const PICKUP_ROWS_KEY = 'uct.pickup.rows'
export const RECORD_DEBOUNCE_MS = 2000
/** The same place again is re-sent at most this often (it refreshes the place's time on the server). */
export const RESEND_SAME_MS = 5 * 60 * 1000

const BRAND_SUFFIX = /\s+[—–-]\s+UCT Intelligence\s*$|\s*·\s*UCT Intelligence\s*$/

// ── the device ────────────────────────────────────────────────────────────────────────────────────

function randomId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const b = crypto.getRandomValues(new Uint8Array(12))
      return `d${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`
    }
  } catch { /* fall through */ }
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

/** This device's id, made once and kept in localStorage. Null when storage is unavailable (nothing is recorded). */
export function placeDeviceId(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null
  try {
    let id = storage.getItem(PLACE_DEVICE_KEY)
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = randomId()
      storage.setItem(PLACE_DEVICE_KEY, id)
    }
    return id
  } catch {
    return null
  }
}

/** 'phone' | 'tablet' | 'desktop', from the device (a touch screen and its short side), never the window: a narrow
 *  desktop window is still the desktop. Pure given its inputs. */
export function placeDeviceClass(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return 'desktop'
  let touch = false
  try { touch = !!win.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches } catch { touch = false }
  if (!touch) return 'desktop'
  const s = win.screen || {}
  const short = Math.min(Number(s.width) || 0, Number(s.height) || 0) || Math.min(win.innerWidth || 0, win.innerHeight || 0)
  return short > 0 && short < 600 ? 'phone' : 'tablet'
}

// ── recording on / off for this page's life ─────────────────────────────────────────────────────────

let stopped = false
/** The server said the member switched it off (`reason: "off"`): no more requests until a reload or a resume. */
export function stopPlaceRecording() { stopped = true }
/** Settings turned it back on (pages/settings/PlacesCard.jsx): resume without a reload. */
export function resumePlaceRecording() { stopped = false }
export const placeRecordingStopped = () => stopped

// ── what a page publishes ─────────────────────────────────────────────────────────────────────────

let detail = null
const listeners = new Set()

/** A page says what it shows that its URL does not: `{ path, sym?, tf?, anchor?, title? }`. Only read while the
 *  member is on `path`, so a stale detail from a page left behind can never name the wrong place. */
export function setPlaceDetail(next) {
  const d = next && typeof next === 'object' && typeof next.path === 'string' ? { ...next } : null
  const same = d && detail && Object.keys({ ...d, ...detail }).every((k) => d[k] === detail[k])
  if (same || (!d && !detail)) return
  detail = d
  for (const fn of [...listeners]) { try { fn() } catch { /* a listener's own fault */ } }
}
export const getPlaceDetail = () => detail
export function subscribePlaceDetail(fn) { listeners.add(fn); return () => { listeners.delete(fn) } }
export function usePlaceDetail() { return useSyncExternalStore(subscribePlaceDetail, getPlaceDetail, getPlaceDetail) }

// ── the place ─────────────────────────────────────────────────────────────────────────────────────

/** "1D", "1W", "5m", "1h", "4h" for a chart timeframe code. Pure. */
export function tfLabel(tf) {
  const t = String(tf ?? '').trim()
  if (!t) return ''
  if (/^\d+$/.test(t)) {
    const n = Number(t)
    return n >= 60 && n % 60 === 0 ? `${n / 60}h` : `${n}m`
  }
  if (/^[DWM]$/.test(t)) return `1${t}`
  return t
}

function cleanTitle(t) {
  return String(t || '').replace(BRAND_SUFFIX, '').replace(/\s+/g, ' ').trim().slice(0, 80)
}

/**
 * The page's own name out of a document title, or '' when the title does not name a page. The app names a page
 * "<page> — UCT Intelligence" (surfaces/pageTitle.js, and the pages that title themselves). A title that does not END
 * with the product name was never set by a page: it is index.html's own (before launch "UCT Intelligence: Coming
 * soon", which Today then offered on the member's other devices, QA pass 4), and it is not a place's name. Pure.
 */
export function ownPageTitle(docTitle) {
  const t = String(docTitle || '')
  return BRAND_SUFFIX.test(t) ? cleanTitle(t) : ''
}

/** What a place is called when no title names it: "/portfolio-heat" -> "Portfolio heat". Never a raw path. Pure. */
export function pathLabel(url) {
  const seg = String(url || '').split(/[?#]/)[0].split('/').filter(Boolean).pop() || ''
  let s = seg
  try { s = decodeURIComponent(seg) } catch { /* a stray % sign: the segment as written */ }
  s = s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return s ? s[0].toUpperCase() + s.slice(1) : ''
}

/**
 * The words Today shows for a STORED place. Its title, unless that is the site's own name and not a page's (a place
 * recorded before its page had a title), then the page's name: `nameForPath(pathname)` when the caller has one
 * (surfaces/pageTitle `titleForPath`), else the path's own words. Pure.
 */
export function placeTitle(place, nameForPath) {
  const t = String(place?.title || '').replace(/\s+/g, ' ').trim()
  if (t && !/^UCT Intelligence\b/i.test(t) && !t.startsWith('/')) return t
  const pathname = String(place?.url || '').split(/[?#]/)[0]
  let named = ''
  try { named = nameForPath ? cleanTitle(nameForPath(pathname) || '') : '' } catch { named = '' }
  return named || pathLabel(pathname) || t
}

const sentence = (s) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
  return t ? t[0].toUpperCase() + t.slice(1) : ''
}

/**
 * The place to record for a location: `{ url, title }`, or null for no page. `loc` = { pathname, search, hash };
 * `d` = the published detail; `docTitle` = document.title. Pure. The server rebuilds and checks the URL again.
 */
export function placeFor(loc, d, docTitle = '') {
  const pathname = String(loc?.pathname || '')
  if (!pathname || pathname === '/') return null
  const mine = d && d.path === pathname ? d : null
  if (pathname === CHARTS_PATH) {
    const sym = String(mine?.sym || '').trim().toUpperCase()
    if (sym) {
      const tf = mine?.tf ? String(mine.tf) : ''
      return { url: chartsLinkPath({ symbol: sym, tf: tf || undefined }), title: `${sym}${tf ? ` ${tfLabel(tf)}` : ''} chart` }
    }
  }
  const anchor = mine?.anchor ? String(mine.anchor) : String(loc?.hash || '').replace(/^#/, '')
  // only a title a PAGE set (ownPageTitle): never index.html's own, whatever it says this month
  const base = mine?.title || ownPageTitle(docTitle)
  let title = base
  if (pathname === WIRE_PATH && mine?.anchorLabel) title = wireSectionTitle(mine.anchorLabel, base || 'Morning Wire')
  return { url: `${pathname}${loc?.search || ''}${anchor ? `#${anchor}` : ''}`, title: title || pathLabel(pathname) || pathname }
}

/**
 * The place ON SCREEN now: `placeFor`, with the Morning Wire's section read from the page (the section a reader has
 * scrolled to is the place, and it is in no URL). One reading for the recorder and for "Send to my phone".
 */
export function placeOnScreen(loc, d, docTitle = typeof document !== 'undefined' ? document.title : '') {
  let detail = d
  if (loc?.pathname === WIRE_PATH) {
    const s = wireSectionOnScreen()
    if (s) detail = { path: WIRE_PATH, anchor: s.anchor, anchorLabel: s.label }
  }
  return placeFor(loc, detail, docTitle)
}

/** The Wire section on screen: the last segment heading above 35% of the viewport, as `{ anchor, label }`. */
export function wireSectionOnScreen(doc = typeof document !== 'undefined' ? document : null, viewH) {
  if (!doc) return null
  const h = viewH || (typeof window !== 'undefined' ? window.innerHeight : 0) || 800
  let best = null
  for (const el of doc.querySelectorAll(`[id^="${WIRE_SECTION_PREFIX}"]`)) {
    let top = 0
    try { top = el.getBoundingClientRect().top } catch { continue }
    if (top <= h * 0.35) best = el
    else break
  }
  if (!best) return null
  return { anchor: best.id.slice(WIRE_SECTION_PREFIX.length), label: wireSectionLabel(best) }
}

/** A Wire segment title's own words ("TOP PICKS"), without the controls injected into it. */
export function wireSectionLabel(el) {
  const label = Array.from(el?.childNodes || []).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim()
    || el?.textContent || ''
  return label.replace(/[^\p{L}\p{N}&' -]+/gu, ' ').trim()
}

/** "TOP PICKS" -> "Morning Wire, Top picks": a Wire section's title as a place. Pure. */
export const wireSectionTitle = (label, base = 'Morning Wire') => (label ? `${base}, ${sentence(label)}` : base)

/** Should this place go to the server now? (a new place, or the same one after RESEND_SAME_MS). Pure. */
export function shouldSend(place, last, now) {
  if (!place) return false
  if (!last || last.url !== place.url) return true
  return now - last.at >= RESEND_SAME_MS
}

/** The places the Today card shows: newer than what this device dismissed. Pure. */
export function placesToOffer(places, dismissedAt) {
  const list = Array.isArray(places) ? places : []
  const cut = Number(dismissedAt) || 0
  return list.filter((p) => p && typeof p.url === 'string' && Number(p.at) > cut).slice(0, 3)
}
