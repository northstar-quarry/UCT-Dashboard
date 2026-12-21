// The first-load half of the phone app's home-screen quick actions (lib/quickActions.js holds the rest, off first
// load in components/NativeRouteListener.jsx's chunk). Kept tiny: AlertBell and AuthGuard are on every first open,
// inside the Notebook's byte budget (docs/notebook/perf-budgets.json).

/** Window event AlertBell listens for: open the alert list (the "Alerts" quick action). */
export const QUICK_ACTION_OPEN_ALERTS = 'uct:quick-action-alerts'

/** For a signed-out member opening a quick action: the login page that brings them back to it. Null otherwise.
 *  One regex (any `qa=`; the target page ignores an unknown name). */
export function quickActionLoginPath(location) {
  if (!location || !/[?&]qa=/.test(location.search || '')) return null
  return `/login?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`
}
