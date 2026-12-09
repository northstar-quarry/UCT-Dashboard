// app/src/lib/boardSnapshot.js
//
// ─── ⭐ (2026-11-29, chart speed: REPEAT-VISIT INSTANT OPEN, step 1) THE BOARD AS THIS DEVICE LAST SAW IT STORED ─────────
//
// A member returning to /charts on the same device waited for the preferences answer before the board could render
// anything: AuthGuard holds every page until /api/auth/me answers, and the board then sat on an empty grid until
// /api/auth/preferences landed. This record lets the board's FIRST frame be the member's last board, in that window.
//
//   localStorage `uct.boardSnapshot.v1` = { v, userId, rev, at, prefs: { <board pref key>: <stored string> } }
//
// Rules, each one load-bearing:
//  * ⛔ ONE MEMBER. The record names the /me member it was written for. It is read only for that member (the boot /me's,
//    `prefsUser()`), only while this browser holds the signed-in mark (`uct.signedIn.v1`), and only when younger than
//    BOARD_SNAPSHOT_MAX_AGE_MS. A /me naming anyone else, or nobody, DELETES it (`reconcileBoardSnapshot`), and so do
//    sign-out and `setSignedInHint(false)`. A member change inside the page disarms it and deletes it.
//  * ⛔ PROVISIONAL, NEVER A SOURCE OF WRITES. What is armed here is served by usePreferences only while its cache holds
//    NOTHING (`provisionalBoardPrefs`), and every setPref in that window is refused (usePreferences). The board treats a
//    first frame seeded from it as "preferences still loading" until the server's answer is adopted (ChartsWorkspace).
//  * WRITTEN FROM THE SERVER'S COPY ONLY: the workspace writes the record from the preferences CACHE (what the server
//    holds, plus this tab's own writes), after its writes settle, never from what is on screen and never from a record.
//  * `rev` = the workspace document version this tab last saw (lib/workspaceDoc) and the active template's id. When the
//    answer that lands has the same rev and the same board, the board is ADOPTED IN PLACE (no switch, no geometry
//    change); otherwise the server's board replaces it in ONE switch.
//  * OFF BY DEFAULT (the lead arms it after review and an A/B): localStorage `uct.boardSnapshot` = '1', or
//    VITE_BOARD_SNAPSHOT=1 at build time. Off, nothing is read, armed or written; deletion runs either way.

import { prefsUser, onPrefsUserChange } from './prefsSession'

export const BOARD_SNAPSHOT_KEY = 'uct.boardSnapshot.v1'
export const BOARD_SNAPSHOT_FLAG_KEY = 'uct.boardSnapshot'
// ⛔ (review of #3357, b) never older than the session it was written in could be: the session cookie lives
// SESSION_COOKIE_MAX_AGE_MS (api/routers/auth.py `max_age=30 * 24 * 60 * 60`, auth_service SESSION_TTL_DAYS = 30)
export const SESSION_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const BOARD_SNAPSHOT_MAX_AGE_MS = Math.min(7 * 24 * 60 * 60 * 1000, SESSION_COOKIE_MAX_AGE_MS)
// the mark AuthContext writes (lib/bootFetch.js SIGNED_IN_HINT; restated as a literal so this leaf imports no boot module)
const SIGNED_IN_MARK = 'uct.signedIn.v1'
// a record past this is not written (localStorage is shared with every other cache of the page)
export const BOARD_SNAPSHOT_MAX_BYTES = 512 * 1024
// the account chart settings are kept whole up to this size, else only the keys the first frame's bars and look need
export const BOARD_SNAPSHOT_CHART_SETTINGS_MAX = 48 * 1024
const CHART_SETTINGS_SUBSET = ['extendedHoursShading', 'preset', 'theme', 'background', 'bgMode', 'bgGradient']

/** The preference keys the board's first frame reads (the board, its groups, its look) and nothing else. */
export const BOARD_SNAPSHOT_PREF_KEYS = Object.freeze([
  'charts_workspace_layout', 'charts_workspace_groups', 'charts_active_template',
  'charts_merged', 'charts_density', 'charts_theme', 'charts_default_chart_widget', 'chart_settings', 'theme',
])
const HELD_KEYS = new Set(BOARD_SNAPSHOT_PREF_KEYS)
/** Is `key` one the record stands in for (the only keys a provisional board refuses to write)? */
export function boardSnapshotHoldsKey(key) { return HELD_KEYS.has(key) }
/** The workspace's writers (ChartsWorkspace `setPrefRaw` / `setPrefMerged`): refuse `key` now? Only while the board is
 *  provisional, and only a key the record holds; any other key goes on to the hook, which holds it for the read. */
export function refusesWhileProvisional(provisional, key) { return !!provisional && boardSnapshotHoldsKey(key) }

function safeStorage() {
  try { return typeof window !== 'undefined' ? window.localStorage : null } catch { return null }
}

export function boardSnapshotEnabled(storage = safeStorage()) {
  try {
    const v = storage?.getItem(BOARD_SNAPSHOT_FLAG_KEY)
    if (v === '1') return true
    if (v === '0') return false
  } catch { /* storage off */ }
  try { return import.meta.env?.VITE_BOARD_SNAPSHOT === '1' } catch { return false }
}

const sameId = (a, b) => a != null && b != null && String(a) === String(b)

/** The record's revision tag: the document version (null = the store is dark) and the active template's id. Pure. */
export function boardSnapshotRev(docVersion, activeTemplateRaw) {
  let id = null
  try {
    const t = typeof activeTemplateRaw === 'string' ? JSON.parse(activeTemplateRaw) : activeTemplateRaw
    id = t && typeof t === 'object' && t.id != null ? String(t.id) : null
  } catch { id = null }
  return `${Number.isInteger(docVersion) ? docVersion : 'dark'}|${id ?? ''}`
}

let armed = null   // { user, rev, prefs } while the workspace's first frame is seeded from a record

export function clearBoardSnapshot(storage = safeStorage()) {
  armed = null
  try { storage?.removeItem(BOARD_SNAPSHOT_KEY) } catch { /* storage blocked */ }
}

function readRecord(storage) {
  let raw = null
  try { raw = storage?.getItem(BOARD_SNAPSHOT_KEY) } catch { return null }
  if (!raw) return null
  try {
    const r = JSON.parse(raw)
    return r && typeof r === 'object' ? r : null
  } catch { return null }
}

/** The record for `user`, or null. A record that may not be shown to `user` (another member's, signed out, too old,
 *  unreadable) is DELETED here, not merely skipped. */
export function readBoardSnapshot({ user = prefsUser(), storage = safeStorage(), now = Date.now() } = {}) {
  const r = readRecord(storage)
  if (!r) {
    // none, or one that cannot be read (that one goes)
    try { if (storage?.getItem(BOARD_SNAPSHOT_KEY)) storage.removeItem(BOARD_SNAPSHOT_KEY) } catch { /* storage blocked */ }
    return null
  }
  let mark = null
  try { mark = storage?.getItem(SIGNED_IN_MARK) } catch { mark = null }
  const fresh = Number.isFinite(r.at) && now - r.at >= 0 && now - r.at < BOARD_SNAPSHOT_MAX_AGE_MS
  const prefs = r.prefs && typeof r.prefs === 'object' ? r.prefs : null
  if (mark !== '1' || !sameId(r.userId, user) || !fresh || r.v !== 1 || !prefs || typeof prefs.charts_workspace_layout !== 'string') {
    clearBoardSnapshot(storage)
    return null
  }
  return r
}

/** ChartsWorkspace's first render, before it reads the preferences: arm the record for the member the page holds, so
 *  usePreferences serves it while its cache is empty. Returns the armed record ({ user, rev, prefs }) or null. */
export function armBoardSnapshot({ user = prefsUser(), storage = safeStorage(), now = Date.now() } = {}) {
  armed = null
  listenOnce()
  if (user == null || !boardSnapshotEnabled(storage)) return null
  const r = readBoardSnapshot({ user, storage, now })
  if (!r) return null
  const prefs = {}
  for (const k of BOARD_SNAPSHOT_PREF_KEYS) if (typeof r.prefs[k] === 'string') prefs[k] = r.prefs[k]
  armed = Object.freeze({ user: r.userId, rev: typeof r.rev === 'string' ? r.rev : null, prefs: Object.freeze(prefs) })
  return armed
}

/** usePreferences, while its cache is empty: the armed board prefs, only for the member the page holds now, and only
 *  while this browser still holds the signed-in mark (cleared for any reason: the record goes). */
export function provisionalBoardPrefs() {
  const a = armed
  if (!a) return null
  if (!sameId(a.user, prefsUser())) return null
  if (!markSet(safeStorage())) { clearBoardSnapshot(); return null }
  return a.prefs
}

function markSet(storage) {
  try { return storage?.getItem(SIGNED_IN_MARK) === '1' } catch { return false }
}

/** The armed record (diagnostics and the workspace's adopt-or-replace). */
export function armedBoardSnapshot() { return armed }

/** The workspace, once the server's board is adopted: the record has done its job for this page. */
export function disarmBoardSnapshot() { armed = null }

function chartSettingsForRecord(raw) {
  if (typeof raw !== 'string') return undefined
  if (raw.length <= BOARD_SNAPSHOT_CHART_SETTINGS_MAX) return raw
  try {
    const cs = JSON.parse(raw)
    if (!cs || typeof cs !== 'object') return undefined
    const sub = {}
    for (const k of CHART_SETTINGS_SUBSET) if (cs[k] !== undefined) sub[k] = cs[k]
    return JSON.stringify(sub)
  } catch { return undefined }
}

/** The workspace, when its board has settled on the SERVER's copy: write the record for `user` from `prefs` (the
 *  preferences cache, never the board on screen). Returns whether it was written. */
export function writeBoardSnapshot({ user, prefs, docVersion = null, storage = safeStorage(), now = Date.now() } = {}) {
  if (user == null || !prefs || typeof prefs !== 'object') return false
  if (!boardSnapshotEnabled(storage)) return false
  listenOnce()
  if (!markSet(storage)) { clearBoardSnapshot(storage); return false }   // never written without the signed-in mark
  if (!sameId(user, prefsUser())) return false            // written only for the member the page holds now
  if (typeof prefs.charts_workspace_layout !== 'string') { clearBoardSnapshot(storage); return false }
  const out = {}
  for (const k of BOARD_SNAPSHOT_PREF_KEYS) {
    const v = k === 'chart_settings' ? chartSettingsForRecord(prefs[k]) : prefs[k]
    if (typeof v === 'string') out[k] = v
  }
  const rec = { v: 1, userId: user, rev: boardSnapshotRev(docVersion, prefs.charts_active_template), at: now, prefs: out }
  let s
  try { s = JSON.stringify(rec) } catch { return false }
  if (s.length > BOARD_SNAPSHOT_MAX_BYTES) { clearBoardSnapshot(storage); return false }
  try { storage?.setItem(BOARD_SNAPSHOT_KEY, s); return true } catch { return false }
}

/** AuthContext, on every definitive /me answer: a record that is not this member's goes. `id` null = signed out. */
export function reconcileBoardSnapshot(id, storage = safeStorage()) {
  if (id == null) { clearBoardSnapshot(storage); return }
  const r = readRecord(storage)
  if (r && !sameId(r.userId, id)) clearBoardSnapshot(storage)
  if (armed && !sameId(armed.user, id)) armed = null
}

// a member change inside the page (another tab signed in as someone else, a sign-out without a reload): the record is
// disarmed, and deleted unless it is the new member's; and another tab clearing the signed-in mark (or the whole storage)
// deletes it. ⛔ (review of #3357, 3) REGISTERED LAZILY, on the first arm or write: a module-load registration made this
// leaf (reached through usePreferences) a load-time registration of every graph that imports it, the member door's
// worker graph included (memberDoorWorkerGraph.test.js, 5).
let listening = false
function listenOnce() {
  if (listening) return
  listening = true
  onPrefsUserChange((next, prev) => {
    if (prev === undefined) return
    reconcileBoardSnapshot(next)
  })
  try {
    window.addEventListener('storage', (e) => {
      if (e.key === null || (e.key === SIGNED_IN_MARK && e.newValue !== '1')) clearBoardSnapshot()
    })
  } catch { /* no window */ }
}

/** Tests only. */
export function __resetBoardSnapshotForTests() { armed = null }
