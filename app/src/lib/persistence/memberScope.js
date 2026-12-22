// app/src/lib/persistence/memberScope.js — whose member data this browser's storage holds (Lane O1, 2026-12-20).
//
// ⛔⛔ THE PROBLEM. Member data kept in localStorage (tracing sheets and chart drawings, unsent study answers, the
// assistant conversation, note drafts, typed history, the flagged outbox...) was stored per DEVICE, not per account.
// Account A signs out, account B signs in on the same browser, and B's page read A's data: B's tracings sync found
// A's sheets as "this device's copy" and pushed them INTO B'S ACCOUNT (Lane M's audit, #5557).
//
// THE RULE: the live (unscoped) member keys only ever hold ONE account's data, the account named by OWNER_KEY. Every
// existing reader and writer keeps its key; what changes is who the key belongs to:
//   * SEAL (sign-out, a session that died): every live member key MOVES into that account's vault,
//     `VAULT_PREFIX + <id> + ':' + <key>`. Nothing is deleted: the member's unsent work waits for them.
//   * ARRIVE (a member committed by /api/auth/me, login, sign-up, the seed): if the live keys belong to someone else
//     they are sealed to THAT account, then this member's vault moves back into the live keys. A member never gets
//     another account's data, and never loses their own.
//   * LEGACY (no OWNER_KEY: a browser from before this module): the live data belongs to the device's most recent
//     member as the device itself records it (the auth seed, the board copy, the flagged owner); if nothing records
//     one, or the records disagree, it is sealed as UNCLAIMED, never handed to whoever signs in next. Tracings in the
//     unclaimed vault are released only to an account whose SERVER copy holds the same sheets (useTracingsSync).
//   * sessionStorage member keys are per tab and short-lived: CLEARED on any change of owner, never sealed.
//   * IndexedDB: the only member store, the offline notebook, is already one database per account (`uct_notebook_<id>`).
// In-memory copies (stores that read storage once, SWR caches) are the other half: AuthContext reloads the page when a
// DIFFERENT member arrives in a page that already held one (memberOwner.js `notePageMember`).
// ⚡ NOT ON FIRST OPEN: this module is imported only when the owner CHANGES (memberOwner.js `loadMemberScope`); the
// common arrival (the same member again) is one getItem in the entry chunk (Notebook first-open byte budget).
//
// ⛔ The key lists below are the audit (PR body: the storage-key table). A new localStorage key holding member data
// belongs here; `memberScope.test.js` fails for a manifest `work` entry that is neither listed nor marked per-account.

import { OWNER_KEY } from './memberOwner'
import { safeSetItem } from './safeStorage'

export { OWNER_KEY }                                   // '<id>' | '~out:<id>' (signed out; data still <id>'s)
export const VAULT_PREFIX = 'uct.memberVault:'        // + '<id>:' + key
export const UNCLAIMED = '~unclaimed'
const OUT = '~out:'

/** localStorage keys holding one account's data (exact names). */
export const MEMBER_LOCAL_KEYS = [
  // chart drawings and tracing sheets, and their sync bookkeeping
  'uct-chart-drawings', 'uct-chart-tracings', 'uct-tracings-sync-hw', 'uct-tracings-sync-rev',
  // the flagged list's copy, its outbox and its owner mark (Lane M: restored with the account they belong to)
  'uct_flagged', 'uct_flagged_pending', 'uct_flagged_owner',
  // work kept only on this device
  'uct_leaders', 'uct.agent.conversation', 'uct.aisearch.saved', 'uct.aisearch.handoff', 'uct.jw.lastNote',
  'uct.agent.protectedLayouts', 'uct.breadth.today.layouts.v1', 'uct.screener.pinned', 'uct.screener.watchlistTarget',
  'uct.charts.watchlist.lastList.v1', 'uct.j2.selectedAccountId', 'uct.terminal.size.v1', 'uct.chartIq.riskPct',
  // the member's own history and progress
  'breadth_scan_reviewed_v1', 'charts_mobile_sym', 'uct.charts.mobileRecents', 'uct.typedHistory', 'uct.terminal.history',
  'uct.terminal.recentFunctions', 'uct.groups.recents', 'uct.activity.sym', 'uct.desk.article.progress',
  'desk_video_progress', 'uct.tfHabit.v1', 'uct.j2.firstReport.seen', 'uct.j2.revengeDismissed',
]
/** localStorage key prefixes holding one account's data. */
export const MEMBER_LOCAL_PREFIXES = ['study.', 'uct.j2.notedraft.', 'uct.nb.tickerSuggest.no.', 'readaloud.pos.']
/** ...except these (device settings under a member prefix). */
const NOT_MEMBER = new Set(['study.sfx.muted'])
/** sessionStorage keys holding one account's data: cleared when the owner changes. */
export const MEMBER_SESSION_KEYS = [
  'uct.agent.activeDraft', 'uct.agent.lastSaved', 'uct.authoring.drafts.v1', 'uct.j2.askInsert.pending',
  'uct.review.session', 'uct.terminal.revertLayout', 'uct.screener.named',
]

const LOCAL_SET = new Set(MEMBER_LOCAL_KEYS)
export function isMemberKey(k) {
  if (typeof k !== 'string' || NOT_MEMBER.has(k)) return false
  return LOCAL_SET.has(k) || MEMBER_LOCAL_PREFIXES.some((p) => k.startsWith(p))
}

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}
function safeSession() {
  try { return typeof window !== 'undefined' ? window.sessionStorage : null } catch { return null }
}
function keysOf(s) {
  const out = []
  try { for (let i = 0; i < s.length; i += 1) { const k = s.key(i); if (k != null) out.push(k) } } catch { /* blocked */ }
  return out
}
// ⚠️ The vault is declared ONCE, as the pattern `uct.memberVault:*:*`: its entries are the member keys above, each
// declared by its own module. `String(k)` keeps the persistence census from listing every member key a second time.
const vaultKey = (id, k) => `${VAULT_PREFIX}${id}:${String(k)}`

/** The account the live member keys belong to ('~unclaimed' allowed); null = none recorded. */
export function liveOwner(ls = safeStorage()) {
  let m = null
  try { m = ls?.getItem(OWNER_KEY) } catch { return null }
  if (!m) return null
  return m.startsWith(OUT) ? m.slice(OUT.length) : m
}

/** True when the live member keys may be read or written for `id` (the owner mark names it, signed in). */
export function ownsLiveStorage(id, ls = safeStorage()) {
  if (id == null) return false
  try { return ls?.getItem(OWNER_KEY) === String(id) } catch { return false }
}

const isPrefixed = (full, p) => full.startsWith(p) && !NOT_MEMBER.has(full)

/** Move every live member key into `id`'s vault. A key that cannot be moved is REMOVED (privacy over a local copy).
 *  ⛔ (2026-12-22) THE COPY FIRST: the vault copy is written (safeSetItem evicts caches when the store is full) and the
 *  live key goes only once its copy is stored. Removing first lost the member's keys whenever the store was full. Only
 *  if there is still no room does the old order run (remove, then write into the room that freed). */
function sealLive(ls, id) {
  const seal = (k) => {
    let v = null
    try { v = ls.getItem(k) } catch { return }
    if (v == null) return
    if (safeSetItem(vaultKey(id, k), v, ls)) {
      try { ls.removeItem(k) } catch { /* */ }
      return
    }
    try { ls.removeItem(k) } catch { return }
    try { ls.setItem(vaultKey(id, k), v) } catch { /* still no room: the key is gone from the live set either way */ }
  }
  for (const k of MEMBER_LOCAL_KEYS) seal(k)
  const names = keysOf(ls)
  for (const p of MEMBER_LOCAL_PREFIXES) for (const full of names) if (isPrefixed(full, p)) seal(p + full.slice(p.length))
}

/** Move `id`'s vault back into the live keys. `keepLive`: a live value wins (written later by the same member).
 *  ⛔ (2026-12-22) A vault copy is removed only once the live copy is stored: with no room it STAYS in the vault (still
 *  the member's, restored at their next arrival), never dropped. */
function restoreVault(ls, id, keepLive) {
  const pre = vaultKey(id, '')
  const restore = (k) => {
    let v = null
    try { v = ls.getItem(vaultKey(id, k)) } catch { return }
    if (v == null) return
    if (keepLive) {
      let cur = null
      try { cur = ls.getItem(k) } catch { /* */ }
      if (cur != null) { try { ls.removeItem(vaultKey(id, k)) } catch { /* */ } return }
    }
    if (safeSetItem(k, v, ls)) { try { ls.removeItem(vaultKey(id, k)) } catch { /* */ } }
  }
  for (const k of MEMBER_LOCAL_KEYS) restore(k)
  const vaulted = keysOf(ls).filter((vk) => vk.startsWith(pre)).map((vk) => vk.slice(pre.length))
  for (const p of MEMBER_LOCAL_PREFIXES) for (const full of vaulted) if (isPrefixed(full, p)) restore(p + full.slice(p.length))
}

function clearSession() {
  const ss = safeSession()
  if (!ss) return
  for (const k of MEMBER_SESSION_KEYS) { try { ss.removeItem(k) } catch { /* */ } }
}

function hasLiveMemberData(ls) {
  for (const k of MEMBER_LOCAL_KEYS) { try { if (ls.getItem(k) != null) return true } catch { /* */ } }
  return keysOf(ls).some((full) => MEMBER_LOCAL_PREFIXES.some((p) => isPrefixed(full, p)))
}

// keys that name the account that wrote them (the id is group 1)
const PER_ACCOUNT_KEY_IDS = [
  /^uct\.desk\.v1:([^:]+):/, /^uct\.nb\.widgetUses\.(.+)$/, /^uct\.nb\.widgetDraft\.(.+)$/, /^uct-restore-points:(.+)$/,
  /^uct\.agent\.welcomed\.(.+)$/, /^uct\.charts\.watchlist\.lastList\.v1\.u(.+)$/, /^uct\.screener\.(?:lastScreen|landingSeed):(.+)$/,
]

/** LEGACY: the device's own record of its member (the auth record, the board copy, the flagged owner, the accounts its
 *  per-account keys name), when every record that exists names the SAME account; else null. */
export function legacyOwnerEvidence(ls = safeStorage()) {
  const ids = new Set()
  const fromJson = (key, field) => {
    try { const v = JSON.parse(ls.getItem(key) || 'null'); if (v && v[field] != null) ids.add(String(v[field])) } catch { /* */ }
  }
  fromJson('uct.meSnapshot.v1', 'userId')
  fromJson('uct.boardSnapshot.v1', 'userId')
  try { const f = ls.getItem('uct_flagged_owner'); if (f) ids.add(String(f)) } catch { /* */ }
  // ...and the accounts the device's per-account keys name (any second account anywhere ⇒ no owner: UNCLAIMED)
  for (const k of keysOf(ls)) {
    for (const re of PER_ACCOUNT_KEY_IDS) { const m = re.exec(k); if (m && m[1] !== 'anon' && m[1] !== 'me') ids.add(m[1]) }
  }
  return ids.size === 1 ? [...ids][0] : null
}

/** Seal the live member data to its owner (sign-out, or /me said nobody). Synchronous; safe to call twice. */
export function sealMemberStorage(ls = safeStorage()) {
  if (!ls) return
  const owner = liveOwner(ls) ?? (hasLiveMemberData(ls) ? (legacyOwnerEvidence(ls) ?? UNCLAIMED) : null)
  clearSession()
  if (owner == null) return
  sealLive(ls, owner)
  try { ls.setItem(OWNER_KEY, OUT + owner) } catch { /* */ }
}

/** Make the live member keys `id`'s. Returns true when anything moved (the owner changed). */
export function reconcileMemberStorage(id, ls = safeStorage()) {
  if (!ls || id == null) return false
  const me = String(id)
  let mark = null
  try { mark = ls.getItem(OWNER_KEY) } catch { return false }
  if (mark === me) return false
  if (mark === OUT + me) {
    // the same member back: what their tabs wrote after the sign-out stays, their vault fills the rest
    restoreVault(ls, me, true)
  } else {
    const prev = mark ? liveOwner(ls) : (hasLiveMemberData(ls) ? (legacyOwnerEvidence(ls) ?? UNCLAIMED) : null)
    if (prev === me) {
      restoreVault(ls, me, true)            // legacy data that the device says is this member's: theirs
    } else {
      if (prev != null) sealLive(ls, prev)
      clearSession()
      restoreVault(ls, me, false)
    }
  }
  try { ls.setItem(OWNER_KEY, me) } catch { /* */ }
  return true
}

/** The keys a server-verified claim may release from the UNCLAIMED vault: the tracing sheets and their sync marks. */
export const CLAIMABLE_TRACING_KEYS = ['uct-chart-tracings', 'uct-chart-drawings', 'uct-tracings-sync-hw', 'uct-tracings-sync-rev']

/** The UNCLAIMED vault's copy of the tracing keys (key -> raw string), for a server-verified claim. */
export function readUnclaimedTracings(ls = safeStorage()) {
  const out = {}
  for (const k of CLAIMABLE_TRACING_KEYS) { try { const v = ls?.getItem(vaultKey(UNCLAIMED, k)); if (v != null) out[k] = v } catch { /* */ } }
  return out
}

/** Release the tracing keys from the UNCLAIMED vault to `id`, who owns the live keys (a live value is never replaced). */
export function claimUnclaimedTracings(id, ls = safeStorage()) {
  if (!ownsLiveStorage(id, ls)) return false
  let moved = false
  for (const k of CLAIMABLE_TRACING_KEYS) {
    let v = null
    try { v = ls.getItem(vaultKey(UNCLAIMED, k)) } catch { continue }
    if (v == null) continue
    let cur = null
    try { cur = ls.getItem(k) } catch { /* */ }
    if (cur == null) {
      if (!safeSetItem(k, v, ls)) continue          // no room: the unclaimed copy stays, never dropped
      moved = true
    }
    try { ls.removeItem(vaultKey(UNCLAIMED, k)) } catch { /* */ }
  }
  return moved
}
