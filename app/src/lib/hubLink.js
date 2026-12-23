// The ticker hub's URL (`?hub=SYM` over any page, X7 2026-12-20): its spelling and the pure helpers around it, in a module
// with no React so the top bar's bell can use it without pulling the hub door (lazy in Layout.jsx) into first paint.
// The door that applies it: components/mobile/TickerHubUrlDoor.jsx. The server's copy: api/services/view_urls.py
// (HUB_PARAM, HUB_HOME, hub_url), railed equal by tests/test_alert_opens_hub.py.

import { MQ } from '../styles/breakpoints'

export const HUB_PARAM = 'hub'
/** Where a hub link names when it has no page of its own (a push, an email): Today. Server: view_urls.HUB_HOME. */
export const HUB_HOME = '/today'
const TICKER_RE = /^[A-Z0-9^][A-Z0-9.\-^/=]{0,14}$/

/** The ticker a query string asks the hub for, or null. Pure. */
export function readHubParam(search) {
  const s = (new URLSearchParams(String(search || '')).get(HUB_PARAM) || '').trim().toUpperCase()
  return TICKER_RE.test(s) ? s : null
}

/** The same query string without the instruction. Pure. */
export function stripHubParam(search) {
  const p = new URLSearchParams(String(search || ''))
  p.delete(HUB_PARAM)
  const q = p.toString()
  return q ? `?${q}` : ''
}

/**
 * Lane Y4 (2026-12-20): a catalyst, news or filing alert's link is `/today?hub=SYM` (api/services/view_urls.py
 * `hub_url`): a push has no "current page". Inside the app (the bell, Today, a browser notification) the member IS on
 * a page, so the hub opens over THAT page instead of moving them to Today. Any other link is returned unchanged.
 * `here` = { pathname, search, hash } (a router location).
 *
 * Lane P (top-tier audit ROUND-2 §4): on a touch screen an alert's plain `/research/SYM` (calendar, awareness, AI
 * briefing, screen and rating-change alerts) opens the ticker hub too, the phone's stock page, so which stock page a
 * member gets no longer depends on which alert fired. `touch` defaults to the touch tier (`isTouchTier`); a desktop
 * window keeps the research page. Pure given `touch`.
 */
export function hubLinkHere(path, here, { touch = isTouchTier() } = {}) {
  if (touch) path = researchToHub(path)
  if (typeof path !== 'string' || !here || typeof here.pathname !== 'string') return path
  let u
  try { u = new URL(path, 'https://uct.invalid') } catch { return path }
  if (u.origin !== 'https://uct.invalid' || u.pathname !== HUB_HOME) return path
  const sym = readHubParam(u.search)
  if (!sym || [...u.searchParams.keys()].some((k) => k !== HUB_PARAM)) return path
  const p = new URLSearchParams(String(here.search || ''))
  p.set(HUB_PARAM, sym)
  return `${here.pathname}?${p.toString()}${here.hash || ''}`
}

// Lane SH: the price alert a phone shortcut asked for (lib/hubAlert.js), held from the hub door to the hub's mount.
let pendingAlert = null
/** TickerHubUrlDoor: { sym, side, price } for the hub it is about to open. */
export const setHubAlert = (a) => { pendingAlert = a }
/** TickerHubSheet: that request, once, if it is for `sym`. */
export function takeHubAlert(sym) {
  const a = pendingAlert
  if (!a || a.sym !== sym) return null
  pendingAlert = null
  return a
}

const RESEARCH_PATH_RE = /^\/research\/([^/?#]+)\/?$/

/** True on the touch tier (styles/breakpoints.js MQ.tabletDown: phone and tablet, the phone apps always). */
export function isTouchTier(win = typeof window === 'undefined' ? undefined : window) {
  try { return !!(win && typeof win.matchMedia === 'function' && win.matchMedia(MQ.tabletDown).matches) } catch { return false }
}

/** `/research/SYM` exactly (no section, no query, no compare) as the hub link `/today?hub=SYM`; anything else as it
 *  is. Every in-app "Research" button opens a deeper path or navigates directly, so only an alert's link changes. Pure. */
export function researchToHub(path) {
  if (typeof path !== 'string') return path
  const m = RESEARCH_PATH_RE.exec(path)
  if (!m) return path
  let sym
  try { sym = decodeURIComponent(m[1]).trim().toUpperCase() } catch { return path }
  return TICKER_RE.test(sym) ? `${HUB_HOME}?${new URLSearchParams({ [HUB_PARAM]: sym }).toString()}` : path
}
