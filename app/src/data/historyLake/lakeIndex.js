// app/src/data/historyLake/lakeIndex.js — the history lake's symbol paths, its index URL, its per-browser switch, and the
// page boot's early index ask (2026-11-29, the cold first open of /charts).
//
// ⭐ A LEAF (its one import, lib/prefsSession.js, imports nothing), so lib/bootChartBars.js imports it STATICALLY. The store's history source (source.js), the piece
// codec (piece.js) and the feed (barStore/historyFeed.js) take these from here: one spelling of each, never two.
//
// ⚰️ Measured (rig A/B 46284075759, PR #3252): the first chart's bars left at the preferences answer (~600 ms), but its
// first paint still waited on the lake's one-paint depth join, and the lake index left only when the store's module graph
// had loaded (~820-960 ms), a whole edge round trip before any piece. So the boot asks the board's first chart symbol's
// index beside its bars, and the page's history source ADOPTS that answer for its first `loadIndex` of the symbol
// (`takeBootLakeIndex`): one request, the same URL, the same init.
//
// Rules, each one load-bearing:
//  * One use, by EXACT URL. A taken answer is gone; a later read fetches as it always did.
//  * One window. An answer not adopted within BOOT_LAKE_INDEX_ADOPT_WINDOW_MS is never handed out.
//  * A failed early request is "no answer" (TERM-033's idiom): the source then fetches itself and reports its own error. A
//    404 or any other status IS the answer the source would have had (it reads the status itself).
//  * Nothing is decoded or stored here: the source reads the body, checks it, and keeps it as it always did.
//  * Only where the lake is on in this browser (`historyLakeEnabled`, the store's own rule).
//  * ⛔ (review of #3278) ONLY THE MEMBER IT WAS ASKED FOR: the edge's /api/hist answer depends on the member's
//    entitlement, so each answer carries the member it was asked for (`user`, the boot /me's id) and a take while another
//    member is the page's (`prefsUser`) gets nothing (the body released): the source then asks for itself. No member
//    named, nothing is asked.
//  * An untaken answer is dropped when the window closes, its body released.

import { prefsUser } from '../../lib/prefsSession.js'

export const HIST_BASE = '/api/hist'
export const HISTORY_LAKE_KEY = 'uct.historyLake'
export const BOOT_LAKE_INDEX_ADOPT_WINDOW_MS = 10_000

/** The per-browser switch ('1' on, '0' off) or, when it is unset or unreadable, `byDefault`. */
export function historyLakeEnabled({ byDefault = false } = {}) {
  let v = null
  try { v = typeof localStorage !== 'undefined' ? localStorage.getItem(HISTORY_LAKE_KEY) : null } catch { v = null }
  if (v === '1') return true
  if (v === '0') return false
  return !!byDefault
}

/** The app's store defaults the lake ON; the test runner's default store does not (`mode` 'test'). */
export function lakeOnByDefault(mode) {
  let m = mode
  if (m === undefined) { try { m = import.meta.env.MODE } catch { m = undefined } }
  return m !== 'test'
}

/** The vendor's spelling of an app symbol: class shares use a dot (`BRK-B` -> `BRK.B`). */
export function lakeSymbol(sym) {
  return String(sym || '').trim().toUpperCase().replace(/-/g, '.')
}

/** `s-` + the ticker, every byte outside A-Z / 0-9 written as `_` + two upper-case hex digits (piece.js `encodeSymbol`
 *  validates its argument and calls this). */
export function symbolPath(symbol) {
  let out = 's-'
  for (const b of new TextEncoder().encode(symbol)) {
    out += (b >= 48 && b <= 57) || (b >= 65 && b <= 90)
      ? String.fromCharCode(b)
      : '_' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

/** THE index URL of a lake symbol (source.js `loadIndex`). */
export function lakeIndexUrl(symbol, base = HIST_BASE) {
  return `${base}/v1/index/${symbolPath(symbol)}.json`
}

const entries = new Map()   // url -> { at, p: Promise<Response|null> }
const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/** lib/bootChartBars.js: ask app symbol `sym`'s index now (the store's default lake rule). Returns the URL asked, or null. */
export function startBootLakeIndex(sym, {
  fetchImpl = (typeof fetch === 'function' ? fetch : null),
  enabled = () => historyLakeEnabled({ byDefault: lakeOnByDefault() }),
  schedule = (fn, ms) => setTimeout(fn, ms),
  user = prefsUser(),
} = {}) {
  if (user == null) return null
  if (!fetchImpl || !enabled()) return null
  const symbol = lakeSymbol(sym)
  if (!symbol) return null
  const url = lakeIndexUrl(symbol)
  if (entries.has(url)) return null
  // the source's own init (source.js `get`): same-origin credentials
  const entry = { user, at: now(), p: Promise.resolve().then(() => fetchImpl(url, { credentials: 'same-origin' })).then((r) => r || null, () => null) }
  entries.set(url, entry)
  // ⛔ AN UNTAKEN ANSWER IS NOT KEPT: dropped when the adopt window closes, its body released (never read)
  schedule(() => {
    if (entries.get(url) !== entry) return
    entries.delete(url)
    entry.p.then((r) => { try { r?.body?.cancel?.() } catch { /* nothing to release */ } }, () => {})
  }, BOOT_LAKE_INDEX_ADOPT_WINDOW_MS)
  return url
}

/** source.js `loadIndex`: the boot's answer for `url` (a Promise of the Response, or of null when it failed), or null when
 *  there is none or it is too old. One use. */
export function takeBootLakeIndex(url) {
  const e = entries.get(url)
  if (!e) return null
  entries.delete(url)
  const release = () => { e.p.then((r) => { try { r?.body?.cancel?.() } catch { /* nothing to release */ } }, () => {}) }
  if (!(now() - e.at <= BOOT_LAKE_INDEX_ADOPT_WINDOW_MS)) { release(); return null }
  if (e.user == null || prefsUser() !== e.user) { release(); return null }   // another member: never handed across
  return e.p
}

/** Tests only. */
export function __resetBootLakeIndexForTests() { entries.clear() }
