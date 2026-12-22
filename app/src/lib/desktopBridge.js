// The website's one door to the desktop shell. In a normal browser window.uctDesktop does not
// exist and everything here answers "no" or does nothing, and a shell that is older, newer or
// half-built degrades the same way: no caller has to guard, and none of these throw.
//
// The surface is the shell's contract/bridge.json, vendored at tests/fixtures/desktop_bridge.json;
// tests/test_desktop_contract.py fails if this file uses anything that contract does not carry.

const FEATURE_METHODS = {
  'window-state': ['onWindowState'],
  'desk-visibility': ['onDeskVisibility'],
  'before-quit': ['onBeforeQuit', 'ackBeforeQuit'],
  'site-events': ['reportEvent'],
  'app-update': ['getAppUpdate', 'onAppUpdate', 'restartToUpdate'],
  'disk-space': ['getDiskSpace'],
  // 0.1.22: the taskbar's unread-alert badge, alert notifications through the shell, and in-app routing of a path the
  // app was asked to open (a clicked notification, a Jump List task). Older shells lack them: every call degrades.
  'badge': ['setBadge'],
  'alert-notify': ['showNotification'],
  'quick-actions': ['onOpenPath'],
}

const noop = () => {}

function getBridge() {
  try {
    const b = typeof window !== 'undefined' ? window.uctDesktop : null
    return b && typeof b === 'object' ? b : null
  } catch {
    return null
  }
}

/** True inside the desktop app's main window, whatever features this shell has. */
export function isDesktopApp() {
  const b = getBridge()
  return !!b && Number.isFinite(b.bridgeVersion) && Array.isArray(b.capabilities)
}

/** { bridgeVersion, capabilities } of the desktop shell, or null outside it (read by lib/nativeBridge.js). */
export function getDesktopBridgeInfo() {
  if (!isDesktopApp()) return null
  const b = getBridge()
  return { bridgeVersion: b.bridgeVersion, capabilities: [...b.capabilities] }
}

/** True only when the shell lists the capability and has every method behind it. */
export function hasDesktopFeature(name) {
  const b = getBridge()
  const methods = Object.hasOwn(FEATURE_METHODS, name) ? FEATURE_METHODS[name] : null
  if (!b || !methods || !isDesktopApp() || !b.capabilities.includes(name)) return false
  return methods.every((m) => typeof b[m] === 'function')
}

function subscribe(feature, call) {
  if (!hasDesktopFeature(feature)) return noop
  let off
  try {
    off = call(getBridge())
  } catch {
    return noop
  }
  if (typeof off !== 'function') return noop
  return () => {
    try { off() } catch { /* the shell is going away */ }
  }
}

export function onWindowState(cb) { return subscribe('window-state', (b) => b.onWindowState(cb)) }
/** 'visible' | 'hidden' for the WHOLE desk: hidden only when every app window is hidden or minimized. */
export function onDeskVisibility(cb) { return subscribe('desk-visibility', (b) => b.onDeskVisibility(cb)) }

export function onBeforeQuit(cb) { return subscribe('before-quit', (b) => b.onBeforeQuit(cb)) }

export function ackBeforeQuit() {
  if (!hasDesktopFeature('before-quit')) return
  try { getBridge().ackBeforeQuit() } catch { /* the shell closes on its own timer */ }
}

/**
 * Tell the shell about an event only the website can see, for its enum-only telemetry (plan 5.1):
 * 'signed_in' (the shell sends first_signin once per install) or 'desk_restored' (a saved desk came
 * back at launch). The shell drops any other name. A no-op outside the app or on an older shell.
 */
export function reportDesktopEvent(name) {
  if (!hasDesktopFeature('site-events')) return
  try { getBridge().reportEvent(name) } catch { /* telemetry never breaks the page */ }
}

const asUpdate = (u) => (u && typeof u.version === 'string' && /^\d+\.\d+\.\d+$/.test(u.version) ? { version: u.version } : null)

/** The desktop app update downloaded and waiting to install ({ version }), or null. */
export async function getAppUpdate() {
  if (!hasDesktopFeature('app-update')) return null
  try {
    return asUpdate(await getBridge().getAppUpdate())
  } catch {
    return null
  }
}

/** Called with { version } when an app update is ready, and null when it is withdrawn. */
export function onAppUpdate(cb) { return subscribe('app-update', (b) => b.onAppUpdate((u) => cb(asUpdate(u)))) }

/** "Restart to update": the shell runs its normal quit (unsaved-text prompt included), installs, reopens. */
export function restartToUpdate() {
  if (!hasDesktopFeature('app-update')) return
  try { getBridge().restartToUpdate() } catch { /* the shell installs on the next quit anyway */ }
}

const asDisk = (d) => {
  const free = d?.free, total = d?.total
  return typeof free === 'number' && typeof total === 'number' && Number.isFinite(free) && Number.isFinite(total) &&
    free >= 0 && total > 0 && free <= total ? { free, total, ...(Number.isFinite(d.at) ? { at: d.at } : {}) } : null
}

/**
 * The PC's free disk where the app keeps the site's storage ({ free, total } bytes, measured by the shell at most once a
 * minute, and `at`: when the shell measured it, ms; a cached answer repeats its `at`), or null: outside the app, on a shell without 'disk-space', or on any failure. Null means UNKNOWN, never
 * "full": the device store then keeps no free-disk floor (deviceStore/engine.js M5b), exactly as in a browser.
 */
export async function getDesktopDiskSpace() {
  if (!hasDesktopFeature('disk-space')) return null
  try {
    return asDisk(await getBridge().getDiskSpace())
  } catch {
    return null
  }
}

/** { appVersion, platform }, or null outside the app or if the shell cannot answer. */
export async function getDesktopInfo() {
  const b = getBridge()
  if (!b || typeof b.getInfo !== 'function') return null
  try {
    return (await b.getInfo()) ?? null
  } catch {
    return null
  }
}

// --- 0.1.22: badge, alert notifications, opened paths -------------------------------------------------------------

/** The unread alert count on the taskbar button (0 clears it). A no-op outside a shell with `badge`. */
export function setDesktopBadge(count) {
  if (!hasDesktopFeature('badge')) return
  const n = Math.min(9999, Math.max(0, Math.floor(Number(count)) || 0))
  try { getBridge().setBadge(n) } catch { /* the badge is decoration */ }
}

// Only a same-origin app path crosses: '/x...', never '//host', a backslash, or a control character.
// eslint-disable-next-line no-control-regex -- refusing control characters IS the point
const asPath = (p) => (typeof p === 'string' && p.length <= 512 && /^\/(?!\/)/.test(p) && !/[\\\u0000-\u001f]/.test(p) ? p : null)

// An alert's notification buttons (the server's api/services/app_alert_actions.py `describe`, served on each bell row as
// `actions`): only its four known keys, each checked as the server's `clean` checks them, or nothing.
const ACTION_CATEGORIES = ['UCT_ALERT', 'UCT_ALERT_SNOOZE']
const CHART_PATH = /^\/charts(\?[\x21-\x7e]{0,280})?$/
const ALERT_ID = /^[A-Za-z0-9_:.-]{1,128}$/
const SNOOZE_TARGET = /^[a-z_]{1,24}:[A-Za-z0-9_-]{1,64}$/
export function asAlertActions(a) {
  if (!a || typeof a !== 'object' || !ACTION_CATEGORIES.includes(a.category)) return null
  if (typeof a.chart !== 'string' || !CHART_PATH.test(a.chart)) return null
  const snooze = typeof a.snooze === 'string' && SNOOZE_TARGET.test(a.snooze) ? a.snooze : null
  return {
    category: snooze ? a.category : 'UCT_ALERT',
    chart: a.chart,
    alert: typeof a.alert === 'string' && ALERT_ID.test(a.alert) ? a.alert : null,
    snooze,
  }
}

/**
 * An alert notification shown by the desktop shell: { title, body, path, tag, actions }. A click brings the app forward
 * (from the tray too) and routes this page to `path`. The shell shows each `tag` once, whichever tab asks first, so
 * every tab may ask. `actions` (the bell row's): a shell with `notification-actions` (0.1.23+) draws the phone apps'
 * buttons (View chart / Snooze 1 hour / Dismiss) and runs them itself; an older shell drops the key, so it is always
 * sent. Resolves true when it was shown now, false when the shell had already shown that tag, and null when the shell
 * cannot (outside the app, an older shell, any failure): the caller then uses the Notification API itself.
 */
export async function showDesktopNotification({ title, body, path, tag, actions } = {}) {
  if (!hasDesktopFeature('alert-notify')) return null
  try {
    const buttons = asAlertActions(actions)
    const shown = await getBridge().showNotification({
      title: String(title ?? '').slice(0, 200),
      body: String(body ?? '').slice(0, 500),
      path: asPath(path),
      tag: typeof tag === 'string' && tag ? tag.slice(0, 80) : null,
      ...(buttons ? { actions: buttons } : {}),
    })
    return typeof shown === 'boolean' ? shown : null
  } catch {
    return null
  }
}

/** Called with { path } when the shell asks this page to open a path (a notification click, a Jump List task). */
export function onDesktopOpenPath(cb) {
  return subscribe('quick-actions', (b) => b.onOpenPath((e) => {
    const path = asPath(e && typeof e === 'object' ? e.path : e)
    if (path) cb({ path })
  }))
}
