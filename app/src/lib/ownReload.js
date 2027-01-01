// app/src/lib/ownReload.js — how a page knows that the page before it reloaded ITSELF (lib/quietReload.js), and what it must not lose then.
//
// The member did not ask for that reload and must not notice it. The bell and the alert card start afresh with every page on
// purpose: the feed's first answer counts as seen (a page load never replays old alerts). After a page's own reload that rule would
// swallow what went off since its last look, for a hidden page all the time it was hidden: no card, no ring, no notification. So a
// page keeps which rows it has seen, and the one after its own reload goes on from there. A page the MEMBER loads gets nothing.
import { beginPrefsOp } from './prefsSession'

/** When this page began, by the wall clock of its first moments. ⛔ Not `performance.timeOrigin`: a browser that ran through a sleep
 *  dates a new page by the clock it had before, up to hours too early. */
export const BEGAN_AT = Date.now() - performance.now()
/** sessionStorage, written by quietReload.js right before it reloads: { target, at }. */
export const OWN_RELOAD_KEY = 'uct.quietReload.last'
/** A page that began within this long of that moment is the one the reload brought. */
export const OWN_RELOAD_MS = 30_000
const SEEN_KEY = 'uct.quietReload.alerts'

const read = (key) => { try { return JSON.parse(sessionStorage.getItem(key)) } catch { return null } }

/** The note of the page before this one, when its own reload brought this page; null on a page the member loaded. */
export function ownReload() {
  const note = read(OWN_RELOAD_KEY)
  return Math.abs(BEGAN_AT - note?.at) < OWN_RELOAD_MS ? note : null
}

// ⛔ Read ONCE: this page keeps its own rows under the same key. The card looks first and keeps every row; the bell, a moment after it,
// then found them all seen and told the desktop app nothing (review of #7040).
let before
/** The alert rows this tab had seen for `user` when it reloaded itself (a Set of ids), the same for every reader and however late it
 *  asks; null on a page the member loaded, and once a member has signed out here: whoever is next, the same one too, starts as on
 *  a page just loaded. */
export function alertsSeenBefore(user) {
  before ??= { ...(ownReload() && read(SEEN_KEY)), member: beginPrefsOp() }
  return before.user === user && !before.member.stale() && Array.isArray(before.ids) ? new Set(before.ids) : null
}
/** Tests only: another page begins. */
export function __newPageForTests() { before = undefined }

/** Kept at every look at the feed: the page may reload itself at any time. */
export function keepAlertsSeen(user, ids) {
  try { sessionStorage.setItem(SEEN_KEY, JSON.stringify({ user, ids })) } catch { /* the next page starts afresh */ }
}
