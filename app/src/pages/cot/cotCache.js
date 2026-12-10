// app/src/pages/cot/cotCache.js — the COT view's per-URL session cache.
// Kept out of CotData.jsx so that file exports only its component (fast refresh).
import { readLastGood, writeLastGood } from '../../lib/lastGood'

/** One fetch per symbol: the API maximum (10 years). */
export const FETCH_WEEKS = 520

// ── Client cache (Positioning redesign, 2026-11-30) ────────────────────────────
//
// ⭐ WHY THE FIRST OPEN SAT ON "Loading COT data…" FOR ~15 s. The rows read is
// cheap (an indexed SQLite read, ~7 ms in-process; 104 weeks answered at exactly
// the same moment as 520), but it was fired in the SAME tick as the price proxy's
// `/api/bars/{ETF}?tf=W&bars=600`, a cold weekly build that measured 10–28 s on
// the local backend and starves the single web process while it runs — the tiny
// COT read queued behind it. So: (1) the proxy bars are asked for only AFTER the
// rows have landed, (2) rows, finer breakdown and bars are cached per URL for the
// session (a re-open or a symbol revisit paints at once), and (3) the Positioning
// tab warms ES via `prefetchCot` while the member is still on its overview.
const CACHE_TTL_MS = 10 * 60 * 1000
const jsonCache = new Map()   // url -> { at, promise, value? }

// ⭐ (owner 2026-12-10, "load instantly when clicking on them") the Positioning reads are also kept on this device
// (lib/lastGood): a click paints the last answer at once, the server is asked behind it, and the fresh answer is
// handed to every open view (`subscribeFresh`). Market data only: the Positioning series, COT rows and price bars.
const PERSIST_RE = /^\/api\/(positioning\/|bars\/|cot\/[A-Z0-9]+\?)/
const persistable = url => typeof url === 'string' && PERSIST_RE.test(url)
const listeners = new Set()
const refreshing = new Set()
/** Be told when a fresh answer for any URL lands: fn(url, {status, body}). Returns the unsubscribe. */
export function subscribeFresh(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function cachedJson(url) {
  const hit = jsonCache.get(url)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise
  const entry = { at: Date.now(), value: undefined, promise: null }
  entry.promise = fetch(url).then(r => {
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e }
    return r.json().then(body => {
      const v = { status: r.status, body }
      entry.value = v
      if (persistable(url)) {
        writeLastGood(url, v)
        listeners.forEach(fn => { try { fn(url, v) } catch { /* a view's own problem */ } })
      }
      return v
    })
  })
  entry.promise.catch(() => { if (jsonCache.get(url) === entry) jsonCache.delete(url) })
  jsonCache.set(url, entry)
  return entry.promise
}

export function cachedValue(url) {
  const hit = jsonCache.get(url)
  const fresh = !!hit && Date.now() - hit.at < CACHE_TTL_MS
  if (fresh && hit.value !== undefined) return hit.value
  if (!persistable(url)) return fresh ? hit.value : undefined
  const kept = readLastGood(url)
  if (kept !== undefined && !fresh && !refreshing.has(url)) {
    refreshing.add(url)                                   // once per page life: ask the server behind the kept answer
    cachedJson(url).catch(() => {}).finally(() => refreshing.delete(url))
  }
  return kept
}

export const rowsUrl = sym => `/api/cot/${sym}?weeks=${FETCH_WEEKS}`

/** Warm one market's COT history so the COT view opens without a wait. */
export function prefetchCot(symbol = 'ES') {
  cachedJson(rowsUrl(symbol)).catch(() => {})
}

/** Tests: forget every cached answer. */
export function clearCotCache() { jsonCache.clear(); refreshing.clear() }

