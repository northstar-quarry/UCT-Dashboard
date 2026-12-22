// app/src/lib/persistence/tickerCachePrune.js — keep the per-ticker caches BOUNDED (2026-12-22).
//
// `tmeta:*` and `tipo:*` (tickerCaches.js) are written for every ticker the app prefetches and were never deleted, so
// a daily member's localStorage filled (see safeStorage.js). Once per page load, at idle after boot (main.jsx loads
// this module after the load event: never part of first-open bytes), this deletes the expired entries and keeps at most
// TICKER_CACHE_CAP of each prefix, the newest by their stored `t`.
//
// ⚡ NEVER A LONG TASK: the scan and the deletes run in idle slices of `chunk` keys (500: a few ms even at 3x CPU
// throttling against a 22k-key store). Nothing here runs on a chart press or any other interaction.

import {
  TICKER_CACHE_PREFIXES, TICKER_CACHE_TTLS_MS, TICKER_CACHE_CAP, stampOf, tickerCacheIndex, readTickerCacheEntry,
  removeTickerCacheEntry, storageKeys,
} from './tickerCaches'

export const PRUNE_CHUNK = 500

function localStore() {
  try { return typeof globalThis !== 'undefined' ? globalThis.localStorage : null } catch { return null }
}

/** The next idle slice (requestIdleCallback, or a short timer where there is none). */
export function idleSlice(fn) {
  try {
    if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => fn(), { timeout: 10000 }); return }
  } catch { /* fall through */ }
  setTimeout(fn, 200)
}

/**
 * Which entries to delete: expired ones (older than their prefix's TTL, or unreadable), then the oldest past the cap.
 * `entries`: [{ i: prefix index, full: the key, t }]. Pure.
 */
export function pickPrunable(entries, { now = Date.now(), cap = TICKER_CACHE_CAP } = {}) {
  const drop = []
  TICKER_CACHE_PREFIXES.forEach((_, i) => {
    const ttl = TICKER_CACHE_TTLS_MS[i]
    const live = []
    for (const e of entries) {
      if (e.i !== i) continue
      if (!e.t || now - e.t > ttl) drop.push(e)
      else live.push(e)
    }
    if (live.length > cap) {
      live.sort((a, b) => b.t - a.t)          // newest first: keep the head
      for (const e of live.slice(cap)) drop.push(e)
    }
  })
  return drop
}

/**
 * Scan, decide, delete; each step in slices of `chunk` keys on `schedule`. Resolves { scanned, removed }.
 * Never throws (a blocked store resolves with what it managed).
 */
export function pruneTickerCaches({ ls = localStore(), now = () => Date.now(), schedule = idleSlice, chunk = PRUNE_CHUNK, cap = TICKER_CACHE_CAP } = {}) {
  return new Promise((resolve) => {
    if (!ls) { resolve({ scanned: 0, removed: 0 }); return }
    // The key list ONCE (storageKeys: Object.keys on a real Storage), then the values a slice at a time; deletes only
    // after the whole scan. A key written between slices is not in the list: the next load's prune sees it.
    let names = null
    let total = 0
    const entries = []
    let pos = 0
    const scan = () => {
      if (!names) { names = storageKeys(ls); total = names.length }   // in the first idle slice, never at load
      const end = Math.min(total, pos + chunk)
      for (; pos < end; pos += 1) {
        const full = names[pos]
        const i = tickerCacheIndex(full)
        if (i < 0) continue
        const raw = readTickerCacheEntry(ls, full)
        if (raw != null) entries.push({ i, full, t: stampOf(raw) })
      }
      if (pos < total) { schedule(scan); return }
      const drop = pickPrunable(entries, { now: now(), cap })
      let d = 0
      let removed = 0
      const del = () => {
        const stop = Math.min(drop.length, d + chunk)
        for (; d < stop; d += 1) {
          // re-checked: an entry rewritten since the scan (a newer `t`) is fresh, not the one this decided on
          const e = drop[d]
          if (stampOf(readTickerCacheEntry(ls, e.full)) !== e.t) continue
          if (removeTickerCacheEntry(ls, e.full)) removed += 1
        }
        if (d < drop.length) schedule(del)
        else resolve({ scanned: total, removed })
      }
      if (drop.length) schedule(del)
      else resolve({ scanned: total, removed: 0 })
    }
    schedule(scan)
  })
}
