import useSWR, { mutate as mutateGlobal, useSWRConfig } from 'swr'
import { createCacheHelper, SWRGlobalState } from 'swr/_internal'
import { merge3, parseJsonPref, jsonEqual } from '../lib/jsonMerge3'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { resolveThemePrefs, useDeviceIsLight, SYSTEM_THEME } from '../lib/theme/systemTheme'
import { mergeSettingsOverride } from '../components/chart/instanceShape'
import { noteWorkspaceDocResponse, noteWorkspaceDocVersion } from '../lib/workspaceDoc'
import { emitWorkspaceConflict, emitWorkspaceAdopt, setBoardCommittedHandler, setBoardSeedHandlers, emitPreferenceSaveFailed } from '../lib/workspaceConflict'
import { boardReplacedElsewhere } from '../lib/boardRebase'
import { onPrefsUserChange, prefsUser, beginPrefsOp } from '../lib/prefsSession'
import { takeBootPreferences } from '../lib/bootFetch'
import { startBootChartBars } from '../lib/bootChartBars'
import { provisionalBoardPrefs, boardSnapshotHoldsKey } from '../lib/boardSnapshot'

export { onWorkspaceConflict, onWorkspaceAdopt } from '../lib/workspaceConflict'

// ─── ONE MEMBER PER OPERATION ────────────────────────────────────────────────
//
// ⛔⛔ EVERY ASYNC BOUNDARY IN THIS MODULE CHECKS THAT THE MEMBER IS STILL THE ONE IT STARTED FOR.
// Sign-out is not a reload; the member can change between any two steps of a read, a write, a
// refresh, a re-read timer or a cache merge, and each time one step ran for the next member it put
// the previous member's data in the next member's cache or account (four reviews in a row found
// another door). So an operation begins with `beginPrefsOp()`, and after EVERY `await`, inside
// EVERY `.then`/`.catch` callback, every timer callback and every SWR cache updater, the first
// thing it does is `if (op.stale()) …` — before any side effect. `usePreferences.asyncBoundaries
// .test.js` parses this file and fails on a boundary that does not, unless it is listed there with
// a reason.
let _prefsUser          // undefined = not yet known (the first answer of /api/auth/me)
// The session generation and `beginPrefsOp` live in lib/prefsSession.js (one authority for "is
// this still the member it began for"); re-exported here for the hook's callers.
export { beginPrefsOp }

// TERM-021 read-new: every preferences response says whether the versioned workspace
// document is armed (the `X-Workspace-Doc` header, absent while dark). Recording it here
// costs nothing — no request, and the body is read exactly as before.
//
// Whether the last read of the preferences answered. A refused read (a 502 during a pod swap) is served as `{}`
// below, so every consumer sees the defaults, and that is right for a consumer that only READS. A consumer that
// merges a WRITE onto the cached value is not served by it: it would be merging onto nothing, and its write would
// replace whatever the server holds with defaults. The hook returns this as `readFailed` so such a writer can
// refuse (P4a m1: the page-layout editor). null = no read has answered yet.
let _lastReadOk = null
const readFailedOnce = () => { _lastReadOk = false }
// The read in flight, if any. A MERGING write issued before the first read has answered waits on it
// (setPrefMerged, below): merging onto a cache that holds nothing yet builds the whole value from
// an empty base, and posting THAT replaces every field the server holds that the writer did not
// name. Measured 2026-10-28: a focus write fired while the read was in flight posted {A:'ENPH'}
// and would have erased the member's comparison slots B/C/D.
let _inflightRead = null

// ─── A READ NEVER UNDOES A NEWER LOCAL WRITE (2026-11-27, the live sweep's S3b) ──────────────────────
//
// Measured on production: a preferences read that began before a dock switch answered after it, and
// `refreshPreferences` put its answer into the cache whole, so the switch's new `charts_active_template`
// (merged into the cache at the click) went back to the OLD pointer under the NEW board, and the dock's
// auto-save then wrote the new board into the old layout's row (fixed at the save by #2926). SWR drops
// a hook read that a mutation overtook, but `refreshPreferences` is a mutation itself, and a later
// mutation with older data wins.
//
// So every local write of a key (setPref's optimistic value, setPrefMerged's, a merge into the cache)
// is noted with a sequence number, and a read lands with the keys written AFTER it began, or still
// unconfirmed, laid over its answer:
//   * `seq`: when the cache took the value. A read that began before it cannot hold it.
//   * `open`: the write that carries it to the server has not answered yet (setPref / setPrefMerged's
//     POST; a merge the caller marks `pending`, such as the workspace's one-write board apply, until
//     it calls `settlePreferenceWrites`). An open write holds over ANY read, for at most
//     LOCAL_WRITE_HOLD_MS (a write that never answers cannot pin a value for the session).
//   * `settled`: when it answered. A read that began after that holds the server's answer, refused
//     or not, and the note is forgotten when such a read lands.
// The server stays the authority: nothing here is posted, and a value is held only against reads
// that cannot have seen it.
//   ⚠️ (review of #2928, L3) A landed read is TAGGED as the server's base even when it carries this
// tab's own unconfirmed values laid over it, so a later setPrefMerged merges onto them (sequential
// edits compose, as on screen); if the earlier write then fails, the merge re-sends its part. Here
// "server base" means the server's answer with this tab's newer writes over it, not exactly what
// the server holds.
const LOCAL_WRITE_HOLD_MS = 30000
let _writeSeq = 0
const _localWrites = new Map()   // key -> { seq, value, open, at, settled }
function noteLocalWrite(key, value, { open = false } = {}) {
  _writeSeq += 1
  _localWrites.set(key, { seq: _writeSeq, value, open, at: Date.now(), settled: open ? null : _writeSeq })
  return _writeSeq
}
/** The write of `key` noted as `seq` answered (a newer write of the key keeps its own state). `ok` + `op`: it was
 *  confirmed for this member. (Review of #2928, L2) Confirmed after its hold expired, a read may already have put the
 *  old value back: the confirmed value goes back into the cache. */
function settleLocalWrite(key, seq, { ok = false, op = null } = {}) {
  const w = _localWrites.get(key)
  if (!w || w.seq !== seq || !w.open) return
  const expired = Date.now() - w.at >= LOCAL_WRITE_HOLD_MS
  _writeSeq += 1
  w.open = false
  w.settled = _writeSeq
  if (!expired || !ok || !op) return
  const value = w.value
  mutateGlobal(PREFS_URL, (prev) => {
    if (op.stale()) return prev
    if (!prev || typeof prev !== 'object' || prev[key] === value) return prev
    return derive(prev, value === undefined ? (() => { const n = { ...prev }; delete n[key]; return n })() : { ...prev, [key]: value })
  }, { revalidate: false })
  // (review of #2929) and a read that begins now: what the server holds after this write (another tab's or device's
  // newer value included) lands at once, not at the next 5-minute read (the board apply re-reads the same way)
  if (op.stale()) return
  mutateGlobal(PREFS_URL)
}
/** The write a caller merged with `{ pending: true }` reached the server, or was given up: settle it. */
export function settlePreferenceWrites(keys) {
  for (const k of keys || []) {
    const w = _localWrites.get(k)
    if (w && w.open) settleLocalWrite(k, w.seq)
  }
}
/** A read that began at `startSeq` lands: the keys it cannot have seen keep their local value, and the
 *  notes it does cover are forgotten. Returns the answer to cache (the same object when nothing holds). */
function landRead(data, startSeq) {
  if (!data || typeof data !== 'object' || !_localWrites.size) return data
  const now = Date.now()
  let out = null
  for (const [k, w] of _localWrites) {
    const openHold = w.open && now - w.at < LOCAL_WRITE_HOLD_MS
    if (openHold || w.seq > startSeq || (w.settled != null && w.settled > startSeq)) {
      if (!out) out = { ...data }
      if (w.value === undefined) delete out[k]
      else out[k] = w.value
    } else if (!w.open) {
      _localWrites.delete(k)
    }
  }
  return out || data
}

// ─── Where the cached value CAME FROM ────────────────────────────────────────
//
// ⛔⛔ "A read succeeded" is not "the cache holds that read's answer". A setPref during the FIRST
// read writes an optimistic `{...DEFAULTS, key}` into an empty cache, and SWR then DISCARDS the
// read's answer (a mutation started after the request) — while the fetcher has already recorded
// the read as good. A merge onto that cache is a merge onto DEFAULTS + one key, and posting it
// erased B/C/D (reproduced in review: POSTs [default_chart_tf:'W', groups:{"A":"AMD"}]).
// So every object the cache holds is TAGGED by origin: the fetcher's answer, `refreshPreferences`'
// answer, and anything derived from a tagged object by a write that merges onto it. A merge is
// posted only onto a tagged base. WeakSet: the tag dies with the object, and nothing else is
// keyed on it.
const _serverBased = new WeakSet()
const tagServer = (obj) => { if (obj && typeof obj === 'object') _serverBased.add(obj); return obj }
/** `next`, derived from `prev`, inherits prev's origin. */
const derive = (prev, next) => { if (prev && _serverBased.has(prev)) _serverBased.add(next); return next }
// ⛔ AND SWR CAN KEEP THE OLD OBJECT. When a good read's answer is deep-equal to what the cache
// holds (a new member: a refused first read served `{}`, then the server's own `{}`), SWR 2.4 keeps
// the cached object (`compare(cacheData, newData) ? cacheData : newData`), so the tag on the answer
// never reaches the cache. An untagged cache read as "no server base", re-scheduled the re-read,
// and the fetcher's reset of the attempt count made that run forever (review: 601 GETs in ten
// minutes). So the last good answer is kept, and a cached object EQUAL to it is the server's value
// and is tagged on sight.
let _lastGoodAnswer = null
const _stableKey = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
// (2026-11-29, the m1 flip profile: 1.6 ms of JSON.stringify per press) the last good answer's key, made once per answer
// (the answer object is the server's JSON, replaced, never changed in place)
let _lastGoodKeyOf = null
let _lastGoodKey = ''
const _lastGoodKeyNow = () => {
  if (_lastGoodKeyOf !== _lastGoodAnswer) { _lastGoodKeyOf = _lastGoodAnswer; _lastGoodKey = _lastGoodAnswer ? _stableKey(_lastGoodAnswer) : '' }
  return _lastGoodKey
}
const isServerBased = (obj) => {
  if (!obj || typeof obj !== 'object') return false
  if (_serverBased.has(obj)) return true
  if (_lastGoodAnswer && _stableKey(obj) === _lastGoodKeyNow()) { _serverBased.add(obj); return true }
  return false
}

// ─── Re-reading after a read that did not produce the server's value ─────────
//
// A refused read (a 5xx is served as `{}`, so SWR sees success and never retries), or a cache whose
// answer was discarded (above), leaves the session without a base. Every merge would then stay
// local for good, silently. So the hook schedules a bounded re-read — 1 s, doubling, capped at
// REREAD_CAP_MS, at most REREAD_MAX_ATTEMPTS in a row — and merges refused meanwhile are kept and
// RE-APPLIED onto the real base once a good read lands (each updater runs again on the server's
// value, so nothing is merged onto a guess). A good read resets the series.
//
// ⛔ THE SERIES PROVABLY ENDS. The attempt count resets ONLY when the cache is seen to hold the
// server's value (never merely because some read answered 200), and a session ceiling
// (REREAD_SESSION_MAX) caps the total however often that happens; both reset only with the member.
const REREAD_BASE_MS = 1000
const REREAD_CAP_MS = 30000
const REREAD_MAX_ATTEMPTS = 8
const REREAD_SESSION_MAX = 24
let _rereadTimer = null
let _rereadAttempts = 0
let _rereadTotal = 0
// Refused merges waiting for the server's base: { key, user, run }. `user` is the member the merge
// was made for; one made for another member is DROPPED at replay, never posted (defence in depth
// behind `setPreferencesUser`, which clears the list on any change of member).
const _pendingMerges = []
function flushPendingMerges() {
  if (!_pendingMerges.length) return
  const replay = _pendingMerges.splice(0)
  for (const m of replay) if (!m.op.stale() && m.op.user === prefsUser()) m.run()
}
// ─── NO WRITE BEFORE THE FIRST READ (Lane O2, 2026-12-20) ──────────────────────
//
// ⛔⛔ Every overwrite-the-account bug Lane M closed (#5557: the drill board, the volume-scan lists, the tracings, the
// linked ticker) had one root: `setPref` POSTed before the member's preferences had been READ. A value a component
// built from its DEFAULTS (nothing read yet, or a refused read served as `{}`) then replaced what the account held.
// Lane M fixed each call site; this makes the class impossible at the door every one of them went through:
//   * A `setPref` while no read has answered for this member (`_lastReadOk !== true`) waits for the read in flight;
//     still none (refused, offline, not yet asked) ⇒ the write is HELD: shown in this tab, NOT sent, `false` returned,
//     and a bounded re-read is scheduled (fail closed, with a retry).
//   * When a good read lands, a held write is sent ONLY onto an EMPTY server value. A non-empty server value stands:
//     a write made before anything was read cannot be told apart from one built on defaults, and the account wins.
//   * Newest held write per key; dropped on a change of member (`resetPreferencesState`), never replayed for another.
// setPrefMerged already waits for the read and merges onto it (it never posts onto an unread base).
const _heldWrites = new Map()   // key -> { op, run }
const _emptyServerValue = (v) => v === undefined || v === null || v === ''
function flushHeldWrites() {
  if (!_heldWrites.size || _lastReadOk !== true) return
  const server = _lastGoodAnswer && typeof _lastGoodAnswer === 'object' ? _lastGoodAnswer : {}
  const held = [..._heldWrites]
  _heldWrites.clear()
  for (const [key, w] of held) {
    if (w.op.stale() || w.op.user !== prefsUser()) continue
    if (_emptyServerValue(server[key])) w.run()
  }
}

/** A confirmed write of `key` is newer than any merge still waiting for it: the replay must not undo it. */
function dropPendingFor(key) {
  for (let i = _pendingMerges.length - 1; i >= 0; i -= 1) if (_pendingMerges[i].key === key) _pendingMerges.splice(i, 1)
}
function scheduleReread(revalidate) {
  if (_rereadTimer || _rereadAttempts >= REREAD_MAX_ATTEMPTS || _rereadTotal >= REREAD_SESSION_MAX) return
  const delay = Math.min(REREAD_CAP_MS, REREAD_BASE_MS * 2 ** _rereadAttempts)
  _rereadAttempts += 1
  _rereadTotal += 1
  const op = beginPrefsOp()
  _rereadTimer = setTimeout(() => {
    if (op.stale()) return
    _rereadTimer = null
    // A refused re-read answers `{}` again, which SWR may treat as "no change" and not re-render
    // for, so the series is chained here rather than left to the effect: still no server base
    // after this read ⇒ the next, longer, wait.
    let p
    try { p = revalidate() } catch { p = null }
    Promise.resolve(p).then(
      (d) => {
        if (op.stale()) return
        if (isServerBased(d)) { noteServerBase(); flushPendingMerges(); flushHeldWrites() } else scheduleReread(revalidate)
      },
      () => {
        if (op.stale()) return
        scheduleReread(revalidate)
      },
    )
  }, delay)
}
/** The cache was SEEN holding the server's value: the series is over, and may start afresh later. */
function noteServerBase() {
  _rereadAttempts = 0
  if (_rereadTimer) { clearTimeout(_rereadTimer); _rereadTimer = null }
}

const fetcher = url => {
  // A read that answers after the member changed is about the PREVIOUS member: none of its side
  // effects (revision baseline, read-ok flag, last good answer) may land, and what it returns is an
  // untagged `{}` — SWR discards it anyway (the member change mutated the key after it started),
  // and if it ever did not, an untagged object can never be merged onto or posted.
  const op = beginPrefsOp()
  let startSeq = _writeSeq   // the local writes this read cannot hold (landRead)
  // The first read takes the request main.jsx started as the page loaded (lib/bootFetch.js), and only
  // when the boot sign-in check named THIS member; anything else, or a failed boot request, fetches.
  const boot = url === PREFS_URL ? takeBootPreferences(prefsUser()) : null
  // (review of #2928, L1) the boot request began at page load, before any write this module noted
  if (boot) startSeq = 0
  // (A member change meanwhile: the next step drops whatever this hands it; no second request for it.)
  const p = (boot ? boot.then(r => { if (op.stale()) return r; return r || fetch(url) }) : fetch(url)).then(
    r => {
      if (op.stale()) return {}
      noteWorkspaceDocResponse(r); noteRevision(r, false)
      if (!r.ok) { readFailedOnce(); return {} }
      return r.json().then(j => {
        if (op.stale()) return {}
        _lastReadOk = true
        if (j && typeof j === 'object') _lastGoodAnswer = j
        // (review-6508 #2) the server answers again: a held board's re-read goes now, not at its next backoff step
        if (_adopting.size) { if (_adoptTimer) { clearTimeout(_adoptTimer); _adoptTimer = null } adoptReread(0) }
        if (!_baseTaken && _revBaseline !== null && j && typeof j === 'object') takeBaseValues(j)
        // (2026-11-29, the cold first open) the document's first read names the board: its first chart's bars leave now,
        // before the /charts module graph and the board's render (lib/bootChartBars.js; only the first call does anything)
        if (j && typeof j === 'object') startBootChartBars(j, { user: op.user })
        return tagServer(landRead(j, startSeq))
      }, err => {
        if (op.stale()) throw err
        readFailedOnce(); throw err
      })
    },
    err => {
      if (op.stale()) throw err
      readFailedOnce(); throw err
    },
  )
  _inflightRead = p
  const clear = () => { if (_inflightRead === p) _inflightRead = null }
  p.then(clear, clear)
  return p
}

const DEFAULTS = {
  default_chart_tf: 'D',
  // OLED Black is the app-wide default theme for anyone who hasn't picked one in
  // Settings. setPref only ever persists an EXPLICIT choice, so users who chose a
  // theme (incl. Midnight) keep theirs; everyone else now loads on OLED.
  theme: 'oled',
}

const PREFS_URL = '/api/auth/preferences'
// Notebook widgets Task 16: a slash capture reads the preferences the way this hook serves them
// (DEFAULTS underneath), outside React. One authority for the URL and the defaults.
export { DEFAULTS as PREFERENCE_DEFAULTS, PREFS_URL }

/** The one pref whose value is a structured document several writers edit at
 *  once, and therefore the one that gets a merge rule of its own below. */
const CHART_SETTINGS_KEY = 'chart_settings'

// Preferences are stored server-side as TEXT. Reads can therefore come back as
// a JSON string (the normal case) OR — from the optimistic cache below — as an
// already-parsed object/array. Parse defensively and fall back on bad input.
export function parsePref(raw, fallback) {
  if (raw == null) return fallback
  if (typeof raw !== 'string') return raw
  try { return JSON.parse(raw) } catch { return fallback }
}

// ─── Per-key write queue ─────────────────────────────────────────────────────
//
// MODULE-level, not per-hook, and that is the whole point: sixteen grid cells
// call `usePreferences()` sixteen times, so a ref inside the hook would give
// each writer its own queue and serialise nothing. The SWR cache these writers
// share is module-global too, so the queue that guards it has to live at the
// same scope.
//
// It exists because merging atomically is only half the fix. Two POSTs in
// flight at once can be delivered in either order, and the server keeps
// whichever ARRIVES last — which may be the earlier, smaller blob, undoing the
// merge that had just been computed correctly. One request per key at a time
// makes arrival order equal merge order.
const _writeChains = new Map()

// ─── Revision safety ─────────────────────────────────────────────────────────
//
// ⛔ The workspace (the board, the open-layout pointer, every Charts setting) is one shared
// per-member preference set, and a tab never re-reads it after it loads. An older tab — or
// another device — saving its copy would silently overwrite newer work. While the server's
// versioned workspace document is armed, every write names the document version at which THIS
// tab last read or wrote that key (`base_version`), and the server commits it only if the key is
// unchanged since then (`api/services/workspace_doc_store.write_pref_checked`); otherwise 409 and
// nothing is written.
//
// The revision comes from the server only — the `v=` in `X-Workspace-Doc` on a read, the
// `version` in a write's answer — never fabricated here. It advances only on a confirmed write.
//
// ⭐ A BACKGROUND RE-READ DOES NOT ADVANCE IT. The Charts board is hydrated ONCE from the first
// read; a later SWR refetch refreshes the cache, not the board on screen. Advancing the
// revision then would let the board, built from the OLD values, be saved over newer ones. Only
// `refreshPreferences()` — an explicit "take the server's state", after which its callers
// re-seed the board — adopts the newer revision. ⛔ Not every caller re-seeds (review-6522 R3-3, "Q5"): for the
// board's one-shot keys only the keys the board then re-seeds from the answer move (`_seedHolders` below).
let _revBaseline = null            // the document version this tab loaded at; null = store dark
const _keyRev = new Map()          // key -> version of this tab's last confirmed write of it
const _conflicted = new Set()      // keys refused as stale: no further writes until a reload

// ─── ⭐⭐ (owner, 2026-11-29: "changes don't stick" with the desktop app and a browser open) — A REFUSED SAVE IS
// RE-APPLIED, NOT LOST ──────────────────────────────────────────────────────────────────────────────────────────
// Every Charts setting (a chart's indicators, Fred RS's inputs, its scale pin) lives in ONE key, the board
// (`charts_workspace_layout`), and the desktop app rewrites that key on every symbol switch. So with both open, the
// window that did not save last was refused on EVERY later change (the 409 below), and nothing it did stuck.
// Now a 409 on a key this window READ is answered by re-reading the server's copy and saving
// `merge3(what this window started from, what it holds now, what the server holds)`: every change the other window
// made is kept, and so is every change made here (this window's newest action wins where both changed one value).
// After that the two copies differ, so EVERY later save of the key is re-applied onto the server's copy the same way
// (`_serverVals`), never sent whole (a whole send would undo the other window's changes). The refuse-and-tell
// behaviour stays for what cannot be merged: a key this window never read, an out-of-date page
// (`workspace_revision_required`), a re-read that fails, or three refusals in a row.
const _baseVals = new Map()        // key -> serialized value this window's state was built from (its read, then its writes)
let _baseTaken = false             // the first read's values are recorded once (a background re-read does not move them)
const _serverVals = new Map()      // key -> serialized value the server holds after this window's last MERGED save
// ─── ⛔⛔ (review-6522 R3-3, "Q5") A REFRESH THAT DOES NOT REDRAW THE BOARD DOES NOT MOVE THE BOARD'S BASE ───────────────
// A key's base (`_baseVals`, with its `_serverVals` copy and its revision) is ONE thing: the value, and the version,
// that what this window SHOWS for the key was built from. For a key the screen reads from the cache, that is every
// read that lands. The Charts board is different: it seeds its layout, its origin pointer and its linked symbols ONCE
// (`noteBoardSeeded`) and holds its own copy. So a refresh NEVER moves a held key's base by itself: it keeps the key's
// base, server copy and revision exactly as they were and remembers its answer (`_deferredBase`). The base moves to
// that answer only for the keys the board then RE-SEEDS from it — re-seeding is seeding: the board says
// `noteBoardSeeded` with the values it drew, and a value equal to the remembered answer takes it, with its revision.
// (review-6531 F1) so the keys are named by what the board actually redrew, not by the caller's intent: the refused
// apply redraws the layout and its pointer but not the linked symbols, so the symbols keep their base; a restore or an
// adopt whose answer has no readable board or groups moves nothing it did not draw. Any refresh nobody re-seeds from —
// UCT Agent's digest, the journal layout editor and adopt sheet, the re-read after this window's own apply — moves
// none of them. The board's next save then names the OLD revision, a change made elsewhere meanwhile answers 409, and
// the one reconciler there is (`rebaseRefused`: the three-way merge, or the adopt of a replaced board) keeps it.
// Before this, such a refresh moved the base under a board that never redrew, and the next ordinary save (or a
// resend's rebase) read the other window's widgets as deleted here and dropped them.
const _seedHolders = new Map()     // holder (one mounted board) -> Set of keys it seeded once and holds its own copy of
// key -> { ser, rev }: the answer of a refresh that left a held key's base behind. It becomes the base only when a board
// seeds from exactly that value (`noteBoardSeeded`: a re-seed from the answer, or a remount); anything else that moves
// the base forgets it.
const _deferredBase = new Map()
// ⛔⛔ (review-6531 R2-1) A HOLD WITHOUT A BOARD MUST NEVER FREEZE A BASE. With no board on screen nothing re-seeds, so a
// held layout's base and revision would stay frozen, and once the board was replaced elsewhere every cache-driven
// layout write (a popup's settings) went to Version History, silently, until a reload. So a hold ends whenever its board
// does: `releaseBoardSeeds` (the board's unmount, and the route keep's `dispose` for a board dropped while hidden),
// `resetPreferencesState` (sign-out, member change), and — belt and braces — a holder whose `isAlive()` says its board
// is gone is dropped the next time a hold is consulted. A key no board holds any more is the cache's again: the answer a
// refresh deferred for it becomes its base then (`settleUnheld`), unless a write of the key is still on its way (that
// write names the old revision; its 409 merges, and its success moves the base).
const holderAlive = (h) => { try { return typeof h.isAlive !== 'function' || h.isAlive() !== false } catch { return true } }
function pruneDeadHolders() {
  for (const [h, keys] of [..._seedHolders]) if (!holderAlive(h)) { _seedHolders.delete(h); settleUnheld(keys) }
}
const seedHeld = (key) => { for (const keys of _seedHolders.values()) if (keys.has(key)) return true; return false }
const _openWrites = new Map()      // key -> writes of it queued or in flight (queueWrite)
/** Keys that no board holds any more: the answer a refresh deferred for each becomes its base (see above). */
function settleUnheld(keys) {
  for (const k of keys || []) {
    if (seedHeld(k)) continue
    const d = _deferredBase.get(k)
    if (!d) continue
    _deferredBase.delete(k)
    if ((_openWrites.get(k) || 0) > 0 || _failedWrites.has(k)) continue
    _baseVals.set(k, d.ser)
    _serverVals.delete(k)
    if (Number.isInteger(d.rev)) _keyRev.set(k, d.rev); else _keyRev.delete(k)
  }
}
const REBASE_TRIES = 3
// ─── (review-6504 #10) A BOARD REPLACED IN ANOTHER WINDOW IS ADOPTED, NOT MERGED INTO ──────────────────────────────────
// The merge above is right for an EDIT of the board this window started from. When the other window REPLACED the board
// (a template applied, a layout opened: lib/boardRebase.js), a per-widget merge grafts this window's old widgets onto
// the new board. Then this window keeps its refused board in Version History (`SUPERSEDE_URL`), sends nothing more of
// the key until it has re-read the server's copy (`_adopting`; `refreshPreferences` lifts it), and the Charts board
// re-seeds from that copy (`onWorkspaceAdopt`). A single window never gets a 409, so it never reaches any of this.
const BOARD_LAYOUT_KEY = 'charts_workspace_layout'
const BOARD_POINTER_KEY = 'charts_active_template'
const SUPERSEDE_URL = '/api/workspace/doc/supersede'
const _adopting = new Set()        // keys whose board was replaced elsewhere: no write until the server's copy is read
// (review-6508 #2) what this window tried to save WHILE held: never sent, but never silently dropped either — it goes
// to Version History once the server's copy has landed (`keepInHistory`), and `preferenceWritesOpen` counts it.
const _adoptHeld = new Map()       // key -> latest serialized value refused by the hold
let _adoptTimer = null             // the re-read that lifts the hold: retried with a bounded backoff until it lands
let _adoptAttempts = 0
let _adoptOp = null                // the member the hold is for: a re-read never runs for the next one
// (`let`, not `const`: `__setAdoptTimingForTests` shortens them; nothing else writes them)
let ADOPT_REREAD_BASE_MS = 1000
let ADOPT_REREAD_CAP_MS = 30000
// (review-6508 #3, #6; round 2 R2-2, R2-3) the refused boards still to reach Version History, oldest first. Each one
// queued is sent (a second adopt within the spacing window queues BEHIND the waiting one, never over it), at most
// KEEP_PER_KEY per key: past that the oldest waiting one is dropped AND reported. Sent at most once per
// SUPERSEDE_SPACING_MS (the server refuses faster with 429 + retry_after); a network/5xx failure is retried with a
// backoff capped at 30 s for KEEP_RETRY_WINDOW_MS (about a deploy's restart), then given up. Every entry is reported
// (`phase: 'kept'`): kept, or could not be kept.
const _keepQueue = []              // [{ key, value, base, op, tries, failingSince }]
const KEEP_PER_KEY = 3
let _keepInFlight = null           // the entry whose request is out (never dropped by the bound)
let _keepTimer = null
let _keepNextAt = 0
let SUPERSEDE_SPACING_MS = 10000
let KEEP_RETRY_WINDOW_MS = 5 * 60 * 1000
const serOf = (v) => (v === undefined ? undefined : typeof v === 'string' ? v : JSON.stringify(v))
/** Take `data` as this window's base. `keep` (key -> revision): held board keys this refresh does not re-seed. Their
 *  base, server copy and revision stay as they were; the answer is remembered in `_deferredBase` (`_seedHolders`). */
function takeBaseValues(data, keep = null) {
  const kept = []
  if (keep) for (const [k, rev] of keep) kept.push([k, _baseVals.get(k), _serverVals.get(k), rev])
  _baseVals.clear(); _serverVals.clear(); _deferredBase.clear()
  if (data && typeof data === 'object') for (const [k, v] of Object.entries(data)) _baseVals.set(k, serOf(v))
  for (const [k, base, server, rev] of kept) {
    _deferredBase.set(k, { ser: _baseVals.get(k), rev: _revBaseline })
    _baseVals.set(k, base)
    if (server !== undefined) _serverVals.set(k, server)
    _keyRev.set(k, rev)
  }
  _baseTaken = true
}
/** The value to send for `ours`, given what this window started from and what the server holds: JSON-shaped objects
 *  merge (`merge3`); anything else is a scalar and this window's newest value wins. */
function mergedSer(baseSer, oursSer, theirsSer) {
  const o = parseJsonPref(oursSer)
  const t = parseJsonPref(theirsSer)
  if (o === undefined || t === undefined || o === null || t === null || typeof o !== 'object' || typeof t !== 'object') return oursSer
  const b = baseSer === undefined ? undefined : parseJsonPref(baseSer)
  const m = merge3(b, o, t)
  return jsonEqual(m, o) ? oursSer : JSON.stringify(m)
}

function revisionOf(res) {
  let stamp = null
  try { stamp = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('X-Workspace-Doc') : null } catch { stamp = null }
  if (!stamp) return undefined                 // dark (or no header): send no revision
  const m = /\bv=(\d+)/.exec(stamp)
  if (m) return Number(m[1])
  if (/reason=absent/.test(stamp)) return 0    // no document yet: the server compares against its first copy
  return undefined
}

function noteRevision(res, adopt) {
  if (!res || !res.ok) return
  const v = revisionOf(res)
  if (adopt) {
    _revBaseline = v === undefined ? null : v
    _keyRev.clear()
  } else if (_revBaseline === null && v !== undefined) {
    _revBaseline = v
  }
}

// ─── Failed-write backoff ────────────────────────────────────────────────────
//
// ⛔⛔ A FAILED WRITE MUST NOT RE-FIRE ITSELF (rule H14). Measured 2026-10-28 in WebKit: the
// TickerPopup's focus write (`charts_workspace_groups`) against a failing endpoint sent 50 POSTs
// in ~18 s and never stopped. The cycle is not specific to that key: the throw path below reverts
// by re-reading the server, the re-read takes the optimistic value back out of the cache, `prefs`
// changes, and ANY `prefs`-keyed effect that writes a pref re-asserts its value — POST, fail,
// re-read, re-assert, entirely in microtasks, with nothing to slow it down.
//
// So the write path itself remembers, per key, the value whose POST last failed. Asking to save
// that SAME value again is answered without a request until its retry time, which doubles with
// each consecutive failure (RETRY_BASE_MS, 2x, 4x ... capped at RETRY_CAP_MS). A DIFFERENT value
// for the key is a new edit that supersedes the failed one and is sent at once; a confirmed write
// clears the record.
//
// ⭐ (review-6508 follow-up) A FAILED SAVE IS RESENT BY ITSELF, ON THE SAME CLOCK. Before this, a save
// that failed (a 5xx during a deploy, a dropped connection) reached the server only with the member's
// NEXT different edit of the key, so the last edit before closing the tab was lost. Now:
//   * one timer (hooks/prefsResend.js) resends the failed value when its retry time comes (2 s, 4 s … capped
//     at 30 s), for RESEND_WINDOW_MS (5 min) from its first failure. It exists only while a resendable
//     failure does: nothing failed ⇒ no timer, no request.
//   * a return to the page (`visibilitychange` to visible) or the network coming back (`online`) brings
//     the resend forward (RESUME_RESEND_DELAY_MS, so a phone has its network back), once more even after
//     the window is over.
//   * `pagehide` sends it one last time with a keepalive POST (cookies, no CSRF token here: the same
//     request as a normal save), within the browser's 64 KiB keepalive budget.
//   * ⛔ a resend is a normal save of the key: queued behind the key's other writes, sent by `postPref`
//     with the key's base revision, so a 409 takes the conflict path (re-apply, adopt, or refuse-and-tell)
//     and a board another window changed is never overwritten. It sends only the NEWEST value asked for
//     the key (`_lastQueued`); a newer edit supersedes it. A held key (`_adopting`) or a refused one
//     (`_conflicted`) is never resent.
//   * ⛔ only a network error, a 5xx or a 429 is resent (a 429 waits out its `retry_after`). Any other
//     4xx is a refusal a retry cannot change: never resent.
//   * once it will not be resent (window over, or refused), the member is told
//     (`emitPreferenceSaveFailed`), and the value still counts as not yet saved (`preferenceWritesOpen`).
// The H14 loop stays closed: a resend that fails touches no cache (it is not `setPref`), and its next
// try is at least RETRY_BASE_MS away, doubling.
//
// A 409 conflict is NOT recorded here: `_conflicted` already refuses every later write of the key
// without a request, per the revision design above.
//
// ⛔ AND A MEMBER'S OWN RETRY IS NEVER HELD. The loop this guards against re-asserts with NO
// input from anybody; a "Try again" button (AdoptLayoutSheet) or a second press of Save is a
// person asking again, and holding it answers "failed" without a request (that shipped in the
// first cut of this guard and broke LayoutLibrary's Try again). So every pointer, touch or click
// anywhere in the document advances `_inputSeq`, and an identical re-send is held only while
// no input has happened since that value's failure.
let RETRY_BASE_MS = 2000
let RETRY_CAP_MS = 30000
let RESEND_WINDOW_MS = 5 * 60 * 1000
let RESUME_RESEND_DELAY_MS = 400
const KEEPALIVE_BUDGET_BYTES = 60000   // the browser refuses keepalive bodies past 64 KiB in flight
// key -> { serialized, baseSer, failures, retryAt, inputSeq, op, firstFailedAt, retryable, givenUp, told, extraTry }
const _failedWrites = new Map()
const _lastQueued = new Map()      // key -> the newest serialized value a write was asked for (what a resend may send)
const _resendInFlight = new Set()  // keys whose resend is queued or out
let _inputSeq = 0
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const bump = () => { _inputSeq += 1 }
  // (no key listener: a keyboard press of a button arrives as a `click`, and raw key listeners go
  // through the shortcut registry — keyListenerCensus.test.js)
  for (const ev of ['pointerdown', 'touchstart', 'click']) {
    window.addEventListener(ev, bump, { capture: true, passive: true })
  }
  // (each does nothing at all while no write has failed)
  window.addEventListener('online', () => { bringResendsForward() })
  window.addEventListener('pagehide', () => { sendFailedWritesOnPagehide() })
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') bringResendsForward() })
  }
}

function backoffHolds(key, serialized) {
  const f = _failedWrites.get(key)
  if (!f) return false
  if (f.serialized !== serialized) { _failedWrites.delete(key); return false }   // superseded
  if (_inputSeq !== f.inputSeq) return false                                     // a person asked again
  return Date.now() < f.retryAt
}

/** The retry wait a 429 names (`detail.retry_after` seconds, or the `Retry-After` header), in ms; 0 when none. */
function retryAfterMs(res, detail) {
  let s = detail && Number(detail.retry_after)
  if (!Number.isFinite(s)) {
    try { s = Number(res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : NaN) } catch { s = NaN }
  }
  return Number.isFinite(s) && s > 0 ? s * 1000 : 0
}

/** `status`: the HTTP status, or 0 for a network error. `waitMs`: a 429's retry_after. */
function noteWriteFailed(key, serialized, op, { status = 0, waitMs = 0, sendSer = serialized } = {}) {
  const prev = _failedWrites.get(key)
  const same = !!prev && prev.serialized === serialized
  const failures = same ? prev.failures + 1 : 1
  const now = Date.now()
  const delay = Math.max(Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (failures - 1)), waitMs)
  // a network error, a 5xx or a 429 may succeed later; every other answer is a refusal a retry cannot change
  const retryable = status === 0 || status === 429 || status >= 500
  const firstFailedAt = same ? prev.firstFailedAt : now
  const givenUp = !retryable || now - firstFailedAt >= RESEND_WINDOW_MS
  const told = same && prev.told
  _failedWrites.set(key, {
    // `baseSer`: the base this value was built on (review-6522 #1): a resend is current only while the key still has it.
    // `sendSer`: what was sent for it (merged onto the server's copy in the merged-save state, review-6522 R2-5)
    serialized, baseSer: baseNow(key), sendSer, failures, retryAt: now + delay, inputSeq: _inputSeq, op,
    firstFailedAt, retryable, givenUp, told: told || givenUp, extraTry: false, waitUntil: waitMs ? now + waitMs : 0,
  })
  if (givenUp && !told) emitPreferenceSaveFailed({ key, phase: 'failed', retryable })
  scheduleResend()
}

/** A confirmed write of `key`: the failure record goes (and a member told it failed is told it is saved now). */
function clearFailedWrite(key) {
  const f = _failedWrites.get(key)
  if (!f) return
  _failedWrites.delete(key)
  if (f.told) emitPreferenceSaveFailed({ key, phase: 'saved' })
  scheduleResend()
}

/** ⛔ THE ONE authority for "is this failed value still this window's current intent for the key" — asked by the resend
 *  (postPref) and the pagehide send alike, never restated (review-6522 #1). null = current; else why not:
 *  'newer' (a newer value was asked for the key, or this window applied a board over it),
 *  'rebased' (the key's base moved since the value failed: a restore, a re-read of another window's board). A re-read
 *  that found nothing moved (a deploy) leaves the base as it was, so the value is still resent. */
function failureSuperseded(key, f) {
  if (!isNewestIntent(key, f.serialized)) return 'newer'
  if (baseNow(key) !== f.baseSer) return 'rebased'
  return null
}
/** Is `serialized` the newest value this window asked for the key (sent, queued, held, or applied)? */
const isNewestIntent = (key, serialized) => _lastQueued.get(key) === serialized
/** (review-6522 R2-5) the key's base as this window knows the SERVER holds it: after a merged save that is the merged
 *  copy (`_serverVals`), not this window's own value, so a re-read that finds that copy unchanged is not "rebased". */
const baseNow = (key) => (_serverVals.has(key) ? _serverVals.get(key) : _baseVals.get(key))

// ⭐ (2026-12-26, bytes.notebook_first_open) THE RESEND'S CLOCK IS ITS OWN CHUNK (hooks/prefsResend.js): the timer, the
// resend and bringing it forward run only once a save has failed, and every page loads this file before it renders. The
// records stay HERE (`_failedWrites`, `_resendInFlight`): the chunk is handed them, never a copy.
//   * WHEN IT LOADS: at idle after the first mount (`idleWarmResender`, so the tab fetches it while its hashed file still
//     exists: a deploy deletes the old build's chunks), at the session's first save (`warmResender`, in postPref) and at
//     any failure. A failure recorded before it is in waits, and the load's `schedule()` sends it on the same clock.
//   * ⛔ (review-6563 F1) A LOAD CAN FAIL FOR GOOD (a stale hash after a deploy answers 404) or for a moment (the deploy
//     window that failed the save). So: the pagehide keepalive send is NOT in the chunk (below, inline: a closing tab
//     sends its failed saves whatever the chunk did), and a failed load is retried on the resend's own backoff
//     (RETRY_BASE_MS doubling, capped at RETRY_CAP_MS) for as long as a failed save is recorded.
// Rails: usePreferences.resendLazy.test.jsx (a load that is slow), usePreferences.resendLoadFail.test.jsx (a load that
// fails), usePreferences.resendWarm.test.jsx (the idle load).
const RESEND_IO = {
  failed: _failedWrites, inFlight: _resendInFlight, conflicted: _conflicted, adopting: _adopting,
  queueWrite, postPref, isNewestIntent, mergeIntoPreferenceCache, serOf,
  lastGoodAnswer: () => _lastGoodAnswer,
  timing: () => ({ base: RETRY_BASE_MS, resume: RESUME_RESEND_DELAY_MS }),
  boardKeys: [BOARD_LAYOUT_KEY, BOARD_POINTER_KEY],
}
const importResender = () => import('./prefsResend')
let _importResenderForTests = null
let _resender = null
let _resenderLoad = null
let _loadRetryTimer = null
let _loadFailures = 0
let _warmTimer = null
let _warmUsers = 0      // (hooks mounted now: the idle load is the page's, not one component's)
let RESENDER_WARM_MS = 2000
/** The resend's chunk, loaded once (a failed load is asked again: offline, a deploy window, a build replaced). */
function loadResender() {
  if (_resender) return Promise.resolve(_resender)
  if (!_resenderLoad) {
    _resenderLoad = (_importResenderForTests || importResender)().then((m) => {
      _resender = m.createResender(RESEND_IO); _resenderLoad = null; _loadFailures = 0; return _resender
    }, (e) => { _resenderLoad = null; throw e })
  }
  return _resenderLoad
}
/** (postPref, and at idle) start the chunk's load; nothing waits for it. */
function warmResender() { if (!_resender && !_resenderLoad) loadResender().catch(() => {}) }
/** (the hook's first mount) load the chunk once the page is idle, off the first open's critical path. Returns the unmount:
 *  the last hook to leave takes a load still waiting with it (the next mount arms it again).
 *  ⛔ (2026-12-28) THE PAGE CAN BE GONE BEFORE ITS TIMER. A test file that ended inside the 2 s left this timer to a worker with no
 *  `window`: "window is not defined", unhandled, and a shard with every test green was marked red. */
function idleWarmResender() {
  if (typeof window === 'undefined') return undefined
  _warmUsers += 1
  if (!_warmTimer && !_resender) _warmTimer = setTimeout(() => {
    if (typeof window === 'undefined') return
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warmResender, { timeout: 5000 })
    else warmResender()
  }, RESENDER_WARM_MS)
  return () => {
    _warmUsers -= 1
    if (_warmUsers <= 0 && _warmTimer) { clearTimeout(_warmTimer); _warmTimer = null }
  }
}
/** The load failed: ask again on the resend's backoff (one timer). Only while a failed save is recorded: the one check is
 *  scheduleResend's, when the timer fires (rail LF2: the retries stop). */
function retryResenderLoad() {
  if (_loadRetryTimer || _resender) return
  _loadFailures += 1
  _loadRetryTimer = setTimeout(retryResenderLoadNow, Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (_loadFailures - 1)))
}
function retryResenderLoadNow() { _loadRetryTimer = null; scheduleResend() }
/** (Re)arm the one resend timer (prefsResend `schedule`); with failures recorded and the chunk not in yet, once it is. */
function scheduleResend() {
  if (_resender) { _resender.schedule(); return }
  if (_failedWrites.size && !_loadRetryTimer) loadResender().then((r) => r.schedule(), () => { retryResenderLoad() })
}
/** The member is back (the page visible again, or the network back): resend soon (prefsResend `bringForward`). */
function bringResendsForward() {
  if (!_failedWrites.size) return
  if (_resender) _resender.bringForward()
  else loadResender().then((r) => r.bringForward(), () => { retryResenderLoad() })
}

/** The page is going away: one last keepalive send of each failed write (the newest value, its own base). */
function sendFailedWritesOnPagehide() {
  if (!_failedWrites.size || typeof fetch !== 'function') return
  let budget = KEEPALIVE_BUDGET_BYTES
  const now = Date.now()
  for (const [key, f] of _failedWrites) {
    if (!f.retryable || _conflicted.has(key) || _adopting.has(key) || (f.waitUntil && now < f.waitUntil)) continue
    if (failureSuperseded(key, f)) continue
    const { body } = prefPostBody(key, f.serialized, f)
    const text = JSON.stringify(body)
    const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length * 3
    if (bytes > budget) continue
    budget -= bytes
    let p
    try {
      p = fetch(PREFS_URL, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: text })
    } catch { p = null }
    // (a page kept in the back-forward cache reads the answer: a confirmed save clears the record)
    if (p && typeof p.then === 'function') {
      p.then((res) => {
        if (f.op.stale()) return
        if (res && res.ok && _failedWrites.get(key) === f) clearFailedWrite(key)
      }, () => {
        if (f.op.stale()) return
      })
    }
  }
}

/** Resolves once every write queued so far for these keys has answered (success or not). */
export function whenWritesSettle(keys) {
  return Promise.all((keys || []).map(k => _writeChains.get(k) || Promise.resolve())).then(() => undefined)
}

// ─── One member's state, never another's ─────────────────────────────────────
//
// ⛔⛔ EVERYTHING ABOVE IS MODULE STATE, and sign-out is not a reload (AuthContext's logout sets
// the user to null; Settings and Subscribe navigate in-app). Kept across a change of member, a held
// merge made for A replayed onto B's preferences and POSTed into B's ACCOUNT (review repro:
// posts [{groups:{"A":"A_USER_PICK","B":"B2"}}]), and B rendered A's cached preferences until a
// read landed. `setPreferencesUser` is called by AuthContext on every committed user change
// (sign-out, sign-in as someone else, a session that died and came back as another member): it
// clears all of it AND the cached preferences, so B never renders or merges onto A's.
// (`_prefsUser` is declared at the top of the module; the generation lives in lib/prefsSession.)

/** Clear every piece of module state this hook keeps (not the SWR cache: see setPreferencesUser). */
export function resetPreferencesState() {
  _revBaseline = null; _keyRev.clear(); _conflicted.clear(); _writeChains.clear(); _lastReadOk = null
  _baseVals.clear(); _serverVals.clear(); _deferredBase.clear(); _baseTaken = false; _adopting.clear(); _adoptHeld.clear()
  _seedHolders.clear(); _openWrites.clear()   // (review-6531 R2-1) the next member inherits no board's hold
  if (_adoptTimer) clearTimeout(_adoptTimer)
  _adoptTimer = null; _adoptAttempts = 0; _adoptOp = null
  if (_keepTimer) clearTimeout(_keepTimer)
  _keepTimer = null; _keepNextAt = 0; _keepQueue.length = 0; _keepInFlight = null
  _failedWrites.clear(); _inflightRead = null; _lastGoodAnswer = null
  _lastQueued.clear(); _resendInFlight.clear()
  if (_resender) _resender.reset()
  if (_loadRetryTimer) clearTimeout(_loadRetryTimer)
  _loadRetryTimer = null; _loadFailures = 0
  if (_rereadTimer) clearTimeout(_rereadTimer)
  _rereadTimer = null; _rereadAttempts = 0; _rereadTotal = 0; _pendingMerges.length = 0
  _localWrites.clear(); _heldWrites.clear()
}

/** "Whose preferences these are" changed (AuthContext publishes it: lib/prefsSession.js). */
export function setPreferencesUser(id) {
  const next = id ?? null
  if (_prefsUser === undefined) { _prefsUser = next; return }   // first answer: nothing to clear
  if (next === _prefsUser) return
  _prefsUser = next                       // (lib/prefsSession has already moved the generation)
  resetPreferencesState()
  // Drop the previous member's cached preferences (no request), then read the new member's own.
  // A read still in flight for the previous member is discarded by SWR (a mutation started after it).
  mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  if (next !== null) mutateGlobal(PREFS_URL)
}
onPrefsUserChange((id) => setPreferencesUser(id))
if (prefsUser() !== undefined) _prefsUser = prefsUser()   // published before this module loaded

/** Tests only: the adopt re-read backoff and the Version History spacing, in ms (the defaults restored by `null`). */
export function __setAdoptTimingForTests(t) {
  ADOPT_REREAD_BASE_MS = t?.base ?? 1000
  ADOPT_REREAD_CAP_MS = t?.cap ?? 30000
  SUPERSEDE_SPACING_MS = t?.spacing ?? 10000
  KEEP_RETRY_WINDOW_MS = t?.keepWindow ?? 5 * 60 * 1000
}

/** Tests only: the failed-write resend clock, in ms (the defaults restored by `null`). */
export function __setResendTimingForTests(t) {
  RETRY_BASE_MS = t?.base ?? 2000
  RETRY_CAP_MS = t?.cap ?? 30000
  RESEND_WINDOW_MS = t?.window ?? 5 * 60 * 1000
  RESUME_RESEND_DELAY_MS = t?.resume ?? 400
  RESENDER_WARM_MS = t?.warm ?? 2000
}

/** Tests only: how the resend's chunk is imported (`null` restores `import('./prefsResend')`). */
export function __setResendLoaderForTests(load) { _importResenderForTests = load || null }

/** Tests only. */
export function __resetRevisionStateForTests() {
  resetPreferencesState()
  _prefsUser = undefined
}

// ⭐⭐ A REFUSED SAVE, RE-APPLIED (see `_baseVals`): re-read the server's copy and its revision, merge, save on it.
// Returns the save's answer, or null to fall back to refuse-and-tell.
async function rebaseRefused(key, serialized, op) {
  for (let i = 0; i < REBASE_TRIES; i += 1) {
    let res
    let data
    try {
      res = await fetch(PREFS_URL)
      if (op.stale()) return { ok: false, stale: true }
      if (!res || !res.ok) return null
      data = await res.json()
      if (op.stale()) return { ok: false, stale: true }
    } catch {
      if (op.stale()) return { ok: false, stale: true }
      return null
    }
    const v = revisionOf(res)
    if (v === undefined || !data || typeof data !== 'object') return null
    const theirs = serOf(data[key])
    if (key === BOARD_LAYOUT_KEY && theirs !== undefined && boardReplacedElsewhere({
      baseLayout: _baseVals.get(key), theirsLayout: theirs,
      basePointer: _baseVals.get(BOARD_POINTER_KEY), theirsPointer: serOf(data[BOARD_POINTER_KEY]),
    })) return adoptReplacedBoard(key, serialized, v, op)
    const sendSer = theirs === undefined ? serialized : mergedSer(_baseVals.get(key), serialized, theirs)
    let w
    try {
      w = await fetch(PREFS_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value: sendSer, base_version: v }) })
    } catch {
      if (op.stale()) return { ok: false, stale: true }
      return null
    }
    if (op.stale()) return { ok: !!(w && w.ok), stale: true }
    if (w && w.ok) {
      clearFailedWrite(key)
      dropPendingFor(key)
      let j = null
      try { j = await w.json() } catch {
        if (op.stale()) return { ok: true, stale: true }
        j = null
      }
      if (op.stale()) return { ok: true, stale: true }
      if (j && Number.isInteger(j.version)) { _keyRev.set(key, j.version); noteWorkspaceDocVersion(j.version) }
      _baseVals.set(key, serialized); _deferredBase.delete(key)
      if (sendSer !== serialized) _serverVals.set(key, sendSer); else _serverVals.delete(key)
      return { ok: true, merged: sendSer !== serialized }
    }
    if (!w || w.status !== 409) return null
  }
  return null
}

// (review-6504 #10) The other window REPLACED the board: stop writing the key, keep this window's refused board in
// Version History, tell the board (`phase: 'pending'`), and re-read the server's copy until it lands (`adoptReread`;
// `refreshPreferences` then lifts the hold and says `phase: 'loaded'`). → `{ ok: false, adopted: true }`.
function adoptReplacedBoard(key, serialized, v, op) {
  _adopting.add(key)
  _localWrites.delete(key)          // this window's value is not the server's: no read may hold it over the answer
  _serverVals.delete(key); _deferredBase.delete(key)
  _failedWrites.delete(key)
  scheduleResend()
  dropPendingFor(key)
  _adoptOp = op
  keepInHistory(key, serialized, v, op)
  emitWorkspaceAdopt({ key, phase: 'pending' })
  adoptReread(0)
  return { ok: false, adopted: true }
}

/** (review-6508 #2) The re-read that lifts an adopt hold: now, then 1 s, 2 s, 4 s … capped at 30 s, until one lands. */
function adoptReread(delay) {
  if (_adoptTimer || !_adopting.size || !_adoptOp) return
  const op = _adoptOp
  _adoptTimer = setTimeout(async () => {
    if (op.stale()) return
    _adoptTimer = null
    if (!_adopting.size) return
    const fresh = await refreshPreferences()
    if (op.stale()) return
    if (fresh || !_adopting.size) return
    _adoptAttempts += 1
    adoptReread(Math.min(ADOPT_REREAD_CAP_MS, ADOPT_REREAD_BASE_MS * 2 ** (_adoptAttempts - 1)))
  }, Math.max(0, delay || 0))
}

/** The server's copy landed (`refreshPreferences`): the held keys are writable again, on the new revision. */
function finishAdopt(keys, fresh, op) {
  if (_adoptTimer) { clearTimeout(_adoptTimer); _adoptTimer = null }
  _adoptAttempts = 0
  for (const k of keys) {
    _adopting.delete(k)
    const held = _adoptHeld.get(k)
    _adoptHeld.delete(k)
    if (held !== undefined && held !== serOf(fresh?.[k])) keepInHistory(k, held, _revBaseline ?? 0, op)
    emitWorkspaceAdopt({ key: k, phase: 'loaded', fresh })
  }
}

/** Queue `value` of `key` for Version History (`POST /api/workspace/doc/supersede`), behind any still waiting. */
function keepInHistory(key, value, base, op) {
  if (_keepQueue.some((e) => e.key === key && e.value === value)) return   // the same board is already on its way
  _keepQueue.push({ key, value, base: Number.isInteger(base) ? base : 0, op, tries: 0, failingSince: null })
  const mine = _keepQueue.filter((e) => e.key === key)
  if (mine.length > KEEP_PER_KEY) {
    // bounded: the oldest one NOT in flight goes, and the member is told it was not kept (never silently)
    const drop = mine.find((e) => e !== _keepInFlight)
    if (drop) { _keepQueue.splice(_keepQueue.indexOf(drop), 1); emitWorkspaceAdopt({ key, phase: 'kept', kept: false }) }
  }
  scheduleKeep(0)
}

function scheduleKeep(delay) {
  if (_keepTimer || _keepInFlight || !_keepQueue.length) return
  const wait = Math.max(delay || 0, _keepNextAt - Date.now(), 0)
  _keepTimer = setTimeout(runKeep, wait)
}

async function runKeep() {
  _keepTimer = null
  const entry = _keepQueue[0]
  if (!entry) return
  const { key } = entry
  const drop = () => { const i = _keepQueue.indexOf(entry); if (i >= 0) _keepQueue.splice(i, 1); if (_keepInFlight === entry) _keepInFlight = null }
  if (entry.op.stale()) { drop(); scheduleKeep(0); return }
  const settle = (kept) => {
    drop()
    emitWorkspaceAdopt({ key, phase: 'kept', kept })
    scheduleKeep(0)
  }
  _keepInFlight = entry
  let w = null
  try {
    w = await fetch(SUPERSEDE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value: entry.value, base_version: entry.base }) })
    if (entry.op.stale()) { drop(); return }
  } catch {
    if (entry.op.stale()) { drop(); return }
    w = null
  }
  if (w && w.ok) { _keepNextAt = Date.now() + SUPERSEDE_SPACING_MS; settle(true); return }
  if (w && w.status === 429) {
    let after = SUPERSEDE_SPACING_MS
    try {
      const d = (await w.json())?.detail
      if (entry.op.stale()) { drop(); return }
      if (d && Number.isFinite(Number(d.retry_after))) after = Math.max(ADOPT_REREAD_BASE_MS, Number(d.retry_after) * 1000)
    } catch {
      if (entry.op.stale()) { drop(); return }
    }
    _keepNextAt = Date.now() + after
    _keepInFlight = null
    scheduleKeep(after)                                  // spacing, not a failure: no try is spent
    return
  }
  // a refusal that a retry cannot change (dark store 404, a bound 400, a stale-beyond-head 409): reported, not retried
  if (w && w.status >= 400 && w.status < 500) { settle(false); return }
  // network or 5xx (a deploy, a restart): retried with a backoff capped at 30 s, for KEEP_RETRY_WINDOW_MS in all
  const now = Date.now()
  if (entry.failingSince === null) entry.failingSince = now
  entry.tries += 1
  if (now - entry.failingSince >= KEEP_RETRY_WINDOW_MS) { settle(false); return }
  _keepInFlight = null
  scheduleKeep(Math.min(ADOPT_REREAD_CAP_MS, ADOPT_REREAD_BASE_MS * 2 ** (entry.tries - 1)))
}

/** (review-6508 #1) A board change THIS window committed through `/api/workspace/doc/apply`: its values are this
 *  window's base from now on, at the version the apply answered, so its next save never 409s against itself and the
 *  re-read of a refusal never reads its own board as replaced elsewhere. ⛔ This is the ONE authority for "this
 *  window's own board" (review-6508 round 2, R2-1): a second one — a remembered "own pointer" — outlived the base it
 *  belonged to and, after an adopt, read another window's re-opening of that layout as this window's own, grafting
 *  the stale widgets back on. The base this note sets is replaced by every later base (a re-read, an adopt). */
export function noteBoardCommitted(patch, version) {
  if (!patch || typeof patch !== 'object') return
  const v = Number.isInteger(version) ? version : null
  for (const [k, val] of Object.entries(patch)) {
    const ser = serOf(val)
    _baseVals.set(k, ser); _deferredBase.delete(k)
    _lastQueued.set(k, ser)   // (review-6522 #1) the apply IS this window's newest intent: an older failed value never goes over it
    _serverVals.delete(k)
    if (v !== null) _keyRev.set(k, v)
  }
  if (v !== null) noteWorkspaceDocVersion(v)
}
setBoardCommittedHandler(noteBoardCommitted)

/** (review-6522 R3-3) The Charts board seeded `values` (key -> the preference value it built its screen from) and
 *  holds its own copy of them from now on (`_seedHolders`): a refresh leaves their base alone. `holder` is one mounted
 *  board (any object; `releaseBoardSeeds` when it is gone). A board that seeds from exactly the answer a refresh
 *  deferred (it re-seeded from that answer, or a remount after it) takes that answer, and its revision, as the base. */
export function noteBoardSeeded(holder, values) {
  if (!holder || !values || typeof values !== 'object') return
  let keys = _seedHolders.get(holder)
  if (!keys) { keys = new Set(); _seedHolders.set(holder, keys) }
  for (const [k, raw] of Object.entries(values)) {
    keys.add(k)
    const d = _deferredBase.get(k)
    if (!d || d.ser !== serOf(raw)) continue
    _deferredBase.delete(k)
    _baseVals.set(k, d.ser)
    _serverVals.delete(k)
    if (Number.isInteger(d.rev)) _keyRev.set(k, d.rev); else _keyRev.delete(k)
  }
}
/** The board that seeded as `holder` is gone: nothing on screen holds its copy any more. */
export function releaseBoardSeeds(holder) {
  const keys = _seedHolders.get(holder)
  if (!keys) return
  _seedHolders.delete(holder)
  settleUnheld(keys)
}
setBoardSeedHandlers({ seeded: noteBoardSeeded, released: releaseBoardSeeds })

/** The POST body for `serialized` of `key`, as THIS window would send it now: its base revision, and — once this
 *  window's copy and the server's differ (an earlier merged save) — re-applied onto the server's copy. One authority
 *  for `postPref` and the pagehide send. */
function prefPostBody(key, serialized, rec = null) {
  pruneDeadHolders()
  const base = _keyRev.has(key) ? _keyRev.get(key) : _revBaseline
  const known = _serverVals.get(key)
  // a failed value resent after a re-read cleared `_serverVals` (its base unchanged: failureSuperseded) is the merged
  // value it was, never this window's whole copy over the other window's changes (review-6522 R2-5)
  const sendSer = known !== undefined ? mergedSer(_baseVals.get(key), serialized, known)
    : rec && rec.sendSer !== undefined ? rec.sendSer : serialized
  const body = { key, value: sendSer }
  if (base !== null && base !== undefined) body.base_version = base
  return { body, sendSer }
}

// THE one POST. Runs inside the per-key queue, so the revision is read at SEND time — after this
// tab's previous write of the key has answered — and a tab's rapid edits never refuse each other.
// `resendOf` (the failed-write resend): the failure record this send retries. It is sent only while that record is
// still the key's and its value is still the newest asked for, and it is never held by the backoff (it IS the retry).
async function postPref(key, serialized, op = beginPrefsOp(), resendOf = null) {
  if (op.stale()) return { ok: false, stale: true }     // made for another member: never sent
  warmResender()
  if (resendOf) {
    const why = _failedWrites.get(key) !== resendOf ? 'gone' : failureSuperseded(key, resendOf)
    if (why) {
      // superseded: the record goes, so no timer keeps waking for a value that will never be sent
      if (why !== 'gone') { _failedWrites.delete(key); scheduleResend() }
      // (review-6522 #1) the key's base moved under it (a restore, another window, a re-read that found a newer board):
      // the value was built on a board that is no longer there, so it is NOT sent, and the member is told it was not saved
      if (why === 'rebased' && !resendOf.told) emitPreferenceSaveFailed({ key, phase: 'failed', retryable: true, superseded: true })
      return { ok: false, superseded: true }
    }
  }
  if (resendOf && (_conflicted.has(key) || _adopting.has(key))) return { ok: false, held: true }
  if (_conflicted.has(key)) return { ok: false, conflict: true }
  // (review-6504 #10) made on a board that was replaced elsewhere and not yet re-read: never sent, never held over the read
  if (_adopting.has(key)) { _localWrites.delete(key); _adoptHeld.set(key, serialized); return { ok: false, adopted: true } }
  // Resolves (never throws) so a held write keeps the optimistic value and does NOT take the
  // throw path's re-read — the re-read is what re-arms the loop this guard exists to break.
  if (!resendOf && backoffHolds(key, serialized)) return { ok: false, backoff: true }
  const { body, sendSer } = prefPostBody(key, serialized, resendOf)
  let res
  try {
    res = await fetch(PREFS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (err) {
    if (op.stale()) throw err
    noteWriteFailed(key, serialized, op, { sendSer })
    throw err
  }
  // The member changed while this POST was in flight: its answer is about the previous member's
  // account and must not touch this member's revision, conflict or backoff state.
  if (op.stale()) return { ok: !!(res && res.ok), stale: true }
  if (res && res.ok) {
    clearFailedWrite(key)
    dropPendingFor(key)
    try {
      const j = await res.json()
      if (op.stale()) return { ok: true, stale: true }
      if (j && Number.isInteger(j.version)) { _keyRev.set(key, j.version); noteWorkspaceDocVersion(j.version) }
    } catch { /* an answer without a version (dark store, non-board key) changes nothing */ }
    _baseVals.set(key, serialized); _deferredBase.delete(key)
    if (sendSer !== serialized) _serverVals.set(key, sendSer); else _serverVals.delete(key)
    return { ok: true }
  }
  if (res && res.status === 409) {
    let d = null
    try { d = (await res.json())?.detail } catch { d = null }
    if (op.stale()) return { ok: false, stale: true }
    if (d && d.code === 'workspace_conflict' && _baseVals.has(key)) {
      const r = await rebaseRefused(key, serialized, op)
      if (op.stale()) return { ok: false, stale: true }
      if (r) return r
    }
    if (d && (d.code === 'workspace_conflict' || d.code === 'workspace_revision_required')) {
      _conflicted.add(key)
      emitWorkspaceConflict({ key, code: d.code, message: d.message || null })
      return { ok: false, conflict: true }
    }
  }
  let waitMs = 0
  if (res && res.status === 429) {
    let d = null
    try { d = (await res.json())?.detail } catch { d = null }
    if (op.stale()) return { ok: false, stale: true }
    waitMs = retryAfterMs(res, d)
  }
  noteWriteFailed(key, serialized, op, { status: res ? res.status : 0, waitMs, sendSer })
  return { ok: false }
}

// ⭐ (2026-12-09) A PREFERENCE WRITE STILL TO ANSWER HOLDS THE QUIET RELOAD (lib/quietReload.js): a reload would cut the
// POST (the board, the linked symbols, a chart's settings) and the member would come back to the layout before it.
// So would a write that failed and waits for its retry (`_failedWrites`). Counted here, where every write is queued.
let _writesOpen = 0
/** What a reload now would cut: a setting being saved, or one that failed and waits for its retry (null: nothing). */
// (Lane O2) a write waiting for the first read is being saved; one HELD (no read answered) is not yet saved.
let _blindWaiting = 0
export function preferenceWritesOpen() {
  if (_writesOpen > 0 || _blindWaiting > 0) return 'a setting being saved'
  return (_failedWrites.size || _heldWrites.size || _adopting.size) ? 'a setting not yet saved' : null
}

// (2027-01-01, lib/quietReload.js) The board, its linked tickers and the grid are stored once for a MEMBER, and the last window that saved
// wins: a page that reloads itself must not come back with another window's. So it asks what this window was built from or saved last.
/** Is a Charts board open in this window? */
export const boardOpen = () => { pruneDeadHolders(); return _seedHolders.size > 0 }
/** What this window shows for `key`, as stored (undefined: nothing was stored, or nothing was read yet). */
export const shownPref = (key) => _baseVals.get(key)

function queueWrite(key, task) {
  const previous = _writeChains.get(key) || Promise.resolve()
  _writesOpen++
  _openWrites.set(key, (_openWrites.get(key) || 0) + 1)
  const next = previous.then(task)
  const closed = () => { _writesOpen--; const n = (_openWrites.get(key) || 1) - 1; if (n > 0) _openWrites.set(key, n); else _openWrites.delete(key) }
  next.then(closed, closed)
  // Store a NEUTRALISED handle, never `next` itself. If a failed write stayed in
  // the chain as a rejected promise, every later write for that key would be
  // skipped behind it — one flaky POST and settings silently stop saving until
  // reload, which is a worse bug than the one this queue exists to fix. The
  // caller still gets `next`, so it sees its own failure.
  _writeChains.set(key, next.then(() => {}, () => {}))
  return next
}

/**
 * Build the blob to persist for `chart_settings`.
 *
 * `mergeSettingsOverride` is IMPORTED, not reimplemented: it already carries the
 * merge-instances-by-`instanceId` rule (`chartDefaults.js:438-448`) that the
 * multi-chart grid needed for exactly the same reason, and a second copy of that
 * rule would be a second thing to keep correct.
 *
 * Applying it here is what protects an updater that ignores its argument — which
 * is the shape EVERY existing caller has, since they build a whole `persisted`
 * blob out of a possibly-stale `cs` and hand it over. Union-by-id means such a
 * writer cannot delete an instance it never knew about.
 *
 * REMOVAL is expressed with a TOMBSTONE, not by omission — `instanceTombstone(id)`
 * in the patch (`chartDefaults.js`). Omission cannot mean deletion here: a patch
 * that simply lacks an instance is indistinguishable from one written by a cell
 * that never heard of it, which is the case the union exists to protect. The
 * tombstone persists in the array precisely so the NEXT unrelated write from a
 * cell whose snapshot predates the delete — which names the instance in full —
 * cannot bring it back.
 *
 * The flip side, stated plainly: last-write-wins still governs any scalar both
 * writers name. This is add-and-delete protection, not a CRDT.
 */
function resolveWriteValue(key, current, next) {
  if (key !== CHART_SETTINGS_KEY) return next

  const patch = typeof next === 'string' ? parsePref(next, null) : next
  const isMergeable = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!isMergeable(patch)) return next          // nothing to merge into shape
  if (!isMergeable(current)) return patch       // no base yet: the patch IS the blob
  return mergeSettingsOverride(current, patch)
}

/**
 * RE-READ the preferences from the server and put that answer in the shared
 * cache, so every mounted consumer re-renders from what the server now holds.
 *
 * For writes that land on the server WITHOUT going through `setPref` — today
 * two: TERM-051's version restore, whose route writes the restored values
 * straight into `user_preferences`, and TERM-021's one-write board apply
 * (`POST /api/workspace/doc/apply`). No optimistic value exists for such a
 * write, so the only honest source is a fresh read.
 *
 * Returns the merged prefs (defaults underneath, as the hook serves them), or
 * `null` when the read failed. A failed read touches NOTHING in the cache: the
 * caller says so rather than showing a board it could not confirm.
 *
 * `signal` (optional) aborts the read. An aborted read is a failed read: it
 * returns `null` and can never land in the cache later.
 *
 * (review-6522 R3-3) The keys the Charts board holds (`noteBoardSeeded`) keep
 * the base and revision its screen was built from; a caller that re-seeds the
 * board from the answer says `noteBoardSeeded` with what it drew, and only
 * those keys take the answer as their base.
 */
export async function refreshPreferences({ signal } = {}) {
  // ⛔ A refresh that answers after the member changed returns NULL and touches nothing: its data is
  // the previous member's, and its callers re-seed boards from what it returns (review: B's cache
  // tagged as the server's with A's fields, then posted into B's account).
  const op = beginPrefsOp()
  const startSeq = _writeSeq   // ⛔ a newer local write is never undone by this answer (landRead)
  // (review-6508 #2) only a read that BEGAN while a board was held can lift that hold: an older one may predate the
  // other window's change
  const heldAtStart = new Set(_adopting)
  let res
  let data
  try {
    res = await (signal ? fetch(PREFS_URL, { signal }) : fetch(PREFS_URL))
    if (op.stale()) return null
    if (signal?.aborted) return null
    if (res && res.ok) data = await res.json()
    if (op.stale()) return null
  } catch {
    return null
  }
  // The revision is noted only AFTER the body is in hand and the LAST abort check has passed. An
  // abort that fires during `res.json()` would otherwise leave this tab holding the newer revision
  // over a cache that never got its data, and the next write would pass the server's staleness
  // check on stale data (P4b-T8 m1, P4b final A1). A non-ok answer still gets its notes.
  if (signal?.aborted) return null       // a read the caller gave up on never lands, even if the fetch ignored the abort
  // (review-6504 #10) the keys whose board this answer adopts: writable again once it has landed
  const adopted = [..._adopting].filter((k) => heldAtStart.has(k))
  // (review-6522 R3-3) the board's held keys keep their base; the ones it re-seeds from this answer (a restore, a
  // refused apply, an adopt's 'loaded') take it then, through `noteBoardSeeded`
  const keep = new Map()
  pruneDeadHolders()
  if (_baseTaken && res && res.ok) {
    for (const k of _baseVals.keys()) {
      if (!seedHeld(k)) continue
      const rev = _keyRev.has(k) ? _keyRev.get(k) : _revBaseline
      if (Number.isInteger(rev)) keep.set(k, rev)
    }
  }
  noteWorkspaceDocResponse(res)
  // (review-6531 F4) a 200 with nothing to take (no object body) moves nothing: not the revision either, which would
  // otherwise pair every base this window holds with a version it never read
  if (res && res.ok && (!data || typeof data !== 'object')) return null
  noteRevision(res, true)
  if (!res || !res.ok) return null
  _lastReadOk = true
  _lastGoodAnswer = data
  if (_revBaseline !== null) takeBaseValues(data, keep)
  noteServerBase()
  const landed = landRead(data, startSeq)
  await mutateGlobal(PREFS_URL, tagServer(landed), { revalidate: false })
  if (op.stale()) return null
  const resolved = resolveThemePrefs({ ...DEFAULTS, ...landed })
  if (adopted.length) finishAdopt(adopted, resolved, op)
  return resolved
}

/**
 * Put a value into the shared preferences cache WITHOUT a request -- for a write that
 * reaches the server through its own door and answers with what it stored (wave 14,
 * lane W14-C2: `PUT /api/j2/onboarding/tours/{id}` merges ONE tour's row on the server
 * and answers the merged `notebook_tours`). The sibling of `refreshPreferences` above,
 * minus the re-read: the door's answer IS the server's value.
 *
 * `updater(current) -> next` (current parsed, like `setPrefMerged`), or a plain value.
 * `undefined` changes nothing. Nothing loaded yet ⇒ nothing is fabricated: the next read
 * brings the server's value anyway. Never POSTs -- calling this is not a save.
 */
//
// ⛔ A caller that awaits a door's answer FIRST must capture the operation BEFORE that await and pass
// it (`const op = beginPrefsOp()` … `mergeIntoPreferenceCache(key, answer, op)`): a door answer for
// the previous member is then never merged into the next member's cache. Without `op` the
// operation starts at the call.
// `{ pending: true }`: the value is the caller's OWN write still on its way to the server (the workspace's
// one-write board apply): it holds over every read until the caller calls `settlePreferenceWrites`.
// `{ whenCacheIs }` (the failed-write resend): merged only while the cache still holds exactly that stored value.
export async function mergeIntoPreferenceCache(key, updater, op = beginPrefsOp(), { pending = false, ...when } = {}) {
  await mutateGlobal(PREFS_URL, (prev) => {
    if (op.stale()) return prev
    if (!prev || typeof prev !== 'object') return prev
    if ('whenCacheIs' in when && serOf(prev[key]) !== when.whenCacheIs) return prev
    const current = parsePref(prev[key], undefined)
    const next = typeof updater === 'function' ? updater(current) : updater
    if (next === undefined) return prev
    const serialized = typeof next === 'string' ? next : JSON.stringify(next)
    noteLocalWrite(key, serialized, { open: pending })
    return derive(prev, { ...prev, [key]: serialized })
  }, { revalidate: false })
}

// `enabled` defaults to true, so every existing caller (all ~79 of them) is
// unaffected — it exists for a root-mounted caller that renders for EVERY
// visitor, signed in or not, so it can hold off this authed-only GET until a
// member is actually signed in. `null` is SWR's own "don't fetch" key.
// ⭐ (2026-11-28, profile 46213931264: a board switch's preference writes re-rendered every chart on the page, 20-27
// ms of a kept show's 33-43 ms task) A KEYED READER. `usePreferences(enabled, { keys })` re-renders its caller only when
// one of `keys` changes (by value: the stored strings), and its `prefs` holds the defaults and those keys only.
//   * it reads the SWR cache directly (useSyncExternalStore over SWR's own cache subscription), so a write of any other
//     key, from anywhere, renders nothing;
//   * it still calls useSWR with the very same options, so it loads, dedupes and revalidates exactly as an unkeyed
//     reader does (with SWR's own compare: never a custom one, which would let ITS revalidation keep a stale cache), but
//     it never reads that hook's state, so SWR never re-renders it (SWR re-renders only for the fields a caller read);
//   * a cache that becomes empty (sign-out) is a change: the reader renders the defaults.
function selectPrefs(src, keys, last) {
  if (src === undefined || src === null) return undefined
  if (last && keys.every((k) => last[k] === src[k])) return last
  const out = {}
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k]
  return out
}
// (review of #3184) the keyed path needs SWR's config hook and cache helper; a module that stands in for 'swr' without
// them (a test harness mocking only its default export: reading a missing export of a mock throws) reads unkeyed
const KEYED_SWR = (() => {
  try { return typeof useSWRConfig === 'function' && typeof createCacheHelper === 'function' && !!SWRGlobalState }
  catch { return false }
})()
function useKeyedPrefsData(keys, enabled) {
  const cfg = KEYED_SWR ? useSWRConfig() : null   // KEYED_SWR is fixed for the module's life: the hook order holds
  const cache = cfg?.cache ?? null
  // a cache SWR has not set up (no global state for it) cannot be subscribed to: unkeyed
  const usable = !!cache && typeof cache.get === 'function' && SWRGlobalState.has(cache)
  if (!usable) keys = null
  const sig = keys ? keys.join('\u0000') : null
  const memo = useRef({ src: undefined, sel: undefined, sig: null })
  const subscribe = useCallback((cb) => {
    if (sig == null) return () => {}
    const [, , subscribeCache] = createCacheHelper(cache, PREFS_URL)
    return subscribeCache(PREFS_URL, () => cb())
  }, [cache, sig])
  const getSnapshot = () => {
    if (sig == null || !enabled) return undefined
    const src = cache.get(PREFS_URL)?.data
    const m = memo.current
    if (m.sig === sig && src === m.src) return m.sel
    const sel = selectPrefs(src, keys, m.sig === sig ? m.sel : undefined)
    m.src = src; m.sel = sel; m.sig = sig
    return sel
  }
  const data = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { data, cache, usable }
}

export default function usePreferences(enabled = true, { keys = null } = {}) {
  const asked = Array.isArray(keys) && keys.length > 0
  const swr = useSWR(enabled ? PREFS_URL : null, fetcher, {
    dedupingInterval: 300000, // 5 min
    revalidateOnFocus: false,
  })
  // (review-6563 F1c) the resend's chunk, fetched once the page is idle while its hashed file still exists
  useEffect(() => (enabled ? idleWarmResender() : undefined), [enabled])
  // ⛔ keyed: never read swr.data / swr.isLoading (a read field is a field SWR re-renders this caller for)
  const { mutate } = swr
  const keyedData = useKeyedPrefsData(asked ? keys : null, enabled)
  // keyed only where SWR's cache can be read directly; otherwise every key, as an unkeyed reader
  const keyed = asked && keyedData.usable
  const data = keyed ? keyedData.data : swr.data
  const isLoading = keyed ? (enabled && keyedData.data === undefined && keyedData.cache.get(PREFS_URL)?.data === undefined) : swr.isLoading

  // ⭐ (2026-11-29, the board snapshot: lib/boardSnapshot.js) PROVISIONAL: while the cache holds NOTHING, the board the
  // workspace armed for THIS member (its last stored board, kept on this device) stands in for those keys, so the
  // workspace's first frame and its charts render the member's board before the answer lands. ⛔ Never once anything is
  // cached, never for another member, and nothing is written while it stands (setPref below refuses).
  const provisional = data === undefined ? provisionalBoardPrefs() : null
  // Merge server prefs over defaults (keyed: the same object while its keys hold, so a caller's memos keep)
  const keyedPrefs = useMemo(() => (keyed ? { ...DEFAULTS, ...(provisional ? pickKeys(provisional, keys) : {}), ...(data || {}) } : null), [keyed, data, provisional])   // eslint-disable-line react-hooks/exhaustive-deps
  const rawPrefs = keyed ? keyedPrefs : { ...DEFAULTS, ...(provisional || {}), ...(data || {}) }
  // The System theme ('auto', lib/theme/systemTheme.js): every reader gets `theme` resolved to 'light' / 'oled', live with
  // the device; the member's own choice stays in `theme_choice`. Any other theme: the same object as before.
  const deviceLight = useDeviceIsLight(rawPrefs.theme === SYSTEM_THEME)
  const prefs = useMemo(() => resolveThemePrefs(rawPrefs, deviceLight), [rawPrefs, deviceLight])
  // The cache as of this render, for setPrefMerged's "has anything been read yet" check (a stable
  // callback must not close over `data`). Keyed: the whole cache, read when asked.
  const dataRef = useRef(data)
  dataRef.current = data
  const cacheNow = () => (keyed ? keyedData.cache.get(PREFS_URL)?.data : dataRef.current)
  const cacheNowRef = useRef(cacheNow)
  cacheNowRef.current = cacheNow

  // `givenOp` (optional): the operation a caller began BEFORE an await of its own (a door, an adopt
  // round trip). Given and stale — the member changed meanwhile — the write is refused with no side
  // effect at all: no cache change, no request.
  const setPref = useCallback(async (key, value, givenOp = null) => {
    if (givenOp && givenOp.stale()) return false
    // ⛔ (2026-11-29) NOTHING IS WRITTEN FROM A PROVISIONAL BOARD (above): while the device's copy stands in for the
    // preferences, a write of a key it holds may be built on that copy, not the server's: refused with no side effect,
    // as a stale op is. ⭐ (review of #3357, a) ANY OTHER KEY (a widget's one-shot migration or heal) is not dropped: it is
    // HELD until the read in flight lands, then written onto the server's preferences as always.
    if (cacheNowRef.current() === undefined && provisionalBoardPrefs()) {
      if (boardSnapshotHoldsKey(key)) return false
      if (_inflightRead) {
        const held = givenOp || beginPrefsOp()
        try { await _inflightRead } catch { /* a failed read is judged as any write onto an empty cache is */ }
        if (held.stale()) return false
        givenOp = held
      }
    }
    // The backend's SetPreferenceRequest types `value` as a str, so an
    // object/array would be rejected with a 422. Coerce non-strings to JSON
    // here so callers can pass structured values transparently (read them
    // back with parsePref).
    const serialized = typeof value === 'string' ? value : JSON.stringify(value)
    // Optimistic update
    // (derive: the result is server-based only when what it was built on was — an optimistic
    // write onto an EMPTY cache is not a base anyone may merge onto)
    const op = givenOp || beginPrefsOp()
    // ⛔⛔ (Lane O2) NO WRITE BEFORE THE FIRST READ (see `_heldWrites`): wait for the read in flight; none answered ⇒ held.
    // A write ISSUED before any read answered was built without the account's value: once the read answers it is sent
    // only onto an empty server value (the same rule a held write is replayed by).
    const blind = _lastReadOk !== true
    if (blind && _inflightRead) {
      _blindWaiting++
      try { await _inflightRead } catch { /* judged below */ } finally { _blindWaiting-- }
      if (op.stale()) return false
    }
    if (blind && _lastReadOk === true) {
      const server = _lastGoodAnswer && typeof _lastGoodAnswer === 'object' ? _lastGoodAnswer[key] : undefined
      if (!_emptyServerValue(server)) return server === serialized
    }
    if (_lastReadOk !== true) {
      mutate(prev => (op.stale() ? prev : derive(prev, { ...DEFAULTS, ...prev, [key]: serialized })), false)
      _heldWrites.delete(key)
      _heldWrites.set(key, { op, run: () => { setPrefRef.current?.(key, value) } })
      _lastQueued.set(key, serialized)   // the newest intent for the key: an older failed value is never resent over it
      dropPendingFor(key)   // the newest intent for the key: an older held merge never replays over it
      scheduleReread(() => mutateGlobal(PREFS_URL))
      return false
    }
    let noted = null   // this write's note (landRead): open until its POST answers
    mutate(prev => {
      if (op.stale()) return prev
      noted = noteLocalWrite(key, serialized, { open: true })
      return derive(prev, { ...DEFAULTS, ...prev, [key]: serialized })
    }, false)

    /** Report the failure and CHANGE NOTHING. This is the settle contract.
     *
     * ⛔⛔ A FAILED WRITE MUST NOT TOUCH THE CACHE. MOB-09 (`ecfec4a2c`) added a
     * bare `mutate()` here, and it deadlocked the app against any failing
     * preferences endpoint. Both obvious readings of that bug are wrong, and both
     * were measured before this comment was written:
     *
     *   1. "It is the revalidation." It is not. Replacing `mutate()` with a
     *      local, no-request rollback (`mutate(fn, false)`) STILL spun at 100%
     *      CPU indefinitely.
     *   2. "It is the failure itself." It is not that either — the pre-MOB-09
     *      code returned from this branch having done nothing, and settled.
     *
     * The actual driver is that ANY write here re-renders every consumer, and
     * `prefs` is rebuilt as a fresh object on each render (see below), so a
     * `prefs`-keyed effect that writes fires again — and a rollback is the worst
     * shape of all, because it flips the value back to the one that provoked the
     * write, so the cycle cannot converge even in principle. Leaving the
     * optimistic value in place is what terminates it: the second attempt sees
     * the value already applied and has no reason to write again.
     *
     * ⛔ SO THE OPTIMISTIC VALUE DELIBERATELY SURVIVES A FAILED WRITE, in memory,
     * for this session. That is the pre-MOB-09 behaviour and it is chosen, not
     * inherited: it keeps the user's own edit on screen instead of yanking it
     * back under them, and nothing durable is claimed by it — the SERVER is
     * still the authority, `false` is returned, and a caller that keeps a
     * durable mark (`useTracingsSync`) must not advance it. The cost is that a
     * rejected value can linger in the in-memory cache until the next successful
     * read; that is a smaller harm than an unbreakable render loop, and it is the
     * behaviour every release before MOB-09 shipped.
     */
    try {
      // Queued per key (see `postPref`): the revision it sends is read after this tab's previous
      // write of the key answered. A refused stale write keeps the local value on screen and
      // returns false — it is NOT saved and nothing claims it was.
      _lastQueued.set(key, serialized)
      const r = await queueWrite(key, () => postPref(key, serialized, op))
      if (op.stale()) return false
      if (noted != null) settleLocalWrite(key, noted, { ok: !!(r && r.ok && !r.stale), op })
      if (!r.ok || r.stale) {
        // A 4xx/5xx used to read exactly like success. It is still reported —
        // that is MOB-09's real requirement — but it is reported by the RETURN
        // VALUE, not by mutating shared cache state. See the settle note above.
        return false
      }
    } catch {
      // ⚠️ THE THROW PATH KEEPS ITS REVERT, AND THE ASYMMETRY IS DELIBERATE.
      // This branch is not the one MOB-09 added and not the one that spun: the
      // hang was driven by `{ok: false}`, which resolves and never lands here.
      // This revert predates MOB-09, has shipped for a long time, and carries
      // its own contract test (`usePreferences.test.js` — "still reverts on
      // failure", which drives `fetch` to THROW). Removing it here as well was
      // over-broad and turned that green test red; the narrow fix is the
      // non-ok branch alone.
      if (op.stale()) return false
      if (noted != null) settleLocalWrite(key, noted)   // the revert's read below must land the server's value
      mutate()
      return false
    }
    // ⭐ RETURNS WHETHER THE WRITE WAS CONFIRMED. Every existing caller ignores
    // the return value and is unaffected. `useTracingsSync` does not ignore it,
    // because it keeps a highwatermark of "what the server has seen" and that
    // claim must never rest on a request nobody checked (MOB-09).
    return true
  }, [mutate])
  const setPrefRef = useRef(setPref)
  setPrefRef.current = setPref

  /**
   * Write a preference by TRANSFORMING the freshest value, instead of
   * overwriting it with a snapshot.
   *
   * `setPref(key, value)` takes a value the caller computed at some earlier
   * moment and blind-writes it. With up to sixteen chart widgets each holding
   * their own copy of `chart_settings`, "some earlier moment" is routinely
   * before another cell's write, and the second POST erases the first. This is
   * not a risk the engine introduces — it can already lose an indicator toggle
   * today (see `usePreferences.test.js`, which reproduces it).
   *
   *   setPrefMerged('chart_settings', cs => ({ ...cs, indicatorInstances: [...] }))
   *
   * `updater(current) -> next` runs INSIDE the SWR cache update, so `current` is
   * whatever the cache holds at that instant — after any write that has already
   * landed, never the value this component last rendered with. SWR's functional
   * mutate reads and writes the cache in one synchronous step, so two writers
   * cannot interleave between the read and the write.
   *
   * Returning `undefined` from the updater abandons the write entirely (nothing
   * to change ⇒ no request). An updater that THROWS abandons it too, and the
   * error is re-thrown rather than swallowed — a broken updater should be a
   * visible failure, not a setting that silently stops saving.
   *
   * Existing `setPref` callers are deliberately untouched: migrating them all is
   * a change to every settings surface in the app and belongs in its own step.
   *
   * @param {string} key
   * @param {(current: any) => any} updater
   */
  const setPrefMerged = useCallback(async (key, updater, givenOp = null) => {
    if (givenOp && givenOp.stale()) return false     // see setPref: begun for another member
    let serialized = null
    let updaterError = null
    let unknownBase = false
    let noted = null   // this merge's note (landRead): open until its POST answers
    const op = givenOp || beginPrefsOp()   // the member this merge is FOR

    // ⛔⛔ NEVER POST A MERGE ONTO A BASE THAT HAS NOT BEEN READ. Before the first read answers, the
    // cache holds nothing, and a merge onto nothing is a WHOLE value built from an empty base —
    // posting it replaces every field of the server's copy the updater did not name (the focus
    // write erasing B/C/D). So a merge issued while the cache is empty waits for the read in
    // flight. If no read has produced the server's value (still empty, or the last read was
    // refused and served as `{}`), the merge is applied to THIS TAB's cache only — the member's
    // edit still shows, and a surface keyed on it (the hub's focus symbol) still works — but it is
    // NOT POSTED, and `false` is returned. The next read that lands replaces the local value with
    // the server's, and a caller that re-asserts on `prefs` (TickerPopup's focus effect) then
    // writes properly, merged onto what the server actually holds.
    if (cacheNowRef.current() === undefined && _inflightRead) {
      try { await _inflightRead } catch { /* a failed read is judged below */ }
    }
    if (op.stale()) return false          // the member changed while it waited: dropped

    await mutate(prev => {
      if (op.stale()) return prev
      unknownBase = !isServerBased(prev)
      const base = { ...DEFAULTS, ...prev }
      const current = parsePref(base[key], undefined)

      let next
      try {
        next = typeof updater === 'function' ? updater(current) : updater
      } catch (err) {
        updaterError = err
        return prev            // leave the cache exactly as it was
      }
      if (next === undefined) return prev

      const resolved = resolveWriteValue(key, current, next)
      serialized = typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
      // a merge onto an unread base is provisional (replayed onto the server's value, never posted): not noted
      if (!unknownBase) noted = noteLocalWrite(key, serialized, { open: true })
      return derive(prev, { ...base, [key]: serialized })
    }, false)
    if (op.stale()) return false

    if (updaterError) throw updaterError
    if (serialized === null) return
    if (unknownBase) {
      // Applied locally above, deliberately never posted. Kept, and re-applied onto the server's
      // value when a good read lands; a re-read is scheduled so that it does.
      _pendingMerges.push({ key, op, run: () => { setPrefMergedRef.current?.(key, updater) } })
      scheduleReread(() => mutate())
      return false
    }

    // The value is FROZEN at merge time and the POSTs are queued in that same
    // order, so what the server ends up with is what the last merge computed.
    //
    // The POST deliberately does NOT swallow its own failure: the queue has to
    // SEE a rejected write to keep itself unwedged, and a task that always
    // resolves would make that handling unreachable. The revert therefore hangs
    // off the returned promise, which still resolves — a fire-and-forget caller
    // never gets an unhandled rejection.
    _lastQueued.set(key, serialized)
    return queueWrite(key, () => postPref(key, serialized, op)).then((r) => {
      if (op.stale()) return r
      if (noted != null) settleLocalWrite(key, noted, { ok: !!(r && r.ok && !r.stale), op })
      return r
    }, () => {
      // Revert on failure — same contract as setPref, and never into another member's cache.
      if (op.stale()) return
      if (noted != null) settleLocalWrite(key, noted)
      mutate()
    })
  }, [mutate])
  const setPrefMergedRef = useRef(setPrefMerged)
  setPrefMergedRef.current = setPrefMerged

  // A cache that is NOT the server's answer (a refused read served as `{}`, or an answer SWR
  // discarded under an optimistic write) schedules the bounded re-read; a cache that IS re-applies
  // the merges refused meanwhile, each onto the real base.
  // ⭐ (2026-11-29) a KEYED reader never uses it (its effects read the whole cache, below): asked only for an unkeyed one,
  // so a keyed render (every chart pane's) stringifies nothing
  const cacheIsServer = !keyed && isServerBased(data)
  useEffect(() => {
    if (keyed || !enabled || data === undefined) return
    if (!cacheIsServer) { scheduleReread(() => mutate()); return }
    noteServerBase()
    flushPendingMerges()
    flushHeldWrites()
  }, [keyed, enabled, data, cacheIsServer, mutate])
  // keyed: the same on every change of the whole cache (its render follows its keys only)
  const keyedCache = keyedData.cache
  useEffect(() => {
    if (!keyed || !enabled) return undefined
    const run = () => {
      const d = keyedCache.get(PREFS_URL)?.data
      if (d === undefined) return
      if (!isServerBased(d)) { scheduleReread(() => mutate()); return }
      noteServerBase()
      flushPendingMerges()
      flushHeldWrites()
    }
    run()
    const [, , subscribeCache] = createCacheHelper(keyedCache, PREFS_URL)
    return subscribeCache(PREFS_URL, run)
  }, [keyed, enabled, keyedCache, mutate])

  // `readFailed`: the last read of the preferences was refused or never arrived, so the cached value is NOT the
  // server's (see `_lastReadOk`). Read at render; every read that answers re-renders the consumers.
  return { prefs, setPref, setPrefMerged, loading: isLoading, readFailed: _lastReadOk === false, provisional: !!provisional }
}

function pickKeys(src, keys) {
  if (!Array.isArray(keys)) return src
  const out = {}
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k]
  return out
}
