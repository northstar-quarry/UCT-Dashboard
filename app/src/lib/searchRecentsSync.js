// app/src/lib/searchRecentsSync.js — the member's recent search picks follow them to every device (Lane RC, 2026-12-23).
//
// The list itself stays where it always was, `mobileRecents.js` (localStorage, member-scoped by memberScope.js): every
// reader (the command palette, the phone chart's symbol sheet, the app's quick-action menu) keeps reading it, at once
// and offline. This module keeps that copy and ONE server preference, `search_recents` (a JSON list, newest first, at
// most SEARCH_RECENTS_MAX distinct safe symbols; `api/routers/auth.py::_validate_search_recents`), in step:
//   * FIRST SYNC ON A DEVICE (no base recorded): the union, the server's order first, capped.
//   * AFTER THAT the server is the authority, and only what was done HERE since the last agreed list (the base) is laid
//     over it: picks go in front; a Clear here removes what was agreed, never what another device added since.
//   * a write that fails (offline, a pod swap) leaves the base where it was, so the next run sends the picks again: the
//     next pick, the next open, or the browser coming back online.
//   * a stored value that is not a list is never saved over.
//
// ⛔ NO REQUEST OF ITS OWN. It reads the preferences the app shell already read (SWR's cache, with revalidation on mount
// switched off below) and writes only when the list changed. It is mounted only by surfaces that SHOW recents: the
// palette's lazy kit (components/search/paletteSearchKit.js, loaded when the palette first opens) and the phone symbol
// sheet. Nothing here is in the entry or the palette's always-mounted chunk.
import { createElement, useEffect } from 'react'
import { SWRConfig, useSWRConfig } from 'swr'
import usePreferences from '../hooks/usePreferences'
import { beginPrefsOp } from './prefsSession'
import { listRecents, RECENTS_KEY } from '../pages/charts/mobile/mobileRecents'

export const SEARCH_RECENTS_KEY = 'search_recents'
/** Symbols kept, newest first. Equal to mobileRecents' CAP and to the server's `_SEARCH_RECENTS_MAX`. */
export const SEARCH_RECENTS_MAX = 20
/** A storable symbol. The server's `_SEARCH_RECENT_SYMBOL` is the same pattern (tests/test_search_recents_pref.py). */
export const SEARCH_RECENT_SYMBOL = /^[A-Z0-9^][A-Z0-9.\-^=:/_!]{0,23}$/
/** The list this device and the server last agreed on (member-scoped like the list: memberScope.js). */
export const RECENTS_BASE_KEY = 'uct.charts.mobileRecents.base'
/** A pick is written this long after the last one, so a burst of picks is one request. */
export const WRITE_DEBOUNCE_MS = 1500
/** usePreferences' PREFS_URL, the SWR key of the preferences the app shell read (pinned equal by the test). Spelled here,
 *  not imported: many suites mock usePreferences with a few exports, and a missing one throws when it is read. */
export const PREFS_KEY = '/api/auth/preferences'

/** Pure: a value as a clean list (strings that are symbols, uppercase as stored, no repeats, capped); null = not a list. */
export function cleanRecents(v) {
  if (!Array.isArray(v)) return null
  const out = []
  for (const s of v) {
    if (typeof s !== 'string' || !SEARCH_RECENT_SYMBOL.test(s) || s.startsWith('ECON:') || out.includes(s)) continue
    out.push(s)
    if (out.length >= SEARCH_RECENTS_MAX) break
  }
  return out
}

const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i])
const capped = (list) => cleanRecents(list) || []

/**
 * Pure: the list both copies should hold. `server` and `local` are clean lists; `base` is the list last agreed here, or
 * null when this device has never synced (the first sign-in on it).
 */
export function mergeRecents(server, local, base) {
  if (!Array.isArray(base)) return capped([...server, ...local])
  // The picks made here since the base: the shortest head of `local` that, put in front of the base, gives `local`
  // (pushRecent moves a pick to the front and keeps the rest in order, capped).
  for (let i = 0; i <= local.length; i += 1) {
    const head = local.slice(0, i)
    const rest = base.filter((x) => !head.includes(x)).slice(0, SEARCH_RECENTS_MAX - i)
    if (same(rest, local.slice(i))) return capped([...head, ...server])
  }
  // The local list no longer descends from the base: it was cleared here (and maybe picked into again). What was
  // agreed goes; what another device added since stays, behind this device's picks.
  return capped([...local, ...server.filter((x) => !base.includes(x))])
}

/** The stored preference as a list: [] when unset or cleared, null when it holds something else (left alone). */
export function readServerRecents(raw) {
  if (raw === undefined || raw === null || raw === '') return []
  let v = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { return null } }
  return cleanRecents(v)
}

function readBase() {
  try {
    const raw = localStorage.getItem(RECENTS_BASE_KEY)
    return raw == null ? null : cleanRecents(JSON.parse(raw))
  } catch { return null }
}
function writeLocal(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)) } catch { /* private mode: the list stays as it was */ }
}

// ─── one sync at a time, for the page (it outlives the surface that asked: a pick closes the palette) ──────────────
let ctx = null          // { readPrefs, setPrefMerged, onRecents, ready }
let timer = null
let inFlight = false
let failed = false      // the last write did not land: wait for a pick, an open or `online` before trying again

export function scheduleRecentsSync(delay = 0) {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; syncRecentsNow() }, delay)
}

/** One run: bring the local copy and the server's into step. Returns the promise of the write, if one was sent. */
export function syncRecentsNow() {
  const c = ctx
  if (!c || !c.ready || inFlight || failed || typeof c.setPrefMerged !== 'function') return undefined
  // nothing before the app's own read has put the account's preferences in the cache
  const prefs = c.readPrefs()
  if (!prefs || typeof prefs !== 'object') return undefined
  const server = readServerRecents(prefs[SEARCH_RECENTS_KEY])
  if (server === null) return undefined                    // not a list: never saved over
  const local = capped(listRecents())
  const base = readBase()
  const next = mergeRecents(server, local, base)
  if (!same(next, local)) {
    writeLocal(RECENTS_KEY, next)
    c.onRecents?.(next)
  }
  if (same(next, server)) {
    writeLocal(RECENTS_BASE_KEY, next)
    return undefined
  }
  const op = beginPrefsOp()
  let sent = null
  inFlight = true
  const p = Promise.resolve(c.setPrefMerged(SEARCH_RECENTS_KEY, (cur) => {
    const s = readServerRecents(cur)
    if (s === null) return undefined
    const t = mergeRecents(s, local, base)
    if (same(t, s)) return undefined
    sent = t
    return t
  }, op))
  return p.then((r) => {
    inFlight = false
    if (op.stale()) return
    if (sent === null || (r && r.ok && !r.stale)) {
      if (sent) writeLocal(RECENTS_BASE_KEY, sent)
      return
    }
    failed = true
  }, () => { inFlight = false; failed = true })
}

/** Tests only. */
export function __resetRecentsSyncForTests() {
  if (timer) clearTimeout(timer)
  ctx = null; timer = null; inFlight = false; failed = false
}
/** Tests only: what a mounted SearchRecentsSync would hand the module. */
export function __setRecentsSyncContextForTests(c) { ctx = c }

function SyncInner({ recents, onRecents }) {
  const { cache } = useSWRConfig()
  const { prefs, setPrefMerged, loading, readFailed, provisional } = usePreferences(true, { keys: [SEARCH_RECENTS_KEY] })
  const raw = prefs?.[SEARCH_RECENTS_KEY]
  const ready = !loading && !readFailed && !provisional
  useEffect(() => {
    ctx = { readPrefs: () => cache?.get?.(PREFS_KEY)?.data, setPrefMerged, onRecents, ready }
    if (ready) scheduleRecentsSync(0)
  }, [cache, setPrefMerged, onRecents, ready, raw])
  // a pick or a Clear here: written through, debounced (keyed on the list's value: a reader may hand a new array
  // every render)
  const sig = Array.isArray(recents) ? recents.join(',') : ''
  useEffect(() => {
    failed = false
    if (ready) scheduleRecentsSync(WRITE_DEBOUNCE_MS)
  }, [sig]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const back = () => { failed = false; scheduleRecentsSync(0) }
    window.addEventListener('online', back)
    return () => {
      window.removeEventListener('online', back)
      // A pick closes the surface in the same render that stores it, so this component never sees it: the write
      // leaves after the surface is gone, from the module's own timer.
      failed = false
      scheduleRecentsSync(WRITE_DEBOUNCE_MS)
    }
  }, [])
  return null
}

// Mounting a reader must never cost a request: the preferences are the app shell's read (opening the search is
// network-silent, CommandPalette.test.jsx).
const QUIET = { revalidateOnMount: false, revalidateIfStale: false }

/** Renders nothing. `recents`: the list on screen (a change is a pick or a Clear); `onRecents(list)`: the synced list. */
export function SearchRecentsSync({ recents, onRecents }) {
  return createElement(SWRConfig, { value: QUIET }, createElement(SyncInner, { recents, onRecents }))
}
