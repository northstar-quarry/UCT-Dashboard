// app/src/lib/persistence/rolloutBucket.js — the stable per-browser rollout bucket [0,100) (2026-12-22).
//
// Every staged rollout (bars push, switch reserve, deep history, the J2 shell...) keeps one bucket per browser in
// localStorage, so a browser's in/out status never flips between renders. ⛔ Until 2026-12-22 each copy returned 100
// (= OUT) when the bucket could not be stored, so a FULL localStorage (the per-ticker caches filled it) turned features
// rolled out to 100% OFF for that member: chart speed lost, silently. Now a bucket that cannot be stored is kept in
// memory for the page (drawn the same way), and a stored bucket still wins. A failed write never means OUT.
//
// ⚡ Same cost as before on the chart path: one getItem; the write is tried once per key per page, never on each call.
// ⚠️ A realm with NO Web Storage at all (node tests, a worker) keeps the old answer (100 = out): it has no browser to
// hold a bucket for, and the tests that run there pin the bucket when they want one.

const memory = new Map()   // key -> bucket this page drew and could NOT store (a stored one is read back instead)

function localStore() {
  // ⚠️ A browser with storage blocked throws from the getter itself: that is a browser, so 'blocked', never 'none'.
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return 'blocked' }
}

/** The bucket for `key`: the stored one, else this page's drawn one (persisted when the store allows). */
export function rolloutBucket(key) {
  const ls = localStore()
  if (ls == null) return 100
  if (ls !== 'blocked') {
    let b = null
    try { b = ls.getItem(key) } catch { /* blocked: this page's bucket */ }
    if (b != null) {
      const n = parseInt(b, 10)
      return Number.isFinite(n) ? n : 100
    }
  }
  if (memory.has(key)) return memory.get(key)
  const n = Math.floor(Math.random() * 100)
  if (ls !== 'blocked') {
    try { ls.setItem(key, String(n)); return n } catch { /* full or blocked: this page's memory below */ }
  }
  memory.set(key, n)
  return n
}

/** A per-browser override (e.g. '1' / '0'), or null when unset or unreadable: unreadable never decides OUT. */
export function rolloutOverride(key) {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null } catch { return null }
}

/** Tests only. */
export function __resetRolloutBucketsForTests() { memory.clear() }
