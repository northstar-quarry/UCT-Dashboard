// app/src/components/chart/useTracingsSync.js — cross-device sync for Tracings.
//
// Mount ONCE on the charts surface. Bridges the (synchronous, localStorage-backed)
// drawingsStore tracings layer to the server, so a user's sheets follow them
// across devices.
//
// S5 CP4 (GATE-S5-PERSISTENCE-USER-STATE) added a SECOND implementation behind
// `TRACINGS_STORE_ENABLED` (./tracingsStoreFlag.js, a compiled constant,
// defaulting OFF — CP5 is the certification gate that would flip it). While
// OFF, `useTracingsSync` is `useTracingsSyncViaPreferences`, UNCHANGED byte
// for byte from before CP4. The two implementations are kept side by side
// rather than threading a runtime branch through one function, because the
// pre-existing implementation's own hard-won invariants (MOB-09's
// only-advance-on-confirmed-write, the ordering guard against two in-flight
// pushes confirming out of turn) are exactly the kind of thing a shared
// conditional silently erodes over time.
import { useEffect, useRef, useCallback } from 'react'
import usePreferences, { parsePref } from '../../hooks/usePreferences'
import * as drawingsStore from './drawingsStore'
import { TRACINGS_STORE_ENABLED } from './tracingsStoreFlag'
import { prefsUser } from '../../lib/prefsSession'
import { OWNER_KEY } from '../../lib/persistence/memberOwner'
import { readUnclaimedTracings, claimUnclaimedTracings } from '../../lib/persistence/memberScope'

const PREF_KEY = 'tracings_doc'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = [PREF_KEY]
const HW_KEY = 'uct-tracings-sync-hw'        // localStorage: last server updatedAt this browser has seen
const PUSH_DEBOUNCE_MS = 1500

function readHW() {
  try { return Number(localStorage.getItem(HW_KEY)) || 0 } catch { return 0 }
}
function writeHW(ts) {
  try { localStorage.setItem(HW_KEY, String(ts)) } catch { /* quota — sync still works in-session */ }
}

/** Does a server tracings document actually carry anything?
 *
 *  ⛔ AN EMPTY DOCUMENT IS NOT CONTENT. Treating `{}` or `{sheets: []}` as
 *  content would make the heal fire on every load for a user who has never drawn
 *  anything, re-importing nothing forever. Shape-tolerant on purpose: it reads
 *  whatever array-ish members the export carries rather than pinning one key,
 *  so a change to the export shape degrades to "no heal" instead of a crash.
 */
export function hasTracingContent(doc) {
  if (!doc || typeof doc !== 'object') return false
  for (const v of Object.values(doc)) {
    if (Array.isArray(v) && v.length > 0) return true
    if (v && typeof v === 'object' && Object.keys(v).length > 0) return true
  }
  return false
}

// ─── ONE ACCOUNT'S SHEETS (Lane O1, 2026-12-20) ─────────────────────────────────
//
// ⛔⛔ This device's sheets are pushed only into the account they belong to. Before Lane O, account B signing in on a
// browser account A had used found A's sheets as "this device's copy" and pushed them into B's account. The storage
// itself is now one account's (lib/persistence/memberScope.js swaps it on every change of member); this is the second
// lock, at the door that sends: the live keys must not be recorded as ANOTHER account's (or a signed-out one's). Fail
// closed: nothing is sent, nothing is adopted over them, and the push stays owed.
function liveSheetsAreForeign() {
  let mark = null
  try { mark = localStorage.getItem(OWNER_KEY) } catch { return true }
  if (mark == null) return false                    // no record at all: storage the reconcile never ran on (tests)
  const me = prefsUser()
  return me == null || mark !== String(me)
}

/** Every id a tracings export names, but the shared default sheet's ('default' is every account's first sheet). */
function tracingIds(doc, drawingsMaps) {
  const ids = new Set()
  for (const t of (doc && Array.isArray(doc.tracings) ? doc.tracings : [])) if (t && t.id && t.id !== 'default') ids.add(String(t.id))
  for (const m of drawingsMaps) {
    if (!m || typeof m !== 'object') continue
    for (const list of Object.values(m)) for (const d of (Array.isArray(list) ? list : [])) if (d && d.id) ids.add(String(d.id))
  }
  return ids
}

/** ⭐ The UNCLAIMED sheets (a browser from before Lane O whose owner nothing on the device recorded) are released to
 *  this account only when ITS SERVER COPY names the same sheets or drawings: the server says whose they are. */
export function claimVerifiedTracings(serverDoc) {
  const raw = readUnclaimedTracings()
  if (!raw['uct-chart-tracings'] && !raw['uct-chart-drawings']) return false
  const parse = (v) => { try { return JSON.parse(v || 'null') } catch { return null } }
  const localDoc = parse(raw['uct-chart-tracings'])
  const local = tracingIds(localDoc, [parse(raw['uct-chart-drawings']), ...Object.values((localDoc && localDoc.archive) || {})])
  if (!local.size || !serverDoc) return false
  const server = tracingIds(serverDoc, Object.values(serverDoc.byTracing || {}))
  let match = false
  for (const id of local) if (server.has(id)) { match = true; break }
  if (!match) return false
  if (!claimUnclaimedTracings(prefsUser())) return false
  drawingsStore.reloadFromStorage()
  return true
}

function useTracingsSyncViaPreferences() {
  const { prefs, setPref, loading, readFailed } = usePreferences(true, { keys: PREF_KEYS })
  const hydratedRef = useRef(false)
  const pushTimerRef = useRef(null)
  const lastPushedRef = useRef(0)
  const lastAttemptedRef = useRef(0)   // newest stamp handed to the server, confirmed or not
  const dirtyRef = useRef(false)       // an unconfirmed push is still owed to the server

  const flushPush = useCallback(async () => {
    if (pushTimerRef.current) { clearTimeout(pushTimerRef.current); pushTimerRef.current = null }
    // ⛔ (Lane O1) never another account's sheets: refused, and still owed
    if (liveSheetsAreForeign()) { dirtyRef.current = true; return }
    // Monotonic timestamp: never emit one <= the last we pushed (clock-skew guard),
    // so our own writes always read as newer than what we last put on the server.
    // Strictly monotonic across ATTEMPTS, not just confirmed pushes: a failed
    // push does not advance `lastPushedRef`, so keying off that alone would let
    // two attempts share a stamp and make "is this the newest attempt?" — the
    // question the dirty flag turns on — unanswerable.
    const updatedAt = Math.max(Date.now(), lastPushedRef.current + 1, lastAttemptedRef.current + 1)
    lastAttemptedRef.current = updatedAt
    const ok = await setPref(PREF_KEY, { updatedAt, doc: drawingsStore.exportTracings() })
    // ⛔ MOB-09 — THE HIGHWATERMARK MOVES ONLY ON A CONFIRMED WRITE, AND THE
    // TWO FAILURE DIRECTIONS ARE NOT SYMMETRIC.
    //
    // This used to run `writeHW(updatedAt)` BEFORE an unawaited `setPref`. The
    // highwatermark is a claim about what the SERVER has seen, and it was being
    // advanced on the strength of a request nobody checked. Any failed push --
    // offline, a 5xx, a tab closed mid-flight -- left the browser asserting it
    // had already seen version T while the server still held T-1. The adopt gate
    // is a strict `server.updatedAt > hw`, so from that moment the device could
    // NEVER adopt: the server holds drawings and this browser will not take them.
    // Observed live before the fix (server: two SPY drawings, device: none).
    //
    // Failing to advance costs one redundant adopt on the next load. Advancing
    // wrongly costs the user their drawings, silently and permanently. So the
    // write is awaited and the mark only moves on `true`.
    // ⛔ A STALE ACKNOWLEDGEMENT MUST NOT REGRESS NEWER STATE. Two pushes can be
    // in flight (a slow one, then a debounced newer one), and they can confirm
    // out of order. Advancing on any `ok` would let the OLDER response walk the
    // mark backwards from 101 to 100 and re-open the adopt gate against a
    // document the server has already superseded. The mark therefore only ever
    // moves FORWARD, and only for the push that actually carries the newest
    // stamp this hook has emitted.
    if (ok) {
      if (updatedAt > lastPushedRef.current) {
        lastPushedRef.current = updatedAt
        writeHW(updatedAt)
      }
      // Only the NEWEST attempt may declare us clean. An older push confirming
      // late says nothing about the newer one that is still unacknowledged.
      if (updatedAt === lastAttemptedRef.current) dirtyRef.current = false
    } else if (updatedAt === lastAttemptedRef.current) {
      // ⭐ EXPLICITLY DIRTY, NOT MERELY "not advanced". The document is still
      // owed to the server, and saying so is what makes the retry legitimate
      // rather than accidental. Nothing is scheduled here on purpose — retry
      // rides triggers that already exist (the next store change, the unmount
      // flush, the next mount's hydrate), so a server that stays down produces
      // one attempt per real event and never a timer storm.
      dirtyRef.current = true
    }
  }, [setPref])

  const schedulePush = useCallback(() => {
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    pushTimerRef.current = setTimeout(flushPush, PUSH_DEBOUNCE_MS)
  }, [flushPush])

  // Until the account's boards are read, a line this browser lacks may still be on one of them (`idsOnBoards`).
  useEffect(() => { drawingsStore.awaitBoards(true); return () => drawingsStore.awaitBoards(false) }, [])

  // Hydrate from the server exactly once, newer-wins.
  useEffect(() => {
    // ⛔ (Lane M1, 2026-12-20) NOT ON A REFUSED READ. A refused read is served as `{}`: "no server copy" is then a
    // guess, and the push below stamped this device's (possibly older) tracings `Date.now()` over the account's newer
    // ones, which every other device then adopted as newest. Hydrate waits for a read that answered.
    if (loading || readFailed || hydratedRef.current) return
    // ⛔ (Lane O1) storage recorded as another account's: nothing is adopted over it or pushed from it
    if (liveSheetsAreForeign()) return
    hydratedRef.current = true
    drawingsStore.awaitBoards(false)
    const server = parsePref(prefs[PREF_KEY], null)   // { updatedAt, doc } | null
    const serverUsable = !!(server && server.doc && typeof server.updatedAt === 'number')
    // the unclaimed sheets this account's server copy names are this account's (before the mark is read: they bring it)
    if (serverUsable) claimVerifiedTracings(server.doc)
    const hw = readHW()
    // ⛔ AND THE REPAIR SHIPS WITH THE ORDERING FIX, because the ordering fix
    // alone helps only browsers that have not already gone wrong. A device whose
    // highwatermark was advanced by the old code is pinned FOREVER by the strict
    // `>` gate -- it is exactly the population that needs healing.
    //
    // The second clause is the heal: the server holds tracings and we hold NONE.
    // There is no interpretation of that state in which refusing to adopt is
    // right, and no local content to lose by adopting. It is deliberately NOT a
    // general "server wins" -- a device with its own content still obeys the
    // highwatermark, so this cannot resurrect a document the user deleted here.
    const serverHasContentWeLack =
      serverUsable && !drawingsStore.hasLocalTracingContent() && hasTracingContent(server.doc)
    if (serverUsable && (server.updatedAt > hw || serverHasContentWeLack)) {
      drawingsStore.importTracings(server.doc)         // adopt the newer cloud copy
      // Never move the mark BACKWARDS while healing: a stale server copy must not
      // re-open the adopt gate on every load.
      writeHW(Math.max(server.updatedAt, hw))
      lastPushedRef.current = Math.max(server.updatedAt, hw)
      return
    }
    // Our copy is source of truth (no server copy, or ours is not older) — share it.
    if (drawingsStore.hasLocalTracingContent()) schedulePush()
  }, [loading, readFailed, prefs, schedulePush])

  // ⭐ (Lane X2, 2026-12-20) ANOTHER DEVICE'S NEWER SHEETS, WHILE THIS PAGE IS OPEN. lib/memberSync.js re-reads
  // `tracings_doc` when another device changed it; a copy newer than every stamp this browser has seen or sent is
  // adopted under the same newer-wins gate as the hydrate. ⛔ Never over a drawing of this device's that the server has
  // not confirmed (a push scheduled or owed): that push goes, and the newest document wins, as before. An import is
  // not a local edit, so it never echoes back as a push (drawingsStore does not bump the change signal for it).
  useEffect(() => {
    if (!hydratedRef.current || loading || readFailed) return
    if (pushTimerRef.current || dirtyRef.current || liveSheetsAreForeign()) return
    const server = parsePref(prefs[PREF_KEY], null)
    if (!server || !server.doc || typeof server.updatedAt !== 'number') return
    if (server.updatedAt <= readHW() || server.updatedAt <= lastAttemptedRef.current) return
    drawingsStore.importTracings(server.doc)
    writeHW(server.updatedAt)
    lastPushedRef.current = server.updatedAt
  }, [loading, readFailed, prefs])

  // Push on any local change (debounced), and flush a pending push on unmount.
  useEffect(() => {
    const unsub = drawingsStore.subscribeAnyChange(() => {
      if (hydratedRef.current) schedulePush()          // don't push before reconciling with the server
    })
    return () => {
      unsub()
      // Don't drop a debounced push on navigate-away — and take ONE more run at
      // a push the server never confirmed. Bounded by construction: unmount
      // happens once per mount, so a server that stays down costs one attempt
      // per visit, never a retry loop.
      if (pushTimerRef.current || dirtyRef.current) flushPush()
    }
  }, [schedulePush, flushPush])

  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// S5 CP4 — the dedicated-store implementation. DARK while
// TRACINGS_STORE_ENABLED is false; nothing below this line ever runs in that
// state (the top-level useTracingsSync() branches before calling it).
// ─────────────────────────────────────────────────────────────────────────────

const REV_KEY = 'uct-tracings-sync-rev'   // localStorage: last server revision this browser has confirmed

function readRev() {
  try { return Number(localStorage.getItem(REV_KEY)) || 0 } catch { return 0 }
}
function writeRev(rev) {
  try { localStorage.setItem(REV_KEY, String(rev)) } catch { /* quota — sync still works in-session */ }
}

async function fetchTracings() {
  const res = await fetch('/api/tracings', { credentials: 'include' })
  if (!res.ok) return null
  return res.json()   // { doc: <JSON text> | null, revision: int | null, updatedAt }
}

/**
 * A-1/A-2: the CAS baseline is the server's own REVISION COUNTER, not a
 * client timestamp. This is a strictly safer property than the preferences
 * path's monotonic-stamp scheme: two pushes in this browser are never
 * in flight at once (one debounce timer, awaited to completion before the
 * next can fire), so there is no out-of-order-confirmation case to guard —
 * a 409 unambiguously means another writer landed since OUR last confirmed
 * revision, full stop.
 *
 * A-5: Tracings has no server-side appender (nothing but this hook ever
 * writes the document), so there is no benign server-side change a 409
 * could represent — fork-on-every-409 is therefore honest, not a
 * simplification: ADOPT the server's copy as the new baseline rather than
 * attempt to reconcile, exactly mirroring the preferences path's own
 * adopt-the-cloud-copy behavior on a fresher server document.
 *
 * A-9: the member-facing vocabulary for a queued/blocked write
 * (`unsyncedCopy.js`) is reserved for CP5, when this path first becomes
 * visible to a member — CP4 has no UI of its own to attach it to.
 */
function useTracingsSyncViaStore() {
  const hydratedRef = useRef(false)
  const pushTimerRef = useRef(null)
  const lastPushedRevRef = useRef(0)
  const dirtyRef = useRef(false)

  const flushPush = useCallback(async () => {
    if (pushTimerRef.current) { clearTimeout(pushTimerRef.current); pushTimerRef.current = null }
    if (liveSheetsAreForeign()) { dirtyRef.current = true; return }   // (Lane O1) see the preferences path
    const doc = JSON.stringify(drawingsStore.exportTracings())
    const expectedRevision = lastPushedRevRef.current || null
    let res
    try {
      res = await fetch('/api/tracings', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc, expectedRevision }),
      })
    } catch {
      dirtyRef.current = true
      return
    }
    if (res.status === 409) {
      // A-5 fork: adopt the server's copy as our new baseline.
      const server = await fetchTracings()
      if (server && server.revision) {
        try { drawingsStore.importTracings(JSON.parse(server.doc)) } catch { /* malformed remote doc — leave local as-is */ }
        lastPushedRevRef.current = server.revision
        writeRev(server.revision)
      }
      dirtyRef.current = false
      return
    }
    if (!res.ok) {
      dirtyRef.current = true
      return
    }
    const result = await res.json()
    if (result.revision > lastPushedRevRef.current) {
      lastPushedRevRef.current = result.revision
      writeRev(result.revision)
    }
    dirtyRef.current = false
  }, [])

  const schedulePush = useCallback(() => {
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current)
    pushTimerRef.current = setTimeout(flushPush, PUSH_DEBOUNCE_MS)
  }, [flushPush])

  useEffect(() => { drawingsStore.awaitBoards(true); return () => drawingsStore.awaitBoards(false) }, [])   // (as above)

  // Hydrate from the server exactly once, newer-wins by revision.
  useEffect(() => {
    if (hydratedRef.current) return
    hydratedRef.current = true
    let cancelled = false
    ;(async () => {
      const server = await fetchTracings()
      if (cancelled || liveSheetsAreForeign()) return
      if (server) drawingsStore.awaitBoards(false)
      let parsedDoc = null
      if (server && server.doc) {
        try { parsedDoc = JSON.parse(server.doc) } catch { parsedDoc = null }
      }
      const serverUsable = !!(server && parsedDoc && typeof server.revision === 'number')
      if (serverUsable) claimVerifiedTracings(parsedDoc)
      const rev = readRev()
      const serverHasContentWeLack =
        serverUsable && !drawingsStore.hasLocalTracingContent() && hasTracingContent(parsedDoc)
      if (serverUsable && (server.revision > rev || serverHasContentWeLack)) {
        drawingsStore.importTracings(parsedDoc)
        writeRev(Math.max(server.revision, rev))
        lastPushedRevRef.current = Math.max(server.revision, rev)
        return
      }
      if (serverUsable) lastPushedRevRef.current = Math.max(server.revision, rev)
      if (drawingsStore.hasLocalTracingContent()) schedulePush()
    })()
    return () => { cancelled = true }
  }, [schedulePush])

  // Push on any local change (debounced), and flush a pending push on unmount.
  useEffect(() => {
    const unsub = drawingsStore.subscribeAnyChange(() => {
      if (hydratedRef.current) schedulePush()
    })
    return () => {
      unsub()
      if (pushTimerRef.current || dirtyRef.current) flushPush()
    }
  }, [schedulePush, flushPush])

  return null
}

export default function useTracingsSync() {
  // ⛔ TRACINGS_STORE_ENABLED IS A COMPILED CONSTANT, NEVER RUNTIME STATE —
  // this branch is identical on every render of a given build, so it does not
  // violate the rules of hooks (the hook CALL SEQUENCE for any one mounted
  // instance never changes). See tracingsStoreFlag.js.
  if (TRACINGS_STORE_ENABLED) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useTracingsSyncViaStore()
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useTracingsSyncViaPreferences()
}
