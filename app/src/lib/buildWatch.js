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

// ⭐ A confirmed newer build is also applied by itself at a quiet moment (lib/quietReload.js; the toast stays as the
// fallback), and the load right after such a reload puts the page back (its sessionStorage note).
//
// ⭐ (2026-12-31, seen on the live site) THAT MODULE IS FETCHED WHILE THIS PAGE'S BUILD IS STILL THE ONE BEING SERVED. It
// was fetched only once a newer build was confirmed. By then the page server holds the NEW build's files alone and answers
// this page's hashed name with 404; unless the edge had kept a copy the import failed, nothing asked again, and the page
// stayed on its old build until the member clicked Reload (browsers and the desktop app alike). So it is fetched once the
// page has been open WARM_AFTER_MS, at idle and never within a press (`warmIn`), asked again WARM_RETRY_MS after a failure,
// WARM_TRIES times at most, and armed from memory when the release comes. The name is hashed: the copy is always this
// page's own build's, on the entry already running here. ⛔ A browser remembers a failed import() by its address and never asks
// for that one again (measured in Chromium: journal-2-0/lib/lazyChunk.js), so each further try has a new one: another `#` after the
// same file, which stays in the browser, so that a copy the edge still holds is found too (a `?` would ask for another file there).
export const WARM_AFTER_MS = 60_000
export const WARM_RETRY_MS = 5 * 60_000
export const WARM_TRIES = 12
/** Looked at again after this long when the member has just pressed something. */
export const WARM_PRESS_MS = 5000
let restoreLooked = false
const fromBuild = (again) => (again ? import(/* @vite-ignore */ again) : import('./quietReload'))
let load = fromBuild
let address = ''                                               // the file's own, from the browser's word of the failure (Safari names none)
let quiet = null                                               // the module, once it is here
let asking = false
let failed = 0
let warmTimer = null
let wanted = null                                              // the confirmed newer build it is to be armed for

const arm = () => { try { quiet.armForBuild(wanted) } catch { /* the toast stays */ } }
/** Fetch the module `ms` from now, at idle. */
function warmIn(ms) {
  clearTimeout(warmTimer)
  warmTimer = setTimeout(() => {
    const run = () => {
      if (!watcher) return                                     // the page let go of the watch meanwhile
      // (the browser's own word for "a key or a pointer went down within the last seconds": a switch may be being answered)
      if (navigator.userActivation?.isActive) warmIn(WARM_PRESS_MS)
      else fetchQuiet()
    }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 })
    else run()
  }, ms)
}
/** Fetch the module now (one request at a time). Resolves it, or null; never rejects. */
async function fetchQuiet() {
  if (quiet || asking) return quiet
  asking = true
  try { quiet = await load(address && `${address}#${Date.now()}`) } catch (e) {
    failed += 1
    address ||= /https?:[^\s?'"]+\.js/.exec(e?.message)?.[0] || ''
  }
  asking = false
  if (quiet) { if (wanted) arm() } else if (watcher && failed < WARM_TRIES) warmIn(WARM_RETRY_MS)
  return quiet
}

/* global __UCT_BUILT_AT__ */
/** This page's own build time (vite.config.js `uctBuiltAt`; '' in dev and tests). */
export const CLIENT_BUILT_AT = typeof __UCT_BUILT_AT__ === 'string' ? __UCT_BUILT_AT__ : ''
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/
/** Is the server's build LATER than this page's? Both stamps must be present and well formed (else: no). */
export function isNewerBuild(serverBuiltAt, clientBuiltAt = CLIENT_BUILT_AT) {
  return typeof serverBuiltAt === 'string' && typeof clientBuiltAt === 'string'
    && ISO.test(serverBuiltAt) && ISO.test(clientBuiltAt) && serverBuiltAt > clientBuiltAt
}

/** Arm the quiet reload for build `id` (null: disarm). Not here yet (its fetches failed): asked once more, now. */
function want(id) {
  wanted = id
  if (quiet) arm()
  else if (id) { failed = 0; warmIn(0) }
}

const STOP_GRACE_MS = 2000
let refs = 0
let watcher = null
let stopTimer = null

// The default source is the frontend's own identity (/build.json), with /api/health as its fallback.
export function acquireBuildWatch({ fetchHealth = fetchBuildSafe, intervalMs, clientBuiltAt = CLIENT_BUILT_AT, loadQuiet } = {}) {
  refs += 1
  if (loadQuiet) load = loadQuiet
  try { watchFieldInput(document) } catch { /* the generic unsaved-text hold (lib/reloadHolds.js), from the first input */ }
  if (!restoreLooked) {
    restoreLooked = true
    try { if (sessionStorage.getItem('uct.quietReload.restore')) void fetchQuiet().then((m) => m?.restoreAfterQuietReload()).catch(() => {}) } catch { /* none */ }
  }
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null }
  if (!watcher) {
    watcher = createBuildWatcher({
      fetchHealth,
      clientId: getClientBuildId(document),
      // the toast for any other build; the quiet reload only toward a LATER one (never back and forth between two pods)
      onNewBuild: (id, info) => {
        announceNewBuild(id)
        want(isNewerBuild(info?.builtAt, clientBuiltAt) ? id : null)
      },
      onBuildCleared: () => { clearNewBuild(); want(null) },
      ...(intervalMs ? { intervalMs } : {}),
    })
    warmIn(WARM_AFTER_MS)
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
  clearTimeout(warmTimer)
  load = fromBuild
  quiet = null
  asking = false
  failed = 0
  address = ''
  wanted = null
}
