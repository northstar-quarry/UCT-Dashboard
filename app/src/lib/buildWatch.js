// One build watcher for the page, shared by every mount of the update toast.
//
// RouteErrorBoundary keys on pathname when no pop-out is open, which remounts Layout (and the toast
// leaf) on every navigation. A watcher owned by the leaf was therefore recreated each time, its
// 5-minute interval and 2-poll streak reset, and a member who keeps moving between pages might never
// see the toast. The watcher lives here; the leaf only holds a reference count. The stop on the last
// release is delayed so a remount (release then acquire in the same commit) keeps the same watcher.
import { getClientBuildId, createBuildWatcher, fetchBuildSafe } from './buildVersion'
import { announceNewBuild, clearNewBuild } from './reloadGuard'
import { watchFieldInput } from './reloadHolds'

// ⭐ A confirmed newer build is also applied by itself at a quiet moment (lib/quietReload.js, loaded only then; the toast
// stays as the fallback), and the load right after such a reload puts the page back (its sessionStorage note).
const quiet = (fn) => import('./quietReload').then(fn, () => {})
let restoreLooked = false

/* global __UCT_BUILT_AT__ */
/** This page's own build time (vite.config.js `uctBuiltAt`; '' in dev and tests). */
export const CLIENT_BUILT_AT = typeof __UCT_BUILT_AT__ === 'string' ? __UCT_BUILT_AT__ : ''
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/
/** Is the server's build LATER than this page's? Both stamps must be present and well formed (else: no). */
export function isNewerBuild(serverBuiltAt, clientBuiltAt = CLIENT_BUILT_AT) {
  return typeof serverBuiltAt === 'string' && typeof clientBuiltAt === 'string'
    && ISO.test(serverBuiltAt) && ISO.test(clientBuiltAt) && serverBuiltAt > clientBuiltAt
}

const STOP_GRACE_MS = 2000
let refs = 0
let watcher = null
let stopTimer = null

// The default source is the frontend's own identity (/build.json), with /api/health as its fallback.
export function acquireBuildWatch({ fetchHealth = fetchBuildSafe, intervalMs, clientBuiltAt = CLIENT_BUILT_AT } = {}) {
  refs += 1
  try { watchFieldInput(document) } catch { /* the generic unsaved-text hold (lib/reloadHolds.js), from the first input */ }
  if (!restoreLooked) {
    restoreLooked = true
    try { if (sessionStorage.getItem('uct.quietReload.restore')) quiet((m) => m.restoreAfterQuietReload()) } catch { /* none */ }
  }
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null }
  if (!watcher) {
    watcher = createBuildWatcher({
      fetchHealth,
      clientId: getClientBuildId(document),
      // the toast for any other build; the quiet reload only toward a LATER one (never back and forth between two pods)
      onNewBuild: (id, info) => {
        announceNewBuild(id)
        quiet((m) => m.armForBuild(isNewerBuild(info?.builtAt, clientBuiltAt) ? id : null))
      },
      onBuildCleared: () => { clearNewBuild(); quiet((m) => m.armForBuild(null)) },
      ...(intervalMs ? { intervalMs } : {}),
    })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    refs -= 1
    if (refs > 0 || stopTimer) return
    stopTimer = setTimeout(() => {
      stopTimer = null
      if (refs === 0 && watcher) { watcher.stop(); watcher = null }
    }, STOP_GRACE_MS)
  }
}

/** Tests only. */
export function __resetBuildWatchForTests() {
  if (stopTimer) clearTimeout(stopTimer)
  stopTimer = null
  if (watcher) watcher.stop()
  watcher = null
  refs = 0
  restoreLooked = false
}
