// app/src/lib/bootWatchQuotes.js
//
// ─── ⭐ (2026-11-29, 3C: the watchlist's sort waits on its quotes) THE BOARD'S WATCHLISTS' FIRST QUOTES, AT BOOT ─────────
//
// ⚰️ Measured (speed rig 46319469152, cold): a live-column-sorted watchlist holds its rows until its own tickers have
// quotes (Watchlists.jsx `sortHold`). Those quotes left only after the /charts graph loaded, the Watchlists component
// mounted and its tickers joined the price poll: ~1.1-1.25 s, against ~0.5 s for the charts' quotes.
//
// So the page's /charts boot, once /me and the preferences name the member and the board, waits for the member's lists
// from the ONE read the app shell already makes (`/api/watchlists?include_prebuilt=0`, lib/userListsUrl.js: it leaves at
// ~257-309 ms on a cold /charts; the boot never asks the lists a second time), and as it lands asks `/api/live-prices`
// for the tickers of the lists the board's watchlist widgets show, and SEEDS the shared price store with that answer
// (`seedPrices`: market data, never over an entry already there). The widget's own poll then starts from those prices.
//
// Rules, each one load-bearing:
//  * ⛔ THE MEMBER. The lists answer is used only while the member the boot /me named is the page's (`prefsUser`): an
//    answer that lands after a member change asks nothing. (The quotes themselves are market data, the same for all.)
//  * Once per document, only on /charts, only when the board has a watchlist widget on a member list (`user:<id>`), at
//    most BOOT_WATCH_QUOTES_MAX tickers, one request, and only for a lists answer within BOOT_WATCH_WAIT_MS.

import { expandRatioTickers } from './ratioSymbol'
import { prefsUser } from './prefsSession'
import { seedPrices } from '../hooks/livePriceStore'
import { onUserListsAnswer } from './userListsUrl'

export const BOOT_WATCH_QUOTES_MAX = 250
export const BOOT_WATCH_WAIT_MS = 30_000

let started = false
const diag = { listIds: [], quotes: null, skipped: null }
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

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

/** The tickers of those lists in a lists answer, in list order, at most `max`, no index pseudo-tickers. Pure. */
export function watchTickers(lists, ids, max = BOOT_WATCH_QUOTES_MAX) {
  const out = []
  if (!Array.isArray(lists)) return out
  for (const id of ids) {
    const wl = lists.find((l) => l && String(l.id) === String(id))
    for (const it of (Array.isArray(wl?.items) ? wl.items : [])) {
      const s = it && typeof it.sym === 'string' ? it.sym : null
      if (s && !s.startsWith('$IDX:')) for (const t of expandRatioTickers([s])) if (out.length < max && !out.includes(t)) out.push(t)
      if (out.length >= max) return out
    }
  }
  return out
}

/** bootFetch, once /me and the preferences landed. Returns whether it is waiting for the lists. */
export function startBootWatchQuotes(prefs, {
  user, path = (typeof location !== 'undefined' ? location.pathname : ''),
  fetchImpl = (typeof fetch === 'function' ? fetch : null),
  seed = seedPrices,
  onLists = onUserListsAnswer,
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
  let done = false
  const cancel = onLists((lists) => {
    if (done) return
    done = true
    // ⛔ only for the member the boot /me named, still the page's
    if (prefsUser() !== user) { diag.skipped = 'member changed'; return }
    const syms = watchTickers(lists, ids)
    if (!syms.length) return
    diag.quotes = { asked: syms.length, at: Math.round(nowMs()) }
    Promise.resolve(fetchImpl(`/api/live-prices?tickers=${syms.join(',')}`))
      .then((r) => (r && r.ok ? r.json() : null))
      .then((body) => {
        if (!body || typeof body !== 'object') return
        diag.quotes.landed = Math.round(nowMs())
        seed(body)
      })
      .catch(() => { /* a warm only: the widget's own poll asks */ })
  })
  schedule(() => { if (!done) { done = true; try { cancel?.() } catch { /* */ } } }, BOOT_WATCH_WAIT_MS)
  return true
}

if (typeof window !== 'undefined') {
  try { window.__uctBootWatchQuotes = diag } catch { /* diagnostics only */ }
}

/** Tests only. */
export function __resetBootWatchQuotesForTests() { started = false; diag.listIds = []; diag.quotes = null; diag.skipped = null }
