// app/src/lib/sparkPack.js: the sparklines of a phone's list, without the bar packs (lib/lightPacks.js; 2026-12-10).
//
// One file a night for every ticker (api/services/barspack.py `_spark_code`, ~0.4 MB): its last 30 closes as 30 characters,
// which is as fine as a 16-pixel line can show. Loaded by the first row that draws one (components/mobile/RowSpark.jsx),
// once per page; a load that failed is tried again by a row drawn SPARK_RETRY_MS later. Never a request per row.

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export const SPARK_RETRY_MS = 60_000

let _load = null
let _failedAt = null

async function _fetchPack() {
  const get = async (path) => {
    const r = await fetch(`/api/barspack/${path}`, { credentials: 'same-origin' })   // (the cookie: see barsPackClient)
    return r.ok ? r.json() : null
  }
  const m = await get('manifest')
  if (!m?.version || !m.spark) return null
  const p = await get(`${m.version}/spark`)
  return p?.tickers && p.asof ? p : null
}

/** The pack `{ asof: 'YYYY-MM-DD', tickers: { SYM: code } }`, or null (not published, or the line is down). Never rejects. */
export function sparkPack(now = Date.now()) {
  if (_failedAt !== null && now - _failedAt >= SPARK_RETRY_MS) { _load = null; _failedAt = null }
  // TERM-033: a load that THREW (the line is down, an unreadable body) is logged with its cause, once per load. It still
  // resolves null, which no caller reads as "this ticker has no sparkline": RowSpark reads it as not known, and a row drawn
  // SPARK_RETRY_MS later asks again.
  _load ||= _fetchPack().catch((e) => {
    try { console.warn(`[sparkPack] the sparkline file could not be read (${e?.message || 'error'}); asked again after ${SPARK_RETRY_MS / 1000} s`) } catch { /* diagnostics only */ }
    return null
  }).then((p) => { if (!p) _failedAt = Date.now(); return p })
  return _load
}

/** A ticker's code as `sparkPath` bars, and which way its closes went; null for anything else. */
export function decodeSpark(code) {
  if (typeof code !== 'string' || code.length < 6) return null
  return { bars: [...code.slice(1)].map((ch) => ({ c: CHARS.indexOf(ch) })), up: code[0] === '+' }
}

/** Tests: a new page load. */
export function __resetSparkPackForTests() { _load = null; _failedAt = null }
