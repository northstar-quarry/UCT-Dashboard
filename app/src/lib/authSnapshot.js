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
//  * THE LEAST AT REST (review of #3518, S3). Of the member: id, display name and role only (no email, no created_at,
//    no verification state). A record is written only for a member who may enter (email verified, or an admin), so a
//    seed is a verified member by construction. Of the answer: the plan and the feature flags the shell renders from;
//    subscription, trial and billing are left out.
//  * ⛔ A BOUNDED WINDOW (review of #3518, S1). A seed with no definitive /me answer inside AUTH_PROVISIONAL_MAX_MS ends:
//    the member is cleared and AuthGuard shows its "signing you in" splash while /me is asked again. A revoked, banned,
//    demoted or signed-out-elsewhere member never keeps the app through a long outage. A seed NEVER opens an admin-only
//    page (/admin*, /alert-tester) or the admin maintenance bypass: those wait for a confirmed /me (AuthGuard).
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
/** The longest a seed stands without a definitive /me answer (AuthContext): then the splash, never the seeded app. */
export const AUTH_PROVISIONAL_MAX_MS = 150_000
/** The member's fields kept at rest: what the shell renders and decides from, nothing more. */
export const SNAPSHOT_USER_FIELDS = ['id', 'display_name', 'role']
// the mark AuthContext writes (lib/bootFetch.js SIGNED_IN_HINT; restated as a literal so this leaf imports no boot module)
const SIGNED_IN_MARK = 'uct.signedIn.v1'
// what is never kept at rest
const LEFT_OUT = ['subscription', 'trial', 'billing']

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}

/** The /me answer as kept: the member's id, display name and role, and every top-level field but billing; null for a
 *  member who may not enter (not verified, not an admin): nothing to seed. */
export function snapshotOfMe(data) {
  if (!data || typeof data !== 'object' || !data.user || data.user.id == null) return null
  const u = data.user
  if (!(u.email_verified || u.role === 'admin')) return null
  const out = {}
  for (const k of Object.keys(data)) if (!LEFT_OUT.includes(k) && k !== 'user') out[k] = data[k]
  out.user = {}
  for (const f of SNAPSHOT_USER_FIELDS) if (u[f] !== undefined) out.user[f] = u[f]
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
