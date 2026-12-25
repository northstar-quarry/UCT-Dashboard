// The first two requests a signed-in page needs, started the moment the entry bundle runs (main.jsx)
// instead of one after the other once React has rendered (desktop speed plan, 2026-11-11).
//
// Measured on a desktop launch to /charts (page clock): /api/auth/me began ~60 ms after the entry
// script, and /api/auth/preferences only AFTER auth/me answered (+190 ms), because the board that reads
// it renders behind the sign-in gate. Started together here, the preferences answer is usually in by
// the time the board asks for it.
//
// Rules, each one load-bearing:
//  * One use. A taken answer is gone; a second caller (a refetch) makes its own request.
//  * Fresh only. An answer older than BOOT_MAX_AGE_MS is never handed out (the page may have changed
//    member or settings since); the caller just fetches.
//  * Preferences only for the SAME member. They are started only when this browser was signed in last
//    time (SIGNED_IN_HINT, written by AuthContext), and handed out only when the boot /api/auth/me
//    named a member AND that member is still the one the caller is reading for. Anything else is
//    dropped unread, so another member's settings can never land.
//  * A failed boot request is "no answer": the caller fetches as it always did.

import { startBootChartBars } from './bootChartBars'
import { startBootChartLayouts } from './bootChartLayouts'
import { startBootWatchQuotes } from './bootWatchQuotes'
import { clearBoardSnapshot } from './boardSnapshot'

export const BOOT_MAX_AGE_MS = 10_000
export const ME_URL = '/api/auth/me'
export const PREFS_URL = '/api/auth/preferences'
export const SIGNED_IN_HINT = 'uct.signedIn.v1'
// ⭐ The maintenance check AuthGuard holds the shell for (2026-11-26, chart speed). Asked from AuthGuard's mount
// it left the browser behind the boot's ~200 chunk requests (production: issued 325, sent 579, answered 672
// while /me was in at 392), and the shell waited on it. Started here beside /me when this browser was signed
// in last time; bounded like AuthGuard's own ask, so a hung check is "no answer", never a held splash.
export const MAINTENANCE_URL = '/api/maintenance'
export const MAINTENANCE_TIMEOUT_MS = 8_000

/** (TERM-033) the body of a boot answer that failed, was refused or could not be read: "no early answer". The early chart
 *  bars, layouts and quotes are then not started, and the hooks ask themselves (and report their own errors). */
const NO_BOOT_BODY = null
const entries = new Map()   // url -> { at, p }
let bootUser                // undefined: boot /me not read yet; null: signed out; id: that member

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

// ⭐ (2026-11-29, the cold first open of /charts) A MEMBER-ONLY PAGE ASKS PREFERENCES WITH THE PAGE, MARK OR NO MARK. Without
// the signed-in mark (a first visit in this browser, cleared storage, or a sign-in that never ran AuthContext's /me) the
// board's preferences were asked only after /me answered: rig boot trace 46272451580, /me 196 -> 1302, preferences
// 1340 -> 2222, the chart's bars asked at 2537. Nobody signed out has a board on /charts, so asking costs a signed-out
// visit one 401, and the answer is still handed out only to the member the boot /me names (takeBootFor). The maintenance
// check keeps the mark rule (AuthGuard asks it itself, beside /me).
export const MEMBER_BOOT_PATH_RE = /^\/charts\/?$/i
// ⭐ (2026-12-24, a new browser's first open of /screener) the board's settings and the member's screens leave with the page
// too, by the same rules: the screens were asked for only once the page's code had loaded (1.05 s in, answered at 1.29), and
// the first list's scan waits for them. Taken by useSavedScreens.
export const SCREENER_BOOT_PATH_RE = /^\/screener\/?$/i
export const SAVED_SCREENS_URL = '/api/screener/saved-screens'

function pathNow() {
  try { return typeof location !== 'undefined' ? location.pathname : '' } catch { return '' }
}

/** main.jsx calls this once, before the app renders. */
export function startBootFetches({ fetchImpl = (typeof fetch === 'function' ? fetch : null), storage = safeStorage(), path = pathNow() } = {}) {
  if (!fetchImpl || entries.size) return
  // A failure is recorded AS a failure ({ failed }), never as an empty answer (TERM-033's idiom). take()
  // turns it into "no boot answer", and the caller then makes its own request, which reports its own error.
  const start = (url, init) => entries.set(url, {
    at: now(),
    p: Promise.resolve().then(() => (init ? fetchImpl(url, init) : fetchImpl(url)))
      .then((response) => ({ response }), (error) => ({ failed: error })),
  })
  start(ME_URL)
  let signedInLastTime = false
  try { signedInLastTime = storage?.getItem(SIGNED_IN_HINT) === '1' } catch { /* storage blocked */ }
  const onScreener = SCREENER_BOOT_PATH_RE.test(path || '')
  if (signedInLastTime || onScreener || MEMBER_BOOT_PATH_RE.test(path || '')) {
    start(PREFS_URL)
    if (onScreener) start(SAVED_SCREENS_URL)
    // ⭐ (2026-11-29, the cold first open) the board's first chart bars leave the moment this answer lands
    // (lib/bootChartBars.js), not when the preferences hook first reads it (the board's mount, ~0.5 s later on the rig:
    // A/B 46275860847). A CLONE, taken before any reader can consume the body; only market-data URLs are asked from it.
    // ...AND ONLY FOR THE MEMBER THE BOOT /me NAMES (its answer cloned the same way): the early answers are tagged with
    // that member and handed only while that member is the page's (bootChartBars). The same on the no-mark /charts path:
    // a signed-out visit's /me names no member, so nothing is asked.
    // (TERM-033) a boot answer that failed, refused or could not be read is NO_BOOT_BODY: nothing early is started from it,
    // and the hooks make their own requests, which report their own errors. Never shown to a member as data.
    const bodyOf = (entry) => entry.p.then((r) => (r?.response?.ok && typeof r.response.clone === 'function' ? r.response.clone().json() : NO_BOOT_BODY)).catch(() => NO_BOOT_BODY)
    const meBody = bodyOf(entries.get(ME_URL))
    // ⭐ (2026-11-29, the toolbar jump) on /charts, the member's layout list leaves when /me names them
    // (lib/bootChartLayouts.js): the Layout Dock's tabs are then known at the workspace's first render
    if (MEMBER_BOOT_PATH_RE.test(path || '')) {
      meBody.then((me) => {
        const user = me && me.user && me.user.id != null ? me.user.id : null
        if (user != null) startBootChartLayouts({ user, fetchImpl })
      }).catch(() => { /* useChartLayouts asks itself */ })
    }
    Promise.all([meBody, bodyOf(entries.get(PREFS_URL))]).then(([me, j]) => {
      const user = me && me.user && me.user.id != null ? me.user.id : null
      if (user != null && j && typeof j === 'object') startBootChartBars(j, { user })
      // ⭐ (2026-11-29, 3C) ...and the board's watchlists and their first quotes (lib/bootWatchQuotes.js)
      if (user != null && j && typeof j === 'object') startBootWatchQuotes(j, { user, path, fetchImpl })
    }).catch(() => { /* the hook's read still starts them */ })
  }
  if (signedInLastTime) start(MAINTENANCE_URL, { signal: maintenanceSignal() })
}

function maintenanceSignal() {
  try { return AbortSignal.timeout?.(MAINTENANCE_TIMEOUT_MS) } catch { return undefined }
}

function take(url) {
  const e = entries.get(url)
  if (!e) return null
  entries.delete(url)
  if (now() - e.at > BOOT_MAX_AGE_MS) return null
  return e.p.then((r) => (r.failed ? null : r.response))
}

/** AuthContext's first /api/auth/me: the boot request's Response (or null when there is none or it failed). */
export function takeBootMe() { return take(ME_URL) }

/** AuthGuard's first maintenance ask: a promise of the boot check's Response (of null when it failed), or
 *  null when there is no boot check to take (not started, already taken, or too old). Not member data: the
 *  same answer for everyone, so it needs no member check. ⚠️ Unlike /me and preferences, AuthGuard reads a
 *  FAILED boot check as "no answer" and does not ask again: that is what a failed check there always meant. */
export function takeBootMaintenance() { return take(MAINTENANCE_URL) }

/** AuthContext, after reading the BOOT /me response (and only that one): who it named (null = signed
 *  out). Only the first call counts: a later refetch must never re-point the boot preferences at
 *  another member. */
export function noteBootUser(id) {
  if (bootUser === undefined) bootUser = id ?? null
}

/** AuthContext, on every definitive /me answer: whether to start preferences early next page load. */
export function setSignedInHint(signedIn, storage = safeStorage()) {
  try {
    if (signedIn) storage?.setItem(SIGNED_IN_HINT, '1')
    else storage?.removeItem(SIGNED_IN_HINT)
  } catch { /* storage blocked */ }
  // ⛔ (2026-11-29, lib/boardSnapshot.js) signed out: the device's copy of the member's board goes with the mark
  if (!signedIn) clearBoardSnapshot(storage)
}

/** usePreferences' fetcher: the boot preferences Response, only for the member the boot /me named. */
export function takeBootPreferences(forUser) { return takeBootFor(PREFS_URL, forUser) }

/** A member's boot request (`url`): its Response promise, only for the member the boot /me named and only when that
 *  member is still the one the caller reads for (`forUser`, the /me `user.id`). Taken either way: another member's
 *  answer is dropped unread. */
export function takeBootFor(url, forUser) {
  const p = take(url)
  if (!p) return null
  if (bootUser === undefined || bootUser === null || forUser == null || forUser !== bootUser) return null
  return p
}

/** ⭐ (e101 S5, 2026-11-27, chart speed) A MEMBER REQUEST STARTED BY THE CHUNK THAT NEEDS IT, AS IT LOADS. The chart's
 *  definitions list (`hooks/useUserDefinitions.js`) left only when StockChart's first render ran its SWR hook: on
 *  production (608bd20bf1, AGL 1D, cold) the chunk was in at 751 ms and the list asked at 1797, answered at 2303, 370 ms
 *  after the candles. Started when the chunk evaluates, it is in flight beside /api/auth/me. The rules above hold: only
 *  when this browser was signed in last time, one use, fresh only, handed out only for the member the boot /me named
 *  (`takeBootFor`). Returns whether it was started. */
export function startBootRequestIfSignedIn(url, { fetchImpl = (typeof fetch === 'function' ? fetch : null), storage = safeStorage() } = {}) {
  if (!fetchImpl || entries.has(url)) return false
  let signedInLastTime = false
  try { signedInLastTime = storage?.getItem(SIGNED_IN_HINT) === '1' } catch { /* storage blocked */ }
  if (!signedInLastTime) return false
  entries.set(url, {
    at: now(),
    p: Promise.resolve().then(() => fetchImpl(url, { credentials: 'include' }))
      .then((response) => ({ response }), (error) => ({ failed: error })),
  })
  return true
}

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}

/** Tests only. */
export function __resetBootFetchForTests() { entries.clear(); bootUser = undefined }
