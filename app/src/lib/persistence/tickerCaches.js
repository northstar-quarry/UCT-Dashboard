// app/src/lib/persistence/tickerCaches.js — the two per-ticker localStorage caches, declared ONCE (2026-12-22).
//
// `tmeta:<SYM>` (useTickerMeta: name/sector/industry/theme, 7 days) and `tipo:<SYM>` (useTickerIpo: listing date,
// 30 days) are written for every ticker of every list the app prefetches, and their TTL is checked only on READ: nothing
// ever deleted one. A 14-day-old member profile held 12,183 + 10,025 of them (3.8M of the 5.24M-char quota), and the
// symbol universe (~19k) alone is more than the quota, so every daily member who browses big lists filled localStorage
// and then every other write failed (a flag toggle, the member's own vault, a rollout bucket).
//
// The hooks, the boot prune (tickerCachePrune.js) and the quota eviction (safeStorage.js) all read the names and TTLs
// from here, so the TTL the prune enforces is the TTL the reader trusts.

export const TICKER_META_PREFIX = 'tmeta:'
export const TICKER_META_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const TICKER_IPO_PREFIX = 'tipo:'
export const TICKER_IPO_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** Both prefixes, and each one's TTL at the same index. */
export const TICKER_CACHE_PREFIXES = [TICKER_META_PREFIX, TICKER_IPO_PREFIX]
export const TICKER_CACHE_TTLS_MS = [TICKER_META_TTL_MS, TICKER_IPO_TTL_MS]

/** The most entries the boot prune keeps per prefix (the newest by their stored `t`). ~200 chars each. */
export const TICKER_CACHE_CAP = 1500

/** The write time a cache entry carries: both hooks store `JSON.stringify({ t, d })`, so `t` leads the string and is
 *  read without parsing the payload. 0 = unreadable (treated as the oldest, and as expired). */
export function stampOf(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{"t":')) return 0
  const n = parseInt(raw.slice(5), 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** The index in TICKER_CACHE_PREFIXES of the per-ticker cache `full` belongs to, or -1. */
export function tickerCacheIndex(full) {
  if (typeof full !== 'string') return -1
  return TICKER_CACHE_PREFIXES.findIndex((p) => full.startsWith(p) && full.length > p.length)
}

/** The stored string of per-ticker cache entry `full` (null when absent or not one). Never throws. */
export function readTickerCacheEntry(ls, full) {
  for (const p of TICKER_CACHE_PREFIXES) {
    if (!full.startsWith(p) || full.length === p.length) continue
    try { return ls.getItem(p + full.slice(p.length)) } catch { return null }
  }
  return null
}

/** Delete per-ticker cache entry `full`; true when removed. Only ever a key under one of the two prefixes. Never throws. */
export function removeTickerCacheEntry(ls, full) {
  for (const p of TICKER_CACHE_PREFIXES) {
    if (!full.startsWith(p) || full.length === p.length) continue
    try { ls.removeItem(p + full.slice(p.length)); return true } catch { return false }
  }
  return false
}

/** Every key of `ls`, listed ONCE: `Object.keys` on a real Storage (Firefox walks `key(i)` from the start each call,
 *  so an index loop over a 22k-key store is quadratic there), the index loop for anything else. Never throws. */
export function storageKeys(ls) {
  try { if (typeof Storage !== 'undefined' && ls instanceof Storage) return Object.keys(ls) } catch { /* index loop */ }
  const out = []
  try { const n = ls.length; for (let i = 0; i < n; i += 1) { const k = ls.key(i); if (k != null) out.push(k) } } catch { /* */ }
  return out
}
