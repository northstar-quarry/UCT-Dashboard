// app/src/lib/persistence/safeStorage.js — a localStorage write that survives a FULL store (2026-12-22).
//
// ⛔ THE PROBLEM. localStorage holds ~5.24M chars per origin and the per-ticker caches (tickerCaches.js) can fill it.
// Once full, EVERY setItem throws QuotaExceededError: an unguarded write in a React effect took LiveFlow to an error
// boundary, a flag toggle never reached the outbox, the member vault move dropped the member's keys.
//
// `safeSetItem(key, value)` writes; on a QUOTA error it makes room by evicting CACHES ONLY (below), retries once, and
// returns whether the value is stored. It never throws.
//
// ⛔⛔ WHAT MAY BE EVICTED: only keys the app re-fetches on its own, each declared `kind: "cache"` in
// persistenceManifest.json (safeStorage.test.js holds that as a rail). Never a setting, the member's work or state,
// auth, the member vault (`uct.memberVault:*`) or the flagged outbox. A key is evictable only by being NAMED here.

import { tickerCacheIndex, readTickerCacheEntry, removeTickerCacheEntry, stampOf, storageKeys } from './tickerCaches'

/** Re-fetchable whole-list caches, evicted (largest first) after the per-ticker caches. Each re-fetches on next use:
 *  Theme Tracker's last answer, the Breadth Monitor's instant-open rows and timeline per universe, the symbol-search
 *  universe, the ETF list, and the day-gain readout's widest shapes. */
export const EVICTABLE_KEYS = [
  'uct.themePerf.v1',
  'uct.breadth.recent.v1', 'uct.breadth.recent.v1.us', 'uct.breadth.recent.v1.nasdaq', 'uct.breadth.recent.v1.nyse',
  'uct.tickerUniverse.common',
  'uct.breadth.dates.v1', 'uct.breadth.dates.v1.us', 'uct.breadth.dates.v1.nasdaq', 'uct.breadth.dates.v1.nyse',
  'uct.tickerUniverse.etfs', 'uct.tickerUniverse', 'uct.etfSymbols.v1', 'uct.dayGainShape.v1',
]

/** Room made beyond the write itself (chars), from the per-ticker entries only, so the writes right after this one do
 *  not each pay for an eviction. A list cache goes only when the write itself needs its room. */
export const EVICT_HEADROOM = 256 * 1024

function localStore() {
  try { return typeof globalThis !== 'undefined' ? globalThis.localStorage : null } catch { return null }
}

/** True for a full store in every engine: the standard name, Firefox's old name and code (1014), WebKit's code 22. */
export function isQuotaError(e) {
  if (!e || typeof e !== 'object') return false
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014
}

/** True when `key` is one this module may evict. */
export function isEvictableKey(key) {
  if (typeof key !== 'string') return false
  return tickerCacheIndex(key) >= 0 || EVICTABLE_KEYS.includes(key)
}

/**
 * Evict caches until at least `need` chars are freed: the per-ticker entries oldest `t` first (up to `need + headroom`),
 * then, only while `need` is still unmet, the list caches in EVICTABLE_KEYS order. Returns the chars freed (key + value
 * lengths). Never throws.
 */
export function evictCaches(need, ls = localStore(), headroom = 0) {
  if (!ls) return 0
  let freed = 0
  const tick = []
  for (const full of storageKeys(ls)) {
    if (tickerCacheIndex(full) < 0) continue
    const raw = readTickerCacheEntry(ls, full)
    tick.push({ full, t: stampOf(raw), size: full.length + (raw ? raw.length : 0) })
  }
  tick.sort((a, b) => a.t - b.t)
  for (const e of tick) {
    if (freed >= need + headroom) break
    if (removeTickerCacheEntry(ls, e.full)) freed += e.size
  }
  for (const k of EVICTABLE_KEYS) {
    if (freed >= need) return freed
    let raw = null
    try { raw = ls.getItem(k) } catch { continue }
    if (raw == null) continue
    try { ls.removeItem(k); freed += k.length + raw.length } catch { /* */ }
  }
  return freed
}

/**
 * localStorage.setItem that never throws. On a full store it evicts caches (never anything else) to make room for
 * the write plus EVICT_HEADROOM, and retries once. Returns true when the value is stored.
 */
export function safeSetItem(key, value, ls = localStore()) {
  if (!ls) return false
  const v = String(value)
  try {
    ls.setItem(key, v)
    return true
  } catch (e) {
    if (!isQuotaError(e)) return false
  }
  evictCaches(String(key).length + v.length, ls, EVICT_HEADROOM)
  try {
    ls.setItem(key, v)
    return true
  } catch {
    return false
  }
}

/** The fewest ms between two evictions a CACHE write asks for (noteCacheWriteFull). */
export const CACHE_EVICT_MIN_INTERVAL_MS = 60 * 1000
let lastCacheEvictAt = -Infinity

function idleLater(fn) {
  try { if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => fn(), { timeout: 5000 }); return } } catch { /* */ }
  setTimeout(fn, 0)
}

/**
 * A per-ticker cache write (useTickerMeta / useTickerIpo) found the store full. Those writes never evict for
 * themselves (one per prefetched ticker: an eviction storm); instead this frees EVICT_HEADROOM from the oldest
 * per-ticker entries, at idle, at most once per CACHE_EVICT_MIN_INTERVAL_MS. Without it a tab left open for days
 * refilled the store between boot prunes and every other writer failed again. Returns true when one was scheduled.
 */
export function noteCacheWriteFull(e, ls = localStore(), { now = Date.now(), later = idleLater } = {}) {
  if (!ls || !isQuotaError(e)) return false
  if (now - lastCacheEvictAt < CACHE_EVICT_MIN_INTERVAL_MS) return false
  lastCacheEvictAt = now
  later(() => evictCaches(0, ls, EVICT_HEADROOM))
  return true
}

/** Tests only. */
export function __resetCacheEvictThrottleForTests() { lastCacheEvictAt = -Infinity }
