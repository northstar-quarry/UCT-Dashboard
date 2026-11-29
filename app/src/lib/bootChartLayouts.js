// app/src/lib/bootChartLayouts.js
//
// ─── ⭐ (2026-11-29, the /charts toolbar jump) THE LAYOUT TABS ARE KNOWN AT THE BOARD'S FIRST RENDER ───────────────────
//
// ⚰️ Measured (speed rig 46308953737, ACT-reopen-m1, every open, cold and repeat): the workspace toolbar's Add widget /
// Tools / Create indicator moved 336 px to the right 300-600 ms after the board painted. The Layout Dock's tabs come from
// /api/charts/layouts (useChartLayouts), asked only when the /charts graph had loaded and the workspace rendered, and the
// tabs arriving widened the dock in front of them.
//
// So the boot sees the page's /charts boot and asks the list as soon as the boot /me names the member (lib/bootFetch.js),
// beside the preferences read. useChartLayouts reads the answer two ways:
//  * `peekBootChartLayouts()`: the PARSED list, synchronously, once it has landed: SWR's fallback, so the workspace's first
//    render already holds the tabs (no loading state, no jump);
//  * `takeBootChartLayouts()`: the same answer for SWR's first fetch (no second request). One use.
//
// Rules, each one load-bearing:
//  * ⛔ MEMBER DATA. The answer is tagged with the member the boot /me named and is handed (peek or take) only while that
//    member is the page's (`prefsUser`). A member change drops it unread.
//  * A failed or non-ok answer is "no answer": nothing is seeded and SWR's own fetch asks and reports.
//  * One window: an answer not taken within BOOT_CHART_LAYOUTS_WINDOW_MS is dropped.
//  * Once per document.

import { prefsUser, onPrefsUserChange } from './prefsSession'

export const CHART_LAYOUTS_URL = '/api/charts/layouts'
export const BOOT_CHART_LAYOUTS_WINDOW_MS = 30_000
// ⛔ (review of #3309) a HUNG request is no answer: after this the boot ask is aborted and answers null, so SWR's own fetch
// asks (and the workspace's pending cap, ChartsWorkspace LAYOUTS_PENDING_MAX_MS, has already shown the toolbar)
export const BOOT_CHART_LAYOUTS_TIMEOUT_MS = 4_000

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

let entry = null    // { at, user, p: Promise<json|null>, value: json|null|undefined (undefined: not landed) }
let started = false

/** bootFetch, once the boot /me named `user`: ask the member's layout list. Returns whether it was asked. */
export function startBootChartLayouts({ user, fetchImpl = (typeof fetch === 'function' ? fetch : null), schedule = (fn, ms) => setTimeout(fn, ms) } = {}) {
  if (started || user == null || !fetchImpl) return false
  started = true
  const e = { at: now(), user, value: undefined, p: null }
  const ac = typeof AbortController === 'function' ? new AbortController() : null
  const asked = Promise.resolve()
    .then(() => fetchImpl(CHART_LAYOUTS_URL, ac ? { credentials: 'include', signal: ac.signal } : { credentials: 'include' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => (j && typeof j === 'object' && Array.isArray(j.global) && Array.isArray(j.mine) ? j : null), () => null)
  // the timeout RACES the request (a fetch that ignores its signal cannot hold the answer either)
  const timedOut = new Promise((resolve) => { schedule(() => { try { ac?.abort() } catch { /* */ } resolve(null) }, BOOT_CHART_LAYOUTS_TIMEOUT_MS) })
  e.p = Promise.race([asked, timedOut]).then((j) => { e.value = j; return j })
  entry = e
  schedule(() => { if (entry === e) entry = null }, BOOT_CHART_LAYOUTS_WINDOW_MS)
  return true
}

function live() {
  const e = entry
  if (!e) return null
  if (!(now() - e.at <= BOOT_CHART_LAYOUTS_WINDOW_MS)) { entry = null; return null }
  // ⛔ only the member it was asked for
  if (e.user == null || prefsUser() !== e.user) return null
  return e
}

/** The landed list for the page's member (parsed), or undefined. Not a use: the fetch still takes it. */
export function peekBootChartLayouts() {
  const e = live()
  return e && e.value ? e.value : undefined
}

/** SWR's first fetch: a promise of the list (null: none, failed), or null when there is no answer for this member. One use. */
export function takeBootChartLayouts() {
  const e = live()
  entry = null
  return e ? e.p : null
}

onPrefsUserChange((next, prev) => {
  if (prev === undefined) return   // the first /me answer is not a change of member
  entry = null
})

/** Tests only. */
export function __resetBootChartLayoutsForTests() { entry = null; started = false }
