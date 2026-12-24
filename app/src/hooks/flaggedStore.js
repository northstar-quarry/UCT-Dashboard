// The Flagged set: this browser's CACHE of the account's flags, which every star, Shift+F and useFlagged reads. A write
// tells every mounted useFlagged at once (the event). No React here, so the Agent's host writes through the very same
// functions a star does (agent/host.js buildFlaggedSource) instead of a second copy of the storage key.
//
// ⛔ THE SERVER IS THE AUTHORITY, NOT THIS BROWSER. Until 2026-12 every page load posted this browser's copy to the
// server as a FULL REPLACE, so signing in on a new device (a new phone, the iOS app, a cleared browser) ERASED the
// account's flags. Now a device only ever sends CHANGES it made (an outbox of per-symbol ops), and the copy here is
// rebuilt from the server's answer with the not-yet-acknowledged ops laid on top:
//
//   cache = server ∪ pending adds − pending removes
//
// An op is cleared only by an ack for THAT op (same seq): a newer op on the same symbol made while the send was in
// flight survives the older ack (clearing on an ack for older words is how offline systems lose the newest ones).

import { safeSetItem } from '../lib/persistence/safeStorage'

// ⛔ EVERY WRITE GOES THROUGH safeSetItem (2026-12-22). A full localStorage (the per-ticker caches filled it) made each
// setItem here throw: a toggle was silently lost before it reached the outbox, and applyServerFlagged threw inside
// the sync's .then. safeSetItem evicts caches (never member data) to make room, and never throws.
export const FLAGGED_STORAGE_KEY = 'uct_flagged'
export const FLAGGED_SYNC_EVENT = 'uct:flagged-changed'
// The outbox: { seq, ops: { SYM: { op: 'add' | 'remove', seq } } }. One op per symbol: the LAST intent wins.
export const FLAGGED_PENDING_KEY = 'uct_flagged_pending'
// Whose flags the cache holds (the user id of the last server answer). Absent = a device that ran the old
// whole-set code and has never heard from the server under the new protocol; see adoptLegacyCache.
export const FLAGGED_OWNER_KEY = 'uct_flagged_owner'

function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    return v ?? fallback
  } catch { return fallback }
}

function norm(sym) { return String(sym || '').trim().toUpperCase() }

export function readFlagged() {
  const v = readJson(FLAGGED_STORAGE_KEY, [])
  return Array.isArray(v) ? v : []
}

function writeCache(arr) {
  safeSetItem(FLAGGED_STORAGE_KEY, JSON.stringify(arr))
  window.dispatchEvent(new Event(FLAGGED_SYNC_EVENT))
}

export function readPending() {
  const v = readJson(FLAGGED_PENDING_KEY, null)
  if (!v || typeof v !== 'object' || !v.ops || typeof v.ops !== 'object') return { seq: 0, ops: {} }
  return { seq: Number(v.seq) || 0, ops: v.ops }
}

/** True when the outbox is stored (or emptied). ⛔ A caller must not act as if an op were queued when this is false. */
function writePending(p) {
  if (!Object.keys(p.ops).length) { try { localStorage.removeItem(FLAGGED_PENDING_KEY) } catch { /* blocked */ } return true }
  return safeSetItem(FLAGGED_PENDING_KEY, JSON.stringify(p))
}

/** Queue the ops; true when they are in the outbox (or there was nothing to queue). */
function recordOps(adds, removes) {
  if (!adds.length && !removes.length) return true
  const p = readPending()
  for (const s of adds) p.ops[norm(s)] = { op: 'add', seq: ++p.seq }
  for (const s of removes) p.ops[norm(s)] = { op: 'remove', seq: ++p.seq }
  return writePending(p)
}

// The account whose legacy cache could NOT be queued on this page (the store was full even after evicting caches).
// Until its adoption succeeds (retried on the next load: the owner mark stays unset), a server answer is laid OVER
// that cache, never in place of it: the server has never heard of those flags.
let _adoptPendingFor = null

/** A member's (or the Agent's) deliberate write: the cache becomes `arr`, and the DIFFERENCE is queued for the server. */
export function writeFlagged(arr) {
  const prev = readFlagged()
  const next = Array.isArray(arr) ? arr : []
  const prevSet = new Set(prev.map(norm))
  const nextSet = new Set(next.map(norm))
  // ⛔ No queued op, no cache change: the UI never shows a toggle that the next server answer would revert.
  if (!recordOps([...nextSet].filter((s) => !prevSet.has(s)), [...prevSet].filter((s) => !nextSet.has(s)))) return
  writeCache(next)
}

export function hasPendingFlagOps() {
  return Object.keys(readPending().ops).length > 0
}

/** The outbox as one request body, plus the snapshot that ackFlagOps needs to clear exactly what was sent. */
export function takeFlagOps() {
  const { ops } = readPending()
  const add = []
  const remove = []
  const sent = {}
  for (const [sym, o] of Object.entries(ops)) {
    if (o?.op === 'add') add.push(sym)
    else if (o?.op === 'remove') remove.push(sym)
    else continue
    sent[sym] = o.seq
  }
  return { add, remove, sent }
}

/** Clear the ops the server acknowledged — only those UNCHANGED since they were sent. */
export function ackFlagOps(sent) {
  const p = readPending()
  for (const [sym, seq] of Object.entries(sent || {})) {
    if (p.ops[sym] && p.ops[sym].seq === seq) delete p.ops[sym]
  }
  writePending(p)
}

/**
 * The server's answer is the truth; lay the still-pending ops on top and make that the cache. Order is kept: the
 * symbols already in this browser's copy keep their positions, new ones append in the server's order.
 *
 * Lane R1 #5: `serverOrder` = the account's list has an order the member made ("Edit order", any server
 * `sort_order` above 0). Then the SERVER's order is the list's order (so a reorder on one device reaches every
 * device), with pending adds after it. Without it, nothing changes.
 */
export function applyServerFlagged(serverSyms, ownerId, { serverOrder = false } = {}) {
  const { ops } = readPending()
  const want = new Set((serverSyms || []).map(norm).filter(Boolean))
  const adoptPending = ownerId != null && _adoptPendingFor === String(ownerId)
  if (adoptPending) for (const s of readFlagged()) { const k = norm(s); if (k) want.add(k) }
  for (const [sym, o] of Object.entries(ops)) {
    if (o?.op === 'add') want.add(sym)
    else if (o?.op === 'remove') want.delete(sym)
  }
  const out = []
  const seen = new Set()
  if (!serverOrder || _reorderInFlight) {
    for (const s of readFlagged()) {
      const k = norm(s)
      if (want.has(k) && !seen.has(k)) { out.push(s); seen.add(k) }
    }
  }
  for (const s of (serverSyms || [])) {
    const k = norm(s)
    if (want.has(k) && !seen.has(k)) { out.push(k); seen.add(k) }
  }
  for (const k of want) if (!seen.has(k)) { out.push(k); seen.add(k) }
  if (ownerId != null && !adoptPending) safeSetItem(FLAGGED_OWNER_KEY, String(ownerId))
  const prev = readFlagged()
  if (prev.length !== out.length || prev.some((s, i) => s !== out[i])) writeCache(out)
}

/**
 * A device that last ran the whole-set code holds flags the server may lack (a sync that failed, or flags the old
 * overwrite-on-load wiped from the server). Before its FIRST server answer under the new protocol, queue its cache as
 * ADDS so they are merged, never as a replacement. A cache that belongs to a different account is not adopted: it is
 * that account's, and the server answer replaces it.
 */
export function adoptLegacyCache(userId) {
  const owner = localStorage.getItem(FLAGGED_OWNER_KEY)
  if (owner != null) {
    // Another account signed in on this browser: its unsent ops are not this account's to apply.
    if (userId != null && owner !== String(userId)) localStorage.removeItem(FLAGGED_PENDING_KEY)
    return
  }
  const cached = readFlagged()
  const { ops } = readPending()
  // ⛔ Mark it only once the adds ARE in the outbox (which survives a failed send, so a retry never re-adopts). Marked
  // without them, the first server answer replaced this cache and the legacy flags were gone for good.
  if (!recordOps(cached.map(norm).filter((s) => s && !ops[s]), [])) {
    _adoptPendingFor = userId != null ? String(userId) : null
    return
  }
  _adoptPendingFor = null
  if (userId != null) safeSetItem(FLAGGED_OWNER_KEY, String(userId))
}

// A reorder this page made and has not heard back about: a sync answer that lands meanwhile carries the OLD order, so
// it must not put the rows back where they were (it keeps this browser's order instead).
let _reorderInFlight = 0

/** The member's own order for the SAME set (Edit order). False, and nothing written, when `arr` is not the set held:
 *  an order is never a way to add or remove a flag. */
export function reorderFlaggedCache(arr) {
  const prev = readFlagged()
  const next = Array.isArray(arr) ? arr : []
  const a = new Set(prev.map(norm))
  const b = new Set(next.map(norm))
  if (a.size !== b.size || next.length !== prev.length || [...b].some((s) => !a.has(s))) return false
  writeCache(next)
  return true
}

/** Hold the page's order against sync answers while a reorder write is out. Returns the release. */
export function holdFlaggedOrder() {
  _reorderInFlight += 1
  let done = false
  return () => { if (!done) { done = true; _reorderInFlight = Math.max(0, _reorderInFlight - 1) } }
}

/** Tests only. */
export function __resetFlaggedStoreForTests() { _adoptPendingFor = null; _reorderInFlight = 0 }

export function flaggedOwner() {
  return localStorage.getItem(FLAGGED_OWNER_KEY)
}

/** The cache AND the outbox as they stand, so a refused write can be taken back without queueing its inverse. */
export function snapshotFlagState() {
  return { cache: localStorage.getItem(FLAGGED_STORAGE_KEY), pending: localStorage.getItem(FLAGGED_PENDING_KEY) }
}

export function restoreFlagState(snap) {
  if (!snap) return
  if (snap.pending == null) { try { localStorage.removeItem(FLAGGED_PENDING_KEY) } catch { /* blocked */ } }
  else safeSetItem(FLAGGED_PENDING_KEY, snap.pending)
  if (snap.cache == null) { try { localStorage.removeItem(FLAGGED_STORAGE_KEY) } catch { /* blocked */ } }
  else safeSetItem(FLAGGED_STORAGE_KEY, snap.cache)
  window.dispatchEvent(new Event(FLAGGED_SYNC_EVENT))
}
