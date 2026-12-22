// The ticker hub's URL (`?hub=SYM` over any page, X7 2026-12-20): its spelling and the pure helpers around it, in a module
// with no React so the top bar's bell can use it without pulling the hub door (lazy in Layout.jsx) into first paint.
// The door that applies it: components/mobile/TickerHubUrlDoor.jsx. The server's copy: api/services/view_urls.py
// (HUB_PARAM, HUB_HOME, hub_url), railed equal by tests/test_alert_opens_hub.py.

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
 * `here` = { pathname, search, hash } (a router location). Pure.
 */
export function hubLinkHere(path, here) {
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
