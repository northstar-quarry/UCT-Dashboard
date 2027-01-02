// app/src/lib/workspaceConflict.js
//
// REVISION SAFETY — "a save was refused because the workspace changed elsewhere".
//
// `usePreferences` reports here when the server refuses a board write as stale (409
// `workspace_conflict`) or as coming from an out-of-date page (409 `workspace_revision_required`).
// The Charts workspace listens and tells the member. Its own module — not an export of
// `usePreferences` — so a component can listen without depending on that hook's mocks in tests.

const listeners = new Set()
const conflicted = new Set()          // keys refused as stale in this tab (until a reload)

/** Subscribe; returns an unsubscribe. The listener gets `{ key, code, message }`. */
export function onWorkspaceConflict(fn) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** Tell every listener. A listener that throws never breaks the save path. */
export function emitWorkspaceConflict(event) {
  if (event && event.key) conflicted.add(event.key)
  for (const fn of listeners) {
    try { fn(event) } catch { /* a listener never breaks a save */ }
  }
}

/** Has a save of any of these keys been refused as stale in this tab? */
export function hasWorkspaceConflict(keys) {
  return (keys || []).some(k => conflicted.has(k))
}
/** ...of any key at all: what is on the screen is stored nowhere, and a reload would end it (lib/quietReload.js). */
export const anyWorkspaceConflict = () => conflicted.size > 0

// ─── A BOARD REPLACED ELSEWHERE, ADOPTED (review-6504 #10; lib/boardRebase.js) ──────────────────────────────────
// `usePreferences` refused to re-apply a stale save onto a board another window REPLACED, and kept the refused one in
// Version History. The Charts workspace listens, re-reads and re-seeds its board from the server's copy. With nobody
// listening (a page without the board) `usePreferences` re-reads by itself.
const adoptListeners = new Set()

/** Subscribe; returns an unsubscribe. The listener gets `{ key, kept }` (`kept`: the refused board is in the history). */
export function onWorkspaceAdopt(fn) {
  adoptListeners.add(fn)
  return () => { adoptListeners.delete(fn) }
}

/** Tell every listener; returns how many there were. A listener that throws never breaks the save path. */
export function emitWorkspaceAdopt(event) {
  let n = 0
  for (const fn of adoptListeners) {
    n += 1
    try { fn(event) } catch { /* a listener never breaks a save */ }
  }
  return n
}

// ─── A SAVE THAT WILL NOT BE RESENT (review-6508 follow-up) ──────────────────────────────────────────────────────────
// `usePreferences` resends a failed save by itself (a network error, a 5xx, a 429) for about five minutes. When it stops
// (`phase: 'failed'`: the window is over, or `retryable: false`, the server refused it in a way a retry cannot change), the
// value is still on screen and still counts as not yet saved, and the Charts workspace tells the member. A later save
// that lands says so (`phase: 'saved'`).
const saveFailedListeners = new Set()

/** Subscribe; returns an unsubscribe. The listener gets `{ key, phase: 'failed' | 'saved', retryable, superseded }`
 *  (`superseded`: the board changed under the failed value, so it was dropped, not resent: review-6522 #1). */
export function onPreferenceSaveFailed(fn) {
  saveFailedListeners.add(fn)
  return () => { saveFailedListeners.delete(fn) }
}

/** Tell every listener. A listener that throws never breaks the save path. */
export function emitPreferenceSaveFailed(event) {
  for (const fn of saveFailedListeners) {
    try { fn(event) } catch { /* a listener never breaks a save */ }
  }
}

// (review-6508 #1) "this window committed a board change through /api/workspace/doc/apply": `usePreferences` takes the
// applied values as its base at once (it registers the handler as it loads). Here, not in that hook, so the Charts board
// can call it without depending on the hook's mocks in tests (a page without the hook loaded: a no-op).
let boardCommittedHandler = null
export function setBoardCommittedHandler(fn) { boardCommittedHandler = typeof fn === 'function' ? fn : null }
export function noteBoardCommitted(patch, version) {
  try { if (boardCommittedHandler) boardCommittedHandler(patch, version) } catch { /* never breaks the board change */ }
}

// (review-6522 R3-3) "the Charts board seeded these keys ONCE and holds its own copy" / "that board is gone": the hook
// keeps those keys' base under a refresh that does not re-seed the board (usePreferences `_seedHolders`). Here for the
// same reason as `noteBoardCommitted` (a page without the hook loaded: a no-op).
let boardSeedHandlers = null
export function setBoardSeedHandlers(h) { boardSeedHandlers = h && typeof h.seeded === 'function' && typeof h.released === 'function' ? h : null }
export function noteBoardSeeded(holder, values) {
  try { if (boardSeedHandlers) boardSeedHandlers.seeded(holder, values) } catch { /* never breaks the board */ }
}
export function releaseBoardSeeds(holder) {
  try { if (boardSeedHandlers) boardSeedHandlers.released(holder) } catch { /* never breaks the board */ }
}

/** Tests only. */
export function __resetWorkspaceConflictsForTests() { conflicted.clear() }
