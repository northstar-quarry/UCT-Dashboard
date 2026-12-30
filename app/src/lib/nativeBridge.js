// The website's ONE door to every native shell: the desktop app (its own global, read only by
// desktopBridge.js) and the phone apps (window.uctNative, injected by the iOS / Android shell).
// In a normal browser neither global exists and everything here answers "no" or does nothing; a
// shell that is older, newer or half-built degrades the same way. Nothing here throws.
//
// Contracts: tests/fixtures/{desktop,ios,android}_bridge.json, vendored from each shell's
// contract/bridge.json (iOS: the uct-ios repo). Phone methods are DOTTED paths there
// ('push.onToken' is uctNative.push.onToken). tests/test_native_contract.py fails if this file, or
// any caller, uses a capability or method no platform's contract carries, and if a capability has
// no docs/native_capabilities.json row saying what a browser member gets instead.
//
// ⛔ isDesktopApp() stays DESKTOP-ONLY. It picks the persistent device store, the double-buffered
// frame loop, light packs and the Faster-charts card: phones must never get those by accident.
// Branch on a CAPABILITY (hasNativeCapability with a capability name), never on a platform string.
import { getDesktopBridgeInfo, getDesktopInfo, hasDesktopFeature, isDesktopApp, onDesktopOpenPath, reportDesktopEvent, setDesktopBadge, setDesktopRecentSymbols } from './desktopBridge'

export const MOBILE_PLATFORMS = Object.freeze(['ios', 'android'])

// capability -> the methods a phone shell must have for it to count. The same table as the shell's
// contract `features` (the contract test holds the two equal).
const NATIVE_FEATURE_METHODS = {
  'native-push': ['push.getPermission', 'push.requestPermission', 'push.register', 'push.onToken',
    'push.onRegistrationError', 'push.onTap', 'push.onForeground', 'push.clearDelivered', 'push.getToken'],
  'biometric': ['biometric.isAvailable', 'biometric.getLock', 'biometric.setLock'],
  'haptics': ['haptics.impact', 'haptics.notify', 'haptics.select'],
  'share': ['share'],
  'saveFile': ['saveFile'],
  'openExternal': ['openExternal'],
  'status-bar': ['statusBar.setStyle'],
  'app-update': ['openAppStore'],
  'billing-mode': [],
  'site-events': ['reportEvent'],
  'badge': ['badge.set', 'badge.clear'],
  'session-keeper': ['session.enroll', 'session.recover', 'session.signOut', 'session.status'],
  'quick-actions': ['quickActions.setRecent'],
  'widgets': ['widgets.reload'],
  'share-target': [],
  // bridge v6 (uct-ios lane N): an alert notification has View chart / Dismiss / Snooze 1 hour buttons, drawn and
  // handled natively. No methods: the page only needs to know the app has them (hasNativeCapability).
  'notification-actions': [],
  // bridge v7 (uct-ios lane L): "Watch a ticker" on the phone's Lock Screen. iPhone: a Live Activity (Lock Screen +
  // Dynamic Island, iOS 16.2+); Android: one silent ongoing notification. The page starts it, feeds it the prices it
  // already shows and ends it (lib/lockScreenWatch.js); the shell owns the surface.
  'live-activity': ['liveActivity.isAvailable', 'liveActivity.start', 'liveActivity.update', 'liveActivity.end',
    'liveActivity.getState', 'liveActivity.onChange'],
  // bridge v8 (uct-ios lane A1, "native feel"): the store's own rating sheet (iOS App Store, Google Play), asked for
  // only at a positive moment the page picks (lib/reviewPrompt.js); the shell keeps its own cap on top.
  'store-review': ['review.request'],
  // bridge v8: the phone's text size (iOS Dynamic Type, Android font scale) as { scale, category }; the page scales
  // its type tokens from it, clamped (lib/systemTextSize.js).
  'text-size': ['textSize.get', 'textSize.onChange'],
  // bridge v9 (uct-ios lane S): the member tapped the iOS status bar ("scroll to the top"). iOS only (Android has no
  // such gesture); the page scrolls its top-most scroller, because the document itself never scrolls.
  'status-bar-tap': ['statusBar.onTap'],
  // bridge v10 (uct-ios lane R2): the iPad's hold-Command shortcut list. The page names its keys, the app lists them
  // and hands a press back as { id }. iOS only; the page answers the same keys itself everywhere.
  'key-commands': ['keyCommands.set', 'keyCommands.onCommand'],
  // bridge v11 (uct-ios lane R3): the chart's full screen turns the phone sideways and holds it (iPhone: never on iPad;
  // Android: system bars hidden); the shell also lets go on background and on every new document.
  'orientation': ['orientation.lockLandscape', 'orientation.unlock'],
  // bridge v11: the member's last-seen pages (display-only, lib/offlineSnapshot.js) for an offline cold start; the shell
  // draws them read-only, marked as old, until the live site loads.
  'offline-snapshot': ['offline.save', 'offline.clear'],
  // bridge v12 (uct-ios lane WG): which of the member's lists the Home Screen watchlist widget shows when the widget has
  // no list of its own ("Show on my widget", components/mobile/WidgetListChoice.jsx). No credential crosses here.
  'widget-config': ['widgets.getConfig', 'widgets.setDefaultList'],
  // bridge v13 (uct-ios lane SH): the member's stocks in the phone's own search (iOS Spotlight + Siri's ticker
  // suggestions; Android launcher shortcuts for the last 4). Fed by components/mobile/SystemSearchIndexer.jsx (lazy).
  'system-search': ['systemSearch.viewed', 'systemSearch.setWatchlist', 'systemSearch.clear'],
}

const noop = () => {}

function getMobileBridge() {
  try {
    const n = typeof window !== 'undefined' ? window.uctNative : null
    if (!n || typeof n !== 'object') return null
    if (!MOBILE_PLATFORMS.includes(n.platform)) return null
    if (!Number.isFinite(n.bridgeVersion) || !Array.isArray(n.capabilities)) return null
    return n
  } catch {
    return null
  }
}

// 'push.onToken' -> the function at uctNative.push.onToken bound to its namespace, or null
function method(n, path) {
  try {
    const parts = path.split('.')
    let owner = n
    for (const k of parts.slice(0, -1)) owner = owner == null ? undefined : owner[k]
    const fn = owner == null ? undefined : owner[parts[parts.length - 1]]
    return typeof fn === 'function' ? fn.bind(owner) : null
  } catch {
    return null
  }
}

/** 'desktop' | 'ios' | 'android' inside an app shell, null in a browser. */
export function nativePlatform() {
  if (isDesktopApp()) return 'desktop'
  const n = getMobileBridge()
  return n ? n.platform : null
}

/** True inside ANY app shell (desktop, iOS, Android). Not a speed signal: see the header. */
export function isNativeApp() {
  return nativePlatform() !== null
}

/** True inside the iOS or Android app (never the desktop app). */
export function isMobileApp() {
  return getMobileBridge() !== null && !isDesktopApp()
}

/** False inside the iOS / Android app: features not built yet are not drawn there ("Coming soon" cards, teaser rows;
 *  App Store 2.1 / Play minimum functionality). True in a browser and the desktop app. Defined here, in the module
 *  every first-open chunk already imports, so it costs no chunk of its own; surfaces import it via lib/unfinished.js. */
export function showUnfinished() {
  return !isMobileApp()
}

/** False inside the iOS / Android app: posts from X (Twitter) are not shown there and nothing asks the server for them
 *  (App Store 5.2.2: they reach us through an independent service, not X's own API). True in a browser and the desktop
 *  app, where nothing changes.
 *  ⛔ A plain rule in code, on purpose. Never make it a server setting, a feature flag or any other switch: an app must
 *  not turn on after review what was hidden from review (App Store 2.3.1), and a website deploy reaches the app with no
 *  review. Showing posts in the app takes a new app version that goes through review. Surfaces import it from
 *  lib/xPosts.js (the why in full, and the census that holds every surface to it); it lives here for the same byte
 *  reason as showUnfinished. */
export function showXPosts() {
  return !isMobileApp()
}

/** { platform, bridgeVersion, capabilities } of the shell this page runs in, or null in a browser. */
export function nativeBridgeInfo() {
  const platform = nativePlatform()
  if (!platform) return null
  try {
    const b = platform === 'desktop' ? getDesktopBridgeInfo() : getMobileBridge()
    return b ? { platform, bridgeVersion: b.bridgeVersion, capabilities: [...b.capabilities] } : null
  } catch {
    return null
  }
}

/** The phone shell's own billing word ('none', ...), or null. It can only RESTRICT (lib/billingMode.js). */
export function shellBillingMode() {
  const n = isDesktopApp() ? null : getMobileBridge()
  try { return n && typeof n.billingMode === 'string' ? n.billingMode : null } catch { return null }
}

/** True only when this shell lists the capability and has every method behind it. */
export function hasNativeCapability(name) {
  if (isDesktopApp()) return hasDesktopFeature(name)
  const n = getMobileBridge()
  const methods = Object.hasOwn(NATIVE_FEATURE_METHODS, name) ? NATIVE_FEATURE_METHODS[name] : null
  if (!n || !methods || !n.capabilities.includes(name)) return false
  return methods.every((m) => method(n, m) !== null)
}

// --- phone-shell calls: each a no-op (or the fallback) outside a shell that declares the capability ---

async function ask(feature, path, args = [], fallback = null) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return fallback
  try {
    const out = await method(getMobileBridge(), path)(...args)
    return out ?? fallback
  } catch {
    return fallback
  }
}

async function done(feature, path, args = []) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return false
  try {
    await method(getMobileBridge(), path)(...args)
    return true
  } catch {
    return false
  }
}

function fire(feature, path, args = []) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return
  try {
    const out = method(getMobileBridge(), path)(...args)
    if (out && typeof out.catch === 'function') out.catch(noop)
  } catch { /* the shell is going away */ }
}

function listen(feature, path, cb) {
  if (isDesktopApp() || !hasNativeCapability(feature)) return noop
  let off
  try { off = method(getMobileBridge(), path)(cb) } catch { return noop }
  if (typeof off !== 'function') return noop
  return () => { try { off() } catch { /* gone */ } }
}

/**
 * Telemetry for an event only the website sees ('signed_in', ...). Desktop: the desktop shell's
 * reportEvent. Phones (iOS bridge v2+, capability `site-events`): uctNative.reportEvent; the shell
 * keeps its own allowlist ('signed_in' -> first_signin once per install) and posts /api/app/event
 * itself. A no-op in a browser and on an older phone shell.
 */
export function reportAppEvent(name) {
  if (isDesktopApp()) reportDesktopEvent(name)
  else fire('site-events', 'reportEvent', [String(name)])
}

/** The phone app came back to the foreground (the shell's core `onResume`, every bridge version). Returns an
 *  unsubscribe; a no-op in a browser and in the desktop app (which has window focus). Lane X2's freshness probe. */
export function onAppResume(cb) {
  const fn = method(getMobileBridge(), 'onResume')
  let off
  try { off = fn ? fn(cb) : null } catch { off = null }
  return typeof off === 'function' ? () => { try { off() } catch { /* gone */ } } : noop
}

/** { platform, appVersion, bridgeVersion } of the shell, or null in a browser / on any failure. */
export async function getNativeInfo() {
  if (isDesktopApp()) {
    const d = await getDesktopInfo()
    return d ? { platform: 'desktop', appVersion: d.appVersion ?? null, bridgeVersion: getDesktopBridgeInfo()?.bridgeVersion ?? null } : null
  }
  const n = getMobileBridge()
  if (!n) return null
  let appVersion = typeof n.shellVersion === 'string' ? n.shellVersion : null
  const info = method(n, 'getAppInfo')
  if (info) {
    try { appVersion = (await info())?.version || appVersion } catch { /* keep the property */ }
  }
  return { platform: n.platform, appVersion, bridgeVersion: n.bridgeVersion }
}

// push (the push PRs use these)
export const getPushPermission = () => ask('native-push', 'push.getPermission')
export const requestPushPermission = () => ask('native-push', 'push.requestPermission')
export const registerPush = () => done('native-push', 'push.register')
/** Called with { value: token }; returns an unsubscribe (a no-op outside the app). */
export const onPushToken = (cb) => listen('native-push', 'push.onToken', cb)
/** Called with { actionId, path, data } when a notification is tapped. */
export const onPushTap = (cb) => listen('native-push', 'push.onTap', cb)
/**
 * The device's push registration, or null: { value, platform, environment, bundleId, appVersion }
 * (bridge v3). `value` is '' until Apple answered. POST it to /api/app/push/register as is.
 */
export const getPushToken = () => ask('native-push', 'push.getToken')

// "Stay signed in" (bridge v3, capability `session-keeper`; server: /api/app/device-login, iOS PR-10).
// The secret lives in the Keychain and never reaches this page; these only ask the shell to act.
/** Before the page's own logout, while the cookie is still valid: the shell revokes and wipes. */
export const sessionSignOut = () => done('session-keeper', 'session.signOut')
/** After a 401 inside the app: the shell re-signs in (Face ID first when the lock is on) and reloads. */
export const sessionRecover = () => done('session-keeper', 'session.recover')
/** { enrolled, available }, or null outside the app. */
export const getSessionStatus = () => ask('session-keeper', 'session.status')

// Face ID lock (the member's "Require Face ID to open UCT" switch)
export const getBiometricAvailability = () => ask('biometric', 'biometric.isAvailable')
export const getBiometricLock = () => ask('biometric', 'biometric.getLock')
export const setBiometricLock = (on) => ask('biometric', 'biometric.setLock', [!!on])

const IMPACT = { light: 'LIGHT', medium: 'MEDIUM', heavy: 'HEAVY' }
const NOTIFY = { success: 'SUCCESS', warning: 'WARNING', error: 'ERROR' }
/** 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' | 'selection'. iOS has no navigator.vibrate. */
export function haptic(kind = 'light') {
  if (kind === 'selection') fire('haptics', 'haptics.select')
  else if (NOTIFY[kind]) fire('haptics', 'haptics.notify', [NOTIFY[kind]])
  else fire('haptics', 'haptics.impact', [IMPACT[kind] || 'LIGHT'])
}

/** Native share sheet ({ title, text, url }); false when there is none (the caller keeps its web path). */
export const share = (data) => done('share', 'share', [data])
/** Save a file through the shell ({ name, mime, base64 }); false when there is no native save. */
export const saveFileNative = ({ name, mime, base64 } = {}) => done('saveFile', 'saveFile', [{ name, mime, base64 }])
/** Open an outside page in the in-app browser sheet; false when the caller should use window.open. */
export const openExternal = (url) => done('openExternal', 'openExternal', [String(url)])
/** 'DARK' | 'LIGHT' status bar text. */
export const setStatusBarStyle = (style) => fire('status-bar', 'statusBar.setStyle', [style])
/** The store page for an app update (App Store on iOS, Google Play on Android). */
export const openAppStore = () => fire('app-update', 'openAppStore')

// The app icon's unread badge (capability `badge`: iOS bridge v3, and the desktop app from 0.1.22 as a taskbar overlay;
// Android launchers draw a dot). The count is the bell's unread alerts: APNs sets it with each alert on iOS
// (api/services/app_push.py), and the page keeps it current everywhere.
/** Show `count` (0-9999) on the app icon; 0 clears it. A no-op outside a shell with the capability. */
export const setAppBadge = (count) => {
  const n = Math.min(9999, Math.max(0, Math.floor(count) || 0))
  if (isDesktopApp()) setDesktopBadge(n)
  else fire('badge', 'badge.set', [n])
}
export const clearAppBadge = () => {
  if (isDesktopApp()) setDesktopBadge(0)
  else fire('badge', 'badge.clear')
}

// Home-screen quick actions (bridge v4, capability `quick-actions`): the shell owns the menu (Search, Alerts, Today,
// Charts); the page reports the member's last viewed symbols, newest first. [] removes them (sign-out). The desktop app
// (0.1.25+, capability `recent-symbols`) shows them in its Jump List as "Recent tickers" (lib/desktopRecents.js feeds it).
export const setQuickActionSymbols = (symbols) => {
  const list = Array.isArray(symbols) ? symbols : []
  if (isDesktopApp()) setDesktopRecentSymbols(list)
  else fire('quick-actions', 'quickActions.setRecent', [list])
}
/** Sign-out: the app icon forgets the member (no unread count, no symbols in the long-press menu). */
/** The member changed something a Home Screen widget shows (a watchlist edit): the phone app refreshes its widgets
 *  (bridge v5 `widgets`; the shell coalesces, carries no data). A no-op everywhere else. */
export const reloadNativeWidgets = () => fire('widgets', 'widgets.reload')
/** Bridge v12 `widget-config`: { defaultList: {id, name} | null, placed: n | null } (placed = how many watchlist widgets
 *  the member has put on the Home Screen, null when the OS cannot say). null outside an app that has it. */
export const getWidgetConfig = () => ask('widget-config', 'widgets.getConfig')
/** Show this list ({id, name}, the website's own watchlist id) on every watchlist widget that has no list of its own;
 *  null = follow the server's default (Flagged, else the most recently edited list). true when the app took it. */
export const setWidgetDefaultList = (list) => done('widget-config', 'widgets.setDefaultList',
  [list ? { id: String(list.id), name: String(list.name || '').trim().slice(0, 80) } : null])
export const forgetAppMember = () => { clearAppBadge(); setQuickActionSymbols([]); systemSearch('clear') }

// The phone's own search (bridge v13, capability `system-search`). No-ops in a browser, the desktop app and an older app.
// ONE door, the operation named by the caller, so the eager chunk pays for one function (the Notebook first-open byte
// budget): systemSearch('viewed', 'NVDA' | { symbol, name }) - it joins Spotlight / the launcher's recent shortcuts;
// systemSearch('setWatchlist', [{ symbol, name? }]) - every symbol on the member's lists, [] empties it;
// systemSearch('clear') - sign-out, account deletion: the member's stocks leave the phone's search.
// The path comes from the feature table (checked against both contracts), so the page can call no other member.
export const systemSearch = (op, ...args) =>
  fire('system-search', NATIVE_FEATURE_METHODS['system-search'].find((m) => m.endsWith('.' + op)), args)

// The lock-screen watch (bridge v7, capability `live-activity`; uct-ios docs/live-activity.md). Every call answers
// null (or a no-op) in a browser, the desktop app and a phone app older than v7: callers go through
// lib/lockScreenWatch.js, which draws nothing without the capability.
/** { available, reason }: reason 'os' (too old), 'disabled' (switched off in the phone's settings), 'permission'
 *  (Android 13+: starting a watch asks). */
export const getLiveWatchAvailability = () => ask('live-activity', 'liveActivity.isAvailable')
/** Start a watch ({ symbol, last, changePct, asOf, level?, levelKind? }): { active, id, reason }. Replaces a running one. */
export const startLiveWatch = (quote) => ask('live-activity', 'liveActivity.start', [quote])
/** Feed the running watch ({ last?, changePct?, asOf?, level? }; level null = the alert is gone): { active }. */
export const updateLiveWatch = (patch) => ask('live-activity', 'liveActivity.update', [patch])
/** End the running watch: { ended }. */
export const endLiveWatch = (reason = 'stopped') => ask('live-activity', 'liveActivity.end', [{ reason }])
/** { active, id, symbol, startedAt, endsAt, push }: push = what the server needs to reach this watch, or null. */
export const getLiveWatchState = () => ask('live-activity', 'liveActivity.getState')
/** Called with { type: 'token' | 'ended', id, symbol, reason, push }; returns an unsubscribe. */
export const onLiveWatchChange = (cb) => listen('live-activity', 'liveActivity.onChange', cb)

// "Native feel" (bridge v8, capabilities `store-review` and `text-size`). null / a no-op in a browser, the desktop app
// and a phone app older than v8.
/** Ask the shell for the store's rating sheet: { requested, reason }. Callers go through lib/reviewPrompt.js, which
 *  picks the moment; never call this from a click (Apple: the sheet is never a response to a button). */
export const requestStoreReview = () => ask('store-review', 'review.request')
/** The phone's text size: { scale (1 = the default), category ('' on Android) }. */
export const getSystemTextSize = () => ask('text-size', 'textSize.get')
/** Called with { scale, category } when the member changes the phone's text size; returns an unsubscribe. */
export const onSystemTextSizeChange = (cb) => listen('text-size', 'textSize.onChange', cb)

// Status-bar tap (bridge v9, capability `status-bar-tap`, iOS only). A no-op in a browser, the desktop app, Android
// and an iPhone app older than v9.
/** Called (no argument) each time the member taps the iOS status bar; returns an unsubscribe. The caller scrolls the
 *  top-most scroller (an open sheet, else `.main`) to the top. */
export const onStatusBarTap = (cb) => listen('status-bar-tap', 'statusBar.onTap', cb)

// Hardware-keyboard menu (bridge v10, capability `key-commands`, iOS only). null / a no-op elsewhere.
/** Show these shortcuts in the iPad's hold-Command list: [{ id, title, input, modifiers: ['command', ...] }]. */
export const setNativeKeyCommands = (list) => ask('key-commands', 'keyCommands.set', [list])
/** Called with { id } when one of them is pressed; returns an unsubscribe. */
export const onNativeKeyCommand = (cb) => listen('key-commands', 'keyCommands.onCommand', cb)

/**
 * A link the app was opened with while it was running (phone: a universal link / App Link, or a home-screen quick
 * action; desktop from 0.1.22: a Jump List task, or a clicked alert notification): `cb({ path, ... })`, so the page can route in place instead of the facade's fallback full-page load
 * (the caller validates the path: lib/quickActions.js routeInPlace). `onRoute` is core on every phone shell; the page
 * subscribes from v4 (`quick-actions`), so an older shell keeps its fallback load. Returns an unsubscribe.
 */
export const onNativeRoute = (cb) => (isDesktopApp() ? onDesktopOpenPath(cb) : listen('quick-actions', 'onRoute', cb))

// Landscape chart (bridge v11, capability `orientation`, iOS + Android). `null` / a no-op in a browser, the desktop app
// and a phone app older than v11: the caller keeps its CSS full screen (and the browser's Fullscreen API).
/** Turn the phone sideways and hold it: { locked, reason } ('ipad' | 'multiwindow' | 'background' | 'unavailable'). */
export const lockLandscape = () => ask('orientation', 'orientation.lockLandscape')
/** Let the phone turn freely again (upright). Safe at any time. */
export const unlockOrientation = () => fire('orientation', 'orientation.unlock')

// Offline snapshot (bridge v11, capability `offline-snapshot`). Callers go through lib/offlineSnapshot.js.
/** Keep one display-only page ({ account, page }) for an offline cold start: { saved } or null. */
export const saveOfflinePage = (req) => ask('offline-snapshot', 'offline.save', [req])
/** Forget every saved page (sign-out, account deletion). */
export const clearOfflinePages = () => fire('offline-snapshot', 'offline.clear')
