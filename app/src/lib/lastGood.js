// app/src/lib/lastGood.js — the LAST GOOD ANSWER of a read, kept on this device, painted at once (owner 2026-12-10).
//
// ⭐ WHY. "The Today, Charts and Positioning sections sometimes take a while to load … make sure these pages are built
// to load instantly when clicking on them." The server answers a warm read in ~0.1 s, but a cold one (after one of
// web's many daily restarts, or behind a scan holding the interpreter) took 3-6 s, and during a restart a read could
// fail with a 503: a blank chart, or "Could not load positioning (HTTP 503)". The Monitor never had this: it paints
// its newest rows from localStorage (useMonitorGrid). This is the same rule for any SWR read:
//
//   * the last answer the member saw for a URL is the SWR `fallbackData`: the page paints it on the first frame, and
//     SWR asks the server behind it, replacing it when the fresh answer lands;
//   * a failed read leaves the last good answer on screen (the callers show an error only when there is no data);
//   * MARKET DATA ONLY (breadth paths, breadth series, positioning). Never a member's own data: this browser may be
//     shared by two members, and every key here is the same for everyone.
//
// Storage: localStorage, one entry per URL under `uct.lastGood.v1:<url>` ({at, data}), at most MAX_ENTRIES and
// MAX_TOTAL_CHARS in all (oldest dropped first), each at most MAX_ENTRY_CHARS, dropped after MAX_AGE_MS. A full store evicts the oldest
// half and tries once more; any storage failure (private mode, quota) is "nothing kept", never an error.

export const PREFIX = 'uct.lastGood.v1:'
export const MAX_ENTRIES = 30
// ⛔ localStorage is ONE quota for the whole site (the Monitor's rows, the bars seeds…): this store keeps itself small
// so it can never crowd those out. A bigger answer (a "Max" chart window) is simply not kept.
export const MAX_ENTRY_CHARS = 400_000
export const MAX_TOTAL_CHARS = 1_200_000
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000

const mem = new Map()        // url -> data (parsed once per page life)

function storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

function entries(ls) {
  const out = []
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (k && k.startsWith(PREFIX)) {
      const u = k.slice(PREFIX.length)
      let at = 0
      const raw = ls.getItem(PREFIX + u) || ''
      try { at = JSON.parse(raw)?.at ?? 0 } catch { /* unreadable: oldest */ }
      out.push({ u, at, size: raw.length })
    }
  }
  return out.sort((a, b) => a.at - b.at)              // oldest first
}

/** The last good answer for `url`, or undefined. */
export function readLastGood(url, now = Date.now()) {
  if (!url) return undefined
  if (mem.has(url)) return mem.get(url)
  const ls = storage()
  if (!ls) return undefined
  try {
    const raw = ls.getItem(PREFIX + url)
    if (!raw) return undefined
    const { at, data } = JSON.parse(raw)
    if (!at || now - at > MAX_AGE_MS || data === undefined) { ls.removeItem(PREFIX + url); return undefined }
    mem.set(url, data)
    return data
  } catch {
    return undefined
  }
}

/** Keep `data` as the last good answer for `url` (a failed or oversized write keeps nothing). */
export function writeLastGood(url, data, now = Date.now()) {
  if (!url || data === undefined || data === null) return
  mem.set(url, data)
  const ls = storage()
  if (!ls) return
  let raw
  try { raw = JSON.stringify({ at: now, data }) } catch { return }
  if (raw.length > MAX_ENTRY_CHARS) return
  const put = () => { ls.setItem(PREFIX + url, raw) }
  try {
    put()
  } catch {
    try {                                              // full: drop the oldest half of ours, once
      const all = entries(ls)
      all.slice(0, Math.ceil(all.length / 2)).forEach(e => ls.removeItem(PREFIX + e.u))
      put()
    } catch { return }
  }
  try {
    const all = entries(ls)
    let total = all.reduce((n, e) => n + e.size, 0)
    let count = all.length
    for (const e of all) {                             // oldest first, never the one just written
      if (count <= MAX_ENTRIES && total <= MAX_TOTAL_CHARS) break
      if (e.u === url) continue
      ls.removeItem(PREFIX + e.u)
      mem.delete(e.u)
      total -= e.size
      count -= 1
    }
  } catch { /* trimming is best effort */ }
}

/** SWR options with the last good answer as `fallbackData` and every fresh answer kept. Pass the SAME url as the
 *  SWR key. `keep(data)` decides whether an answer is worth keeping (default: any). */
export function lastGoodOptions(url, opts = {}, keep = () => true) {
  const fallback = readLastGood(url)
  const onSuccess = (data, key, config) => {
    if (keep(data)) writeLastGood(url, data)
    opts.onSuccess?.(data, key, config)
  }
  return {
    ...opts,
    // ⛔ a kept answer is only the first frame: always ask the server behind it, even where the caller says a stale
    // answer need not be re-asked (a finished session's path kept from mid-session must still be replaced)
    ...(fallback !== undefined ? { fallbackData: fallback, revalidateOnMount: true } : {}),
    onSuccess,
    // a restart (5xx) or a dropped connection is asked again quietly while the last good answer stays on screen;
    // a refusal (4xx: paywall, a dark endpoint) and the caller's own abort are not
    shouldRetryOnError: true,
    onErrorRetry: (err, _key, _config, revalidate, { retryCount }) => {
      if (err?.name === 'AbortError' || (err?.status && err.status < 500) || retryCount >= RETRIES) return
      setTimeout(() => revalidate({ retryCount }), Math.min(20_000, 1_500 * 2 ** retryCount))
    },
  }
}

export const RETRIES = 5

/** Warm a URL into the last-good store ahead of a click (idle time, no UI). */
export function prefetchLastGood(url, fetcher, keep = () => true) {
  if (!url) return Promise.resolve()
  return Promise.resolve().then(() => fetcher(url)).then(d => { if (keep(d)) writeLastGood(url, d) }).catch(() => {})
}

export function resetLastGoodForTests() {
  mem.clear()
}
