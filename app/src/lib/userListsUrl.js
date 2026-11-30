// app/src/lib/userListsUrl.js
//
// The member's OWN watchlists with their items: the ONE read the app shell (hooks/useUserTickerSet.js, LogoPrewarm at the
// app root), the Terminal watch marks, the catalyst table and the /charts watchlist widget share. A leaf: the page's boot
// (lib/bootWatchQuotes.js) imports it without the hooks' graph.
// ⛔ `include_prebuilt=0` is load-bearing (hooks/useUserTickerSet.js): the admin-curated index lists are not a member's.
export const USER_LISTS_URL = '/api/watchlists?include_prebuilt=0'

// ⭐ (2026-11-29, 3C) THE SHELL'S ANSWER, ANNOUNCED. The shell's fetcher (`userListsFetcher`) reports each answer here, so
// the boot's quotes step waits on that one read instead of asking the lists a second time (rig 46319469152: the shell's
// read leaves at ~257-309 ms on a cold /charts, the same moment the boot could). Listeners are told once per answer.
const listeners = new Set()
let last = null   // { lists, at }

/** useUserTickerSet's fetcher: a lists answer landed (an array; anything else is not an answer). */
export function noteUserListsAnswer(lists) {
  if (!Array.isArray(lists)) return
  last = { lists, at: Date.now() }
  for (const fn of [...listeners]) { try { fn(lists) } catch { /* a listener only */ } }
}

/** Call `fn(lists)` with the next lists answer, or at once with the last one if it landed within `freshMs`.
 *  Returns a cancel function. */
export function onUserListsAnswer(fn, { freshMs = 30_000 } = {}) {
  if (last && Date.now() - last.at <= freshMs) { fn(last.lists); return () => {} }
  const once = (lists) => { listeners.delete(once); fn(lists) }
  listeners.add(once)
  return () => listeners.delete(once)
}

/** Tests only. */
export function __resetUserListsAnswerForTests() { listeners.clear(); last = null }
