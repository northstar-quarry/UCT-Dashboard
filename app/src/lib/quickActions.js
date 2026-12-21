// Home-screen quick actions of the phone apps (owner decision D4, 2026-12-20; uct-ios UCTQuickActions.swift/.java).
//
// Long-press the app icon: Search · Alerts (static), then the member's last 2 viewed symbols, else Today · Charts.
// Each opens a same-origin path that carries a ONE-SHOT `qa=` instruction (applied by components/NativeRouteListener.jsx):
//
//   /today?qa=search          the search palette over Today          (Layout's palette gate)
//   /today?qa=alerts          the alert list open                    (AlertBell, QUICK_ACTION_OPEN_ALERTS)
//   /today?qa=today           Today                                  (nothing to do)
//   /charts?qa=charts         Charts                                 (nothing to do)
//   /charts?sym=NVDA&qa=symbol  that symbol's chart (the chart deep link, lib/chartDeepLink.js)
//
// The shell owns the paths (its rails hold iOS and Android equal); this file only reads them. NativeRouteListener applies the
// instruction once and strips the parameter, so a reload or Back is not a second instruction. A signed-out member is
// sent to /login?next=<the whole path> by AuthGuard (quickActionLoginPath) and lands on the target after signing in.
//
// The other direction: the page tells the shell which symbols were viewed (setQuickActionSymbols in nativeBridge.js),
// called by the phone chart when the member picks a symbol, and with [] at sign-out.

export const QA_PARAM = 'qa'
export const QUICK_ACTIONS = Object.freeze(['search', 'alerts', 'today', 'charts', 'symbol'])
// The two pieces first load needs (AlertBell, AuthGuard) live in quickActionsEntry.js, so this module stays in the
// listener's lazy chunk: a module any first-load file imports is bundled into first load whole.
import { QUICK_ACTION_OPEN_ALERTS } from './quickActionsEntry'
export { QUICK_ACTION_OPEN_ALERTS, quickActionLoginPath } from './quickActionsEntry'

/** The quick action named in a query string, or null. Unknown names are ignored (an older or newer shell). */
export function readQuickAction(search) {
  try {
    const v = new URLSearchParams(String(search || '')).get(QA_PARAM)
    return QUICK_ACTIONS.includes(v) ? v : null
  } catch {
    return null
  }
}

/** The query string without `qa` ('' or '?a=1'). */
export function stripQuickAction(search) {
  const p = new URLSearchParams(String(search || ''))
  p.delete(QA_PARAM)
  const q = p.toString()
  return q ? `?${q}` : ''
}

/** Apply a quick action on this address once (components/NativeRouteListener.jsx): strip `qa` (history.state kept),
 *  then open the palette (search) or the alert list (alerts). Returns the action applied, or null. */
export function applyQuickAction({ pathname, search, hash = '' } = {}, { openPalette } = {}) {
  const qa = readQuickAction(search)
  if (!qa) return null
  try {
    window.history.replaceState(window.history.state, '', `${pathname}${stripQuickAction(search)}${hash}`)
  } catch { /* history unavailable: the parameter lingers, harmless */ }
  if (qa === 'search') openPalette?.()
  else if (qa === 'alerts') window.dispatchEvent(new Event(QUICK_ACTION_OPEN_ALERTS))
  return qa
}

/** A path the phone app was opened with while running (components/NativeRouteListener.jsx): route in the app, skip the
 *  page it is already on, and load server paths (/api/...) as a document. Anything not same-origin is ignored. */
export function routeInPlace(path, { navigate, location = window.location }) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return
  if (path.startsWith('/api/')) { location.assign(path); return }
  const here = `${location.pathname}${location.search}${location.hash}`
  if (path !== here) navigate(path)
}
