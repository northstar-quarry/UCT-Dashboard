// The app's "update required" decision (iOS app lane E, 2026-12; the desktop app 2026-12-21). Pure: the caller passes the
// shell's own report (the platform and app version, read through lib/nativeBridge.js) and the
// server's `app` block (`/api/auth/me` -> `app`, or `GET /api/app/config`; api/services/app_config.py).
//
// The server holds ONE knob per platform (APP_MIN_VERSION_IOS / _ANDROID / _DESKTOP). Unset or unreadable on either
// side means "no update required": a typo in a Railway variable, or a shell that cannot say its version,
// must never lock a member out. The prompt itself goes through the `app-update` bridge capability (the
// shell opens its store page natively); a shell without that capability gets the store link instead.

const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})/

/** '1.2.3' (a pre-release suffix ignored) -> [1, 2, 3]; anything else -> null. */
export function parseVersion(value) {
  if (typeof value !== 'string') return null
  const m = VERSION.exec(value.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** -1, 0 or 1; null when either side is unreadable. */
export function compareVersions(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  }
  return 0
}

/**
 * { required, platform, minVersion, storeUrl } for this shell, or { required: false } when the page is
 * not in an app, or nothing is known. `shell` = { platform, appVersion }; `appConfig` = the server's
 * `app` block.
 */
export function appUpdateState(shell, appConfig) {
  const platform = shell && shell.platform
  // the desktop app too (APP_MIN_VERSION_DESKTOP): any desktop shell that can say its version, old ones included
  if (platform !== 'ios' && platform !== 'android' && platform !== 'desktop') return { required: false }
  const minVersion = appConfig && appConfig.min_version ? appConfig.min_version[platform] : null
  const storeUrl = appConfig && appConfig.store_url ? appConfig.store_url[platform] : null
  const cmp = compareVersions(shell.appVersion, minVersion)
  return { required: cmp === -1, platform, minVersion: minVersion || null, storeUrl: storeUrl || null }
}
