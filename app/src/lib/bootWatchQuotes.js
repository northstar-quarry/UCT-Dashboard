// app/src/lib/bootWatchQuotes.js
//
// ─── ⭐ (2026-11-29, 3C: the watchlist's sort waits on its quotes) THE BOARD'S WATCHLIST AND ITS FIRST QUOTES, AT BOOT ────
//
// ⚰️ Measured (speed rig 46319469152, cold): a live-column-sorted watchlist holds its rows until its own tickers have
// quotes (Watchlists.jsx `sortHold`). Those quotes left only after the /charts graph loaded, the Watchlists component
// mounted, its `/api/watchlists` read answered and its tickers joined the price poll: ~1.1-1.25 s, against ~0.5 s for
// the charts' quotes.
//
// So the page's /charts boot, once /me and the preferences name the member and the board, asks (a) the member's lists
// (`/api/watchlists`, the read Watchlists.jsx makes, adopted by its SWR fetcher: `takeBootWatchlists`) and, when it
// lands, (b) `/api/live-prices` for the tickers of the lists the board's watchlist widgets show, and SEEDS the shared
// price store with that answer (`seedPrices`: market data, never over a fresher entry). The widget's own poll then
// starts from prices that are already there.
//
// Rules, each one load-bearing:
//  * ⛔ MEMBER DATA (the lists). Tagged with the member the boot /me named; handed only while that member is the page's
//    (`prefsUser`); dropped on a member change. A failed or non-ok answer is "no answer" (the hook asks itself).
//  * One use, one window (BOOT_WATCHLISTS_WINDOW_MS), once per document, only on /charts, only when the board has a
//    watchlist widget on a member list (`user:<id>`).
//  * The quotes are market data: the same for every member. At most BOOT_WATCH_QUOTES_MAX tickers, one request.

import { prefsUser, onPrefsUserChange } from './prefsSession'
import { seedPrices } from '../hooks/livePriceStore'

export const WATCHLISTS_URL = '/api/watchlists'
export const BOOT_WATCHLISTS_WINDOW_MS = 30_000
export const BOOT_WATCH_QUOTES_MAX = 250

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
let entry = null
let started = false
const diag = { listIds: [], quotes: null, skipped: null }

const parse = (v) => {
  if (v == null) return null
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return null } }
  return typeof v === 'object' ? v : null
}

/** The member list ids the board's watchlist widgets show (opts.watchKey `user:<id>`). Pure. */
export function boardWatchListIds(prefs) {
  const layout = parse(prefs?.charts_workspace_layout)
  const out = []
  for (const w of (Array.isArray(layout?.widgets) ? layout.widgets : [])) {
    if (!w || w.type !== 'watchlist') continue
    const k = w.opts && typeof w.opts.watchKey === 'string' ? w.opts.watchKey : ''
    const m = /^user:(.+)$/.exec(k)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

/** The tickers of those lists in a `/api/watchlists` answer, in list order, at most `max`. Pure. */
export function watchTickers(lists, ids, max = BOOT_WATCH_QUOTES_MAX) {
  const out = []
  if (!Array.isArray(lists)) return out
  for (const id of ids) {
    const wl = lists.find((l) => l && String(l.id) === String(id))
    for (const it of (Array.isArray(wl?.items) ? wl.items : [])) {
      const s = it && typeof it.sym === 'string' ? it.sym : null
      if (s && !s.startsWith('$IDX:') && !out.includes(s)) out.push(s)
      if (out.length >= max) return out
    }
  }
  return out
}

/** bootFetch, once /me and the preferences landed, on /charts. Returns whether it asked. */
export function startBootWatchQuotes(prefs, {
  user, path = (typeof location !== 'undefined' ? location.pathname : ''),
  fetchImpl = (typeof fetch === 'function' ? fetch : null),
  seed = null,
  schedule = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  if (started) return false
  started = true
  const skip = (why) => { diag.skipped = why; return false }
  if (user == null) return skip('no member')
  if (!fetchImpl) return skip('no fetch')
  if (!/^\/charts\/?$/i.test(path || '')) return skip('not /charts')
  const ids = boardWatchListIds(prefs)
  if (!ids.length) return skip('no member watchlist on the board')
  diag.listIds = ids
  const e = { at: now(), user, p: null }
  e.p = Promise.resolve()
    .then(() => fetchImpl(WATCHLISTS_URL, { credentials: 'include' }))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => (Array.isArray(j) ? j : null), () => null)
  entry = e
  schedule(() => { if (entry === e) entry = null }, BOOT_WATCHLISTS_WINDOW_MS)
  // (b) the lists' first quotes, as soon as the lists land: market data, seeded into the shared store
  e.p.then((lists) => {
    const syms = watchTickers(lists, ids)
    if (!syms.length) return
    diag.quotes = { asked: syms.length, at: Math.round(now()) }
    return Promise.resolve(fetchImpl(`/api/live-prices?tickers=${syms.join(',')}`))
      .then((r) => (r && r.ok ? r.json() : null))
      .then((body) => {
        if (!body || typeof body !== 'object') return
        diag.quotes.landed = Math.round(now())
        return (seed || seedPrices)(body)
      })
  }).catch(() => { /* a warm only */ })
  return true
}

/** Watchlists.jsx's `/api/watchlists` fetcher: the boot's answer (a promise of the lists, null: none), this member's
 *  only, one use; null when there is none. */
export function takeBootWatchlists() {
  const e = entry
  entry = null
  if (!e) return null
  if (!(now() - e.at <= BOOT_WATCHLISTS_WINDOW_MS)) return null
  if (e.user == null || prefsUser() !== e.user) return null
  return e.p
}

onPrefsUserChange((next, prev) => {
  if (prev === undefined) return
  entry = null
})

if (typeof window !== 'undefined') {
  try { window.__uctBootWatchQuotes = diag } catch { /* diagnostics only */ }
}

/** Tests only. */
export function __resetBootWatchQuotesForTests() { entry = null; started = false; diag.listIds = []; diag.quotes = null; diag.skipped = null }
