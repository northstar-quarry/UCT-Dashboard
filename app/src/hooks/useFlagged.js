import { reloadNativeWidgets } from '../lib/nativeBridge'
import { notePositiveMoment } from '../lib/reviewMoments'
import { useState, useEffect, useCallback, useMemo, useRef, useContext } from 'react'
import { AuthContext } from '../context/AuthContext'
import { readSuccessBody } from '../lib/responseBody'
import {
  FLAGGED_STORAGE_KEY as STORAGE_KEY, FLAGGED_SYNC_EVENT as SYNC_EVENT, readFlagged as read, writeFlagged as write,
  takeFlagOps, ackFlagOps, applyServerFlagged, adoptLegacyCache, hasPendingFlagOps,
  reorderFlaggedCache, holdFlaggedOrder,
} from './flaggedStore'

const DEBOUNCE_MS = 300
const RETRY_MS = 15000

// Module-level dedupe — every useFlagged instance shares these. Without them
// a page with N TickerPopups (e.g. breadth drill-list with 60+ rows) fired
// N parallel GET /flagged + N parallel POST /flagged/sync on mount, blowing
// past Chrome's parallel-stream cap and producing ERR_INSUFFICIENT_RESOURCES
// for unrelated requests on the page.
let _flaggedGetInflight = null   // shared Promise for /api/watchlists/flagged
let _hydratedFor = null          // the user id this page has reconciled with the server
let _syncUser = null             // whose account the outbox drains into (set by the mounted hook)
let _flushTimer = null
let _flushInflight = null
let _flushAgain = false

// ⛔ SERVER IS THE AUTHORITY (P0 2026-12: a fresh device's empty copy ERASED the account's flags on sign-in).
// The page never posts its whole set. It posts the outbox (adds/removes this device made), and the server's answer
// — the account's full set after those ops — becomes the cache with any still-unsent ops laid over it. An empty
// outbox still asks: that is how a new device LEARNS the account's flags. See flaggedStore.js.
function flushFlagOps() {
  if (!_syncUser) return Promise.resolve(null)
  if (_flushInflight) { _flushAgain = true; return _flushInflight }
  const userId = _syncUser.id
  const { add, remove, sent } = takeFlagOps()
  _flushInflight = fetch('/api/watchlists/flagged/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ add, remove }),
  })
    .then((r) => (r.ok ? readSuccessBody(r) : { ok: false, status: r.status }))
    .catch((error) => ({ ok: false, error }))
    .then((res) => {
      _flushInflight = null
      // A different account signed in while this was in flight: its answer is not this cache's.
      if (!_syncUser || _syncUser.id !== userId) return res
      if (res.ok && res.body && Array.isArray(res.body.items)) {
        ackFlagOps(sent)
        if (add.length || remove.length) reloadNativeWidgets() // Flagged is the phone widget's list
        if (add.length) notePositiveMoment('watchlist_add') // the phone app may ask for a store rating (lib/reviewPrompt.js)
        applyServerFlagged(res.body.items.map((i) => i?.sym).filter(Boolean), userId,
          { serverOrder: hasOwnOrder(res.body.items) })
        _hydratedFor = userId
        if (_flushAgain || hasPendingFlagOps()) { _flushAgain = false; scheduleFlush() }
      } else {
        // Offline or refused: the ops stay in the outbox (localStorage) and go with the next attempt.
        _flushAgain = false
        clearTimeout(_flushTimer)
        _flushTimer = setTimeout(flushFlagOps, RETRY_MS)
      }
      return res
    })
  return _flushInflight
}

/** The account's Flagged list has an order the member made (Lane R1 #5: `reorder_flagged` writes 1-based positions). */
const hasOwnOrder = (items) => Array.isArray(items) && items.some((i) => Number(i?.sort_order) > 0)

/**
 * Lane R1 #5: put Flagged in the member's own order ("Edit order"): every star on this page follows at once, the
 * server is told (`PUT /api/watchlists/flagged/reorder`, an order only, never a set), and every other device takes it
 * on its next sync. Resolves true when the server took it; on a refusal this page goes back to the order it had.
 */
export async function reorderFlagged(syms) {
  const before = read()
  if (!reorderFlaggedCache(syms)) return false
  const release = holdFlaggedOrder()
  try {
    const r = await fetch('/api/watchlists/flagged/reorder', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbols: syms }),
    })
    if (!r || !r.ok) throw new Error(`reorder ${r?.status}`)
    reloadNativeWidgets()   // Flagged is the phone widget's list
    return true
  } catch {
    const now = read()
    reorderFlaggedCache(before.filter((s) => now.includes(s)).concat(now.filter((s) => !before.includes(s))))
    return false
  } finally {
    release()
  }
}

function scheduleFlush(ms = DEBOUNCE_MS) {
  clearTimeout(_flushTimer)
  _flushTimer = setTimeout(() => { flushFlagOps() }, ms)
}

// Test seam: a fresh page.
export function __resetFlaggedSyncForTests() {
  clearTimeout(_flushTimer)
  _flaggedGetInflight = null
  _hydratedFor = null
  _syncUser = null
  _flushTimer = null
  _flushInflight = null
  _flushAgain = false
}

/** The Flagged list's name wherever it is shown (owner 2026-12-27: "Flagged List", never the member's own name). */
export const FLAGGED_LIST_LABEL = 'Flagged List'
/** A name the app made for the Flagged list, not one the member chose: "Flagged", "Flagged List", and the legacy
 *  "Flagged (<anyone's name>)" — matched by shape, since a stored legacy name need not match today's display name. */
export const isAutoFlaggedName = (name) => /^\s*flagged(\s+list)?(\s*\(.*\))?\s*$/i.test(String(name || ''))

export function useFlagged() {
  const [flagged, setFlagged] = useState(read)
  const [isShared, setIsShared] = useState(false)
  const [flaggedName, setFlaggedName] = useState(null) // null = use default
  // Defensive: `useContext` (not `useAuth`) so a consumer rendered outside an
  // AuthProvider — e.g. a unit test of a result row — gets `user = undefined`
  // and the server-sync guards below simply no-op, instead of throwing. In the
  // app this is always inside the provider, so behaviour is unchanged.
  const ctx = useContext(AuthContext)
  const user = ctx?.user
  const mountedRef = useRef(true)

  // Stay in sync across components on the same page — and across TABS.
  //
  // `SYNC_EVENT` is a same-window custom event, so it never crossed tabs. That was
  // survivable while `isFlagged` re-read localStorage on every call: a star drawn
  // in this tab would eventually reflect another tab's write, even though the
  // `flagged` ARRAY driving the Flagged list stayed stale — an inconsistency, but
  // a quiet one. Now that both read from the same state, the browser's own
  // `storage` event (which fires only in the OTHER tabs) closes it properly
  // instead of leaving half the UI fresh and half stale.
  useEffect(() => {
    const sync = () => {
      setFlagged(read())
      // A write from outside this hook (the Agent's host) queued ops too: drain them the same way.
      if (_syncUser && hasPendingFlagOps()) scheduleFlush()
    }
    const onStorage = (e) => { if (!e.key || e.key === STORAGE_KEY) sync() }
    window.addEventListener(SYNC_EVENT, sync)
    window.addEventListener('storage', onStorage)
    // A write between this component's first render (`useState(read)`) and this effect fired its event before anyone
    // here listened: re-read once now, so a consumer that mounts as a flag lands (the Screener's Flagged button,
    // mounted in the list head by the first Shift+F) never keeps the stale copy. Same array kept when nothing moved.
    setFlagged((prev) => { const now = read(); return now.join() === prev.join() ? prev : now })
    return () => {
      window.removeEventListener(SYNC_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  // Cleanup
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Debounced server sync: drains the outbox the store's write just filled.
  const syncToServer = useCallback(() => {
    if (!user) return
    scheduleFlush()
  }, [user])

  // On mount (when logged in): fetch server state + initial sync. Both calls
  // are module-level deduped so N concurrent useFlagged consumers (one per
  // TickerPopup, dozens-to-hundreds on a populated drill-list) make at most
  // ONE network request per page.
  useEffect(() => {
    if (!user) return
    _syncUser = user
    if (!_flaggedGetInflight) {
      // TERM-033: a TAGGED outcome. It used to be `.then(r => r.json()).catch(() => null)`,
      // which also parsed a non-OK answer's error body as the list's metadata. The flagged
      // LIST itself is local; this read only fetches its display name and shared flag, so a
      // failed read keeps both as they are, and lets the next mount ask again.
      _flaggedGetInflight = fetch('/api/watchlists/flagged')
        .then((r) => (r.ok ? readSuccessBody(r) : { ok: false, status: r.status }))
        .catch((error) => ({ ok: false, error }))
        .then((read) => {
          if (!read.ok) _flaggedGetInflight = null
          return read
        })
    }
    _flaggedGetInflight.then((read) => {
      if (!read.ok || !read.body || !mountedRef.current) return
      const data = read.body
      setIsShared(!!data.is_public)
      // Auto-generated names (the plain "Flagged", or the legacy "Flagged (Name)"
      // some accounts still have stored) are treated as "no custom name" → the UI
      // shows a clean "Flagged". Only a genuinely user-chosen name is surfaced.
      if (data.name && !isAutoFlaggedName(data.name)) {
        setFlaggedName(data.name)
      }
    })
    // First load for this account on this page: reconcile with the server ONCE (never a whole-set push).
    if (_hydratedFor !== user.id) {
      adoptLegacyCache(user.id)
      flushFlagOps()
    }
  }, [user])

  const toggle = useCallback((sym) => {
    const prev = read()
    write(prev.includes(sym) ? prev.filter(s => s !== sym) : [...prev, sym])
    syncToServer()
  }, [syncToServer])

  const remove = useCallback((sym) => {
    write(read().filter(s => s !== sym))
    syncToServer()
  }, [syncToServer])

  // Clear every flag at once — used after the screener moves a flagged batch into
  // a watchlist, so the staging set empties in one write (not N events).
  const clearAll = useCallback(() => {
    write([])
    syncToServer()
  }, [syncToServer])

  // ⛔ THIS IS CALLED ONCE PER ROW, PER RENDER, AND THE LIST RE-RENDERS EVERY
  // QUOTE TICK. It used to be `read().includes(sym)` — a `localStorage.getItem`
  // plus a `JSON.parse` plus an O(k) scan, per row. On a 1,872-row Russell 2000
  // that is ~1,900 synchronous storage reads and parses PER SECOND, on the main
  // thread, re-deriving a value that had not changed.
  //
  // The `flagged` state above is already the same array, kept in sync by the
  // SYNC_EVENT listener and by every writer in this hook — so a Set derived from
  // it answers identically without touching storage. The membership test is now
  // O(1) and the parse happens once per actual change.
  //
  // ⚠️ The old comment said "reads fresh from localStorage — always accurate
  // inside event handlers". It stays accurate: `write()` dispatches SYNC_EVENT
  // synchronously, and the listener calls `setFlagged(read())`, so state and
  // storage never diverge across a render boundary. What a stale read could
  // previously catch — another TAB's write — is handled by the `storage` listener
  // added above, which keeps the array and the membership test equally fresh.
  const flaggedSet = useMemo(() => new Set(flagged), [flagged])
  const isFlagged = useCallback((sym) => flaggedSet.has(sym), [flaggedSet])

  const toggleShare = useCallback(() => {
    if (!user) return
    const next = !isShared
    setIsShared(next)
    fetch('/api/watchlists/flagged/share', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_public: next }),
    }).catch(() => {
      // Revert on failure
      if (mountedRef.current) setIsShared(!next)
    })
  }, [user, isShared])

  const renameFlagged = useCallback((newName) => {
    if (!user) return
    const trimmed = newName.trim()
    if (!trimmed) return
    setFlaggedName(trimmed)
    fetch('/api/watchlists/flagged/rename', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: trimmed }),
    }).catch(() => {})
  }, [user])

  return { flagged, toggle, remove, clearAll, isFlagged, isShared, toggleShare, flaggedName, renameFlagged }
}
