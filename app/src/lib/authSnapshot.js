// app/src/lib/authSnapshot.js
//
// ⚡ (2026-11-30, the 40 ms scoreboard: a Charts warm reload took 22.3 s to its first chart, run 46516651324) THE LAST
// /api/auth/me ANSWER, SO A WARM RELOAD NEED NOT WAIT FOR IT. The reload landed while the API pod was being replaced (a
// production deploy, about every 22 minutes): the main thread sat idle for 21.7 s, because AuthGuard holds every page on
// its splash until /api/auth/me answers. The board (lib/boardSnapshot.js) and the bars (IndexedDB) were on this device
// the whole time.
//
//   localStorage `uct.meSnapshot.v1` = { v, userId, at, data: <the /me answer without its billing parts> }
//
// Rules, each one load-bearing:
//  * ⛔ ONE MEMBER, THE ONE THIS BROWSER IS SIGNED IN AS. It is read only while the browser holds the signed-in mark
//    (`uct.signedIn.v1`, bootFetch SIGNED_IN_HINT), only younger than AUTH_SNAPSHOT_MAX_AGE_MS, and only at the
//    current version. AuthContext seeds the member from it PROVISIONALLY (`authProvisional`) and still asks /me at
//    once. When /me answers:
//      - the same member: the answer replaces the seed, and the record is written again;
//      - another member: the answer replaces the seed (their board copy is the board snapshot's rule: deleted), and the
//        record is written for them;
//      - nobody (401/403): the record is DELETED, the member is cleared, and AuthGuard sends the page to /login. Cached
//        content is never left on screen once auth has said no.
//    A transient failure (5xx, network) keeps the seed while AuthContext asks again.
//  * NO BILLING AT REST. The record keeps the member and the feature flags the shell renders from. Subscription,
//    trial and billing are left out: the seed carries none of them until /me answers.
//  * Deleted on sign-out, on a definitive rejection, on another member's answer (rewritten for them), and whenever the
//    signed-in mark is cleared.
//  * ON WITH THE BOARD SNAPSHOT (`boardSnapshotEnabled`: localStorage `uct.boardSnapshot` = '1' or VITE_BOARD_SNAPSHOT=1),
//    the lead's one switch for the repeat-visit instant open. Off, nothing is read or written. Deletion runs either way.
import { boardSnapshotEnabled, BOARD_SNAPSHOT_MAX_AGE_MS } from './boardSnapshot'

export const AUTH_SNAPSHOT_KEY = 'uct.meSnapshot.v1'
export const AUTH_SNAPSHOT_VERSION = 1
/** Never older than the board copy it opens with (7 days, inside the 30-day session cookie). */
export const AUTH_SNAPSHOT_MAX_AGE_MS = BOARD_SNAPSHOT_MAX_AGE_MS
/** How often a seeded (provisional) member's /me is asked again while it cannot answer (AuthContext). */
export const AUTH_PROVISIONAL_RETRY_MS = 4000
// the mark AuthContext writes (lib/bootFetch.js SIGNED_IN_HINT; restated as a literal so this leaf imports no boot module)
const SIGNED_IN_MARK = 'uct.signedIn.v1'
// what is never kept at rest
const LEFT_OUT = ['subscription', 'trial', 'billing']

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}

/** The /me answer as kept: every field but the billing ones. */
export function snapshotOfMe(data) {
  if (!data || typeof data !== 'object' || !data.user || data.user.id == null) return null
  const out = {}
  for (const k of Object.keys(data)) if (!LEFT_OUT.includes(k)) out[k] = data[k]
  return out
}

/** Keep `data` (a successful /me answer naming a member). Off with the switch; a member-less answer deletes. */
export function writeAuthSnapshot(data, { storage = safeStorage(), now = Date.now() } = {}) {
  const kept = snapshotOfMe(data)
  if (!kept) { clearAuthSnapshot(storage); return false }
  if (!boardSnapshotEnabled(storage)) return false
  try {
    storage?.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ v: AUTH_SNAPSHOT_VERSION, userId: String(kept.user.id), at: now, data: kept }))
    return true
  } catch { return false }
}

/** The kept /me answer, or null: the switch on, the signed-in mark held, the version current, younger than the bound. */
export function readAuthSnapshot({ storage = safeStorage(), now = Date.now() } = {}) {
  if (!boardSnapshotEnabled(storage)) return null
  try { if (storage?.getItem(SIGNED_IN_MARK) !== '1') return null } catch { return null }
  let r = null
  try { r = JSON.parse(storage?.getItem(AUTH_SNAPSHOT_KEY) || 'null') } catch { r = null }
  if (!r || r.v !== AUTH_SNAPSHOT_VERSION || !r.data?.user || String(r.data.user.id) !== String(r.userId)) return null
  if (!Number.isFinite(r.at) || now - r.at > AUTH_SNAPSHOT_MAX_AGE_MS || r.at > now + 60_000) return null
  return r.data
}

export function clearAuthSnapshot(storage = safeStorage()) {
  try { storage?.removeItem(AUTH_SNAPSHOT_KEY) } catch { /* storage blocked */ }
}
